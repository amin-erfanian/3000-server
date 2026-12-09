// services/payment.service.js
// Paying for the basket through the Saman (SEP) gateway:
//   1. start: snapshot the basket's orders in a Payment, get a token, send the buyer to SEP
//   2. SEP posts the result to /payment/callback (the buyer's browser does, so there is no login cookie:
//      the Payment is found by its ResNum)
//   3. handleCallback: verify with SEP, take the stock, create the orders, empty the basket
// If anything fails before verification SEP refunds the buyer by itself; after it, we reverse.
const crypto = require('crypto');
const Payment = require('../models/payment');
const Order = require('../models/order');
const Variant = require('../models/variant');
const CartItem = require('../models/cart-item');
const User = require('../models/user');
const cartService = require('./cart.service');
const sep = require('../helpers/sep');
const logger = require('../classes/custom-logger');

// Env: BUYER_URL, the buyer site the callback sends the browser back to
const BUYER_URL = (process.env.BUYER_URL || 'https://store3000.ir').replace(/\/$/, '');

// How long the basket stays locked once the buyer is sent to the gateway
const PAYMENT_MINUTES = 30;

const VERIFY_ATTEMPTS = 3;

// Codes the buyer's basket page shows a message for (/cart?payment=<code>)
const FAILURE = {
  CANCELLED: 'cancelled', // buyer cancelled at the gateway
  FAILED: 'failed', // gateway reported a failure
  NOT_VERIFIED: 'not-verified', // SEP didn't confirm it; any deducted money is returned by SEP
  OUT_OF_STOCK: 'out-of-stock', // paid, but the stock was gone: reversed
  EXPIRED: 'expired', // replaced by a newer attempt
  UNKNOWN: 'unknown', // callback for no payment of ours
};

const successUrl = (payment) => `${BUYER_URL}/orders?checkout=${encodeURIComponent(payment.checkoutId)}`;
const failureUrl = (reason) => `${BUYER_URL}/cart?payment=${reason}`;

// SEP's field names vary in case between docs and samples (State/state, RRN/Rrn)
const readCallback = (body) => {
  const fields = Object.fromEntries(Object.entries(body || {}).map(([key, value]) => [key.toLowerCase(), String(value ?? '')]));
  return {
    state: fields.state || '',
    status: fields.status || '',
    refNum: fields.refnum || '',
    resNum: fields.resnum || '',
    traceNo: fields.traceno || '',
    rrn: fields.rrn || '',
    securePan: fields.securepan || '',
  };
};

// 10-digit order number, e.g. "3000123456"
async function generateOrderCode() {
  for (;;) {
    const code = `3${crypto.randomInt(100000000, 1000000000)}`;
    if (!(await Order.exists({ code }))) return code;
  }
}

class PaymentService {
  /**
   * Start paying for the user's basket.
   * @returns {{ url, token }} the browser posts `Token` to `url` (a form POST) to open the gateway
   */
  async start(userId) {
    const { rows, orders, totalPrice } = await cartService.prepareCheckout(userId);
    const user = await User.findById(userId).select('phone').lean();

    // An older attempt still open in another tab must not create orders too: its callback won't be verified
    await Payment.updateMany(
      { user: userId, status: 'pending' },
      { $set: { status: 'cancelled', failureReason: FAILURE.EXPIRED } },
    );

    const payment = await Payment.create({
      user: userId,
      checkoutId: crypto.randomUUID(),
      amount: totalPrice,
      orders,
    });

    let gateway;
    try {
      gateway = await sep.requestToken({ amount: totalPrice, resNum: String(payment._id), phone: user?.phone });
    } catch (error) {
      await Payment.updateOne({ _id: payment._id }, { $set: { status: 'failed', failureReason: FAILURE.FAILED } });
      throw error;
    }

    await Payment.updateOne({ _id: payment._id }, { $set: { token: gateway.token } });
    await cartService.holdLocks(
      rows.map((row) => row._id),
      PAYMENT_MINUTES,
    );

    return gateway;
  }

