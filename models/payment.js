const mongoose = require('mongoose');

// One attempt at paying for a basket through the SEP gateway.
// The orders are only created once SEP confirms the payment, so until then they live here
// as a snapshot (`orders`) taken when the buyer pressed pay.
//
// pending   -> buyer sent to the gateway, waiting for the callback
// verifying -> callback received and claimed (guards against a callback being handled twice)
// paid      -> verified with SEP, stock taken, orders created
// failed    -> cancelled at the gateway, rejected, or not verified (SEP refunds it automatically)
// reversed  -> verified, but the orders couldn't be placed, so the money was returned
// cancelled -> replaced by a newer attempt before its callback arrived
const STATUSES = ['pending', 'verifying', 'paid', 'failed', 'reversed', 'cancelled'];

const paymentSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    // Shared by the orders created from this payment
    checkoutId: {
      type: String,
      required: true,
      unique: true,
    },
    // In rials, the sum of the orders' totalPrice
    amount: {
      type: Number,
      required: true,
      min: 1,
    },
    // Order documents to create on success, without code/payment/status
    orders: {
      type: Array,
      default: [],
    },
    status: {
      type: String,
      enum: STATUSES,
      default: 'pending',
      index: true,
    },
    token: { type: String, default: '' },
    // SEP's id for the transaction; unique so one payment can't be spent twice
    refNum: {
      type: String,
      unique: true,
      sparse: true,
    },
    // What SEP posted back to the callback
    gateway: {
      state: { type: String, default: '' },
      status: { type: String, default: '' },
      traceNo: { type: String, default: '' },
      rrn: { type: String, default: '' },
      securePan: { type: String, default: '' },
    },
    // VerifyTransaction response
    verification: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    // ReverseTransaction response, when the money had to be returned
    reversal: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    // Why it failed or was reversed: a code the buyer app shows a message for
    failureReason: { type: String, default: '' },
    paidAt: { type: Date },
  },
  {
    versionKey: false,
    timestamps: true,
  },
);

const Payment = mongoose.models.Payment || mongoose.model('Payment', paymentSchema);

Payment.STATUSES = STATUSES;

module.exports = Payment;