  /**
   * Handle the result SEP posts back. Never throws.
   * @returns {Promise<string>} buyer page to redirect the browser to
   */
  async handleCallback(body) {
    const result = readCallback(body);

    let payment = /^[0-9a-f]{24}$/i.test(result.resNum) ? await Payment.findById(result.resNum) : null;
    if (!payment) {
      logger.warn(`[payment] callback for unknown ResNum: ${JSON.stringify(result)}`);
      return failureUrl(FAILURE.UNKNOWN);
    }

    // Claim it, so a callback posted twice (refresh, double submit) is only processed once.
    // Storing RefNum here also rejects a RefNum already used by another payment (double spending).
    try {
      payment = await Payment.findOneAndUpdate(
        { _id: payment._id, status: 'pending' },
        {
          $set: {
            status: 'verifying',
            ...(result.refNum && { refNum: result.refNum }),
            gateway: {
              state: result.state,
              status: result.status,
              traceNo: result.traceNo,
              rrn: result.rrn,
              securePan: result.securePan,
            },
          },
        },
        { new: true },
      );
    } catch (error) {
      if (error.code !== 11000) throw error;
      logger.error(`[payment] ${payment._id}: RefNum ${result.refNum} was already used`);
      await this.fail(payment, FAILURE.NOT_VERIFIED);
      return failureUrl(FAILURE.NOT_VERIFIED);
    }

    if (!payment) {
      // Already handled: send the buyer where the first callback did
      const handled = await Payment.findById(result.resNum).lean();
      return handled.status === 'paid' ? successUrl(handled) : failureUrl(handled.failureReason || FAILURE.FAILED);
    }

    if (result.state !== sep.STATES.OK || !result.refNum) {
      const reason = result.state === sep.STATES.CANCELED_BY_USER ? FAILURE.CANCELLED : FAILURE.FAILED;
      await this.fail(payment, reason);
      return failureUrl(reason);
    }

    const verification = await this.verify(payment, result.refNum);
    if (!verification) return failureUrl(FAILURE.NOT_VERIFIED);

    try {
      await this.placeOrders(payment, result.traceNo || result.rrn);
    } catch (error) {
      logger.error(`[payment] ${payment._id}: placing orders failed, reversing: ${error.message?.en || error.message}`);
      await this.reverse(payment);
      return failureUrl(FAILURE.OUT_OF_STOCK);
    }

    return successUrl(payment);
  }

  /**
   * Ask SEP to confirm the payment and check it is for the amount we asked.
   * @returns verification response, or null after marking the payment failed
   */
  async verify(payment, refNum) {
    let data = null;
    for (let attempt = 1; attempt <= VERIFY_ATTEMPTS && !data; attempt++) {
      try {
        data = await sep.verifyTransaction(refNum);
      } catch (error) {
        logger.warn(`[payment] ${payment._id}: verify attempt ${attempt} failed: ${error.code || error.message}`);
      }
    }

    if (!data) {
      // We don't know whether SEP verified it; reversing makes sure the buyer isn't charged
      await this.reverse(payment, FAILURE.NOT_VERIFIED);
      return null;
    }

    await Payment.updateOne({ _id: payment._id }, { $set: { verification: data } });

    const detail = data.TransactionDetail || {};
    const verified = data.Success === true && data.ResultCode === 0;
    if (!verified || Number(detail.OrginalAmount) !== payment.amount) {
      logger.error(`[payment] ${payment._id}: not verified (expected ${payment.amount}): ${JSON.stringify(data)}`);
      // Wrong amount: it was verified, so give the money back. Otherwise SEP never took it.
      if (verified) await this.reverse(payment, FAILURE.NOT_VERIFIED);
      else await this.fail(payment, FAILURE.NOT_VERIFIED);
      return null;
    }

    return data;
  }

  // Take the stock and create the orders from the payment's snapshot; undone if any step fails
  async placeOrders(payment, reference) {
    const items = payment.orders.flatMap((order) => order.items);
    const taken = [];
    const rollback = () =>
      Promise.all(taken.map((item) => Variant.updateOne({ _id: item.variant }, { $inc: { stock: item.quantity } })));

    for (const item of items) {
      // The basket lock should guarantee the stock, but a seller may have lowered it meanwhile
      const result = await Variant.updateOne(
        { _id: item.variant, stock: { $gte: item.quantity } },
        { $inc: { stock: -item.quantity } },
      );
      if (!result.modifiedCount) {
        await rollback();
        throw new Error(`not enough stock for variant ${item.variant}`);
      }
      taken.push(item);
    }

    const paidAt = new Date();
    try {
      const docs = [];
      for (const order of payment.orders) {
        docs.push({
          ...order,
          code: await generateOrderCode(),
          checkoutId: payment.checkoutId,
          payment: { method: 'sep', status: 'paid', reference, paidAt },
          status: 'registered',
          statusHistory: [{ status: 'registered', at: paidAt, by: 'buyer' }],
        });
      }
      await Order.insertMany(docs);
    } catch (error) {
      await rollback();
      await Order.deleteMany({ checkoutId: payment.checkoutId });
      throw error;
    }

    await Payment.updateOne({ _id: payment._id }, { $set: { status: 'paid', paidAt } });
    await CartItem.deleteMany({ user: payment.user, variant: { $in: items.map((item) => item.variant) } });
  }

  failureUrl(reason) {
    return failureUrl(reason);
  }

  async fail(payment, reason) {
    await Payment.updateOne({ _id: payment._id }, { $set: { status: 'failed', failureReason: reason } });
  }

  // Return the money for a verified payment
  async reverse(payment, reason = FAILURE.OUT_OF_STOCK) {
    let data = null;
    try {
      data = await sep.reverseTransaction(payment.refNum);
    } catch (error) {
      data = { error: error.code || error.message };
    }

    const reversed = data?.Success === true;
    if (!reversed) logger.error(`[payment] ${payment._id}: reverse failed, refund by hand: ${JSON.stringify(data)}`);

    await Payment.updateOne(
      { _id: payment._id },
      { $set: { status: reversed ? 'reversed' : 'failed', failureReason: reason, reversal: data } },
    );
  }
}

module.exports = new PaymentService();
