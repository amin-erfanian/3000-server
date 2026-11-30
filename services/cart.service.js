// services/cart.service.js
// The basket lives on the server: each CartItem row both lists a variant in the user's basket
// and locks that many units for CartItem.LOCK_MINUTES. Stock is only decremented at checkout.
const crypto = require('crypto');
const mongoose = require('mongoose');
const CartItem = require('../models/cart-item');
const Order = require('../models/order');
const Variant = require('../models/variant');
const Seller = require('../models/seller');
const CustomError = require('../classes/custom-error');

const VARIANT_POPULATE = [
  {
    path: 'product',
    select: 'titleFa titleEn slug images.main status marketStatus minBasketQuantity',
  },
  { path: 'seller', select: Seller.PUBLIC_FIELDS },
  { path: 'color', select: 'title titleEn hexCode' },
  { path: 'warranty', select: 'titleFa titleEn duration' },
];

// Attempts at changing a lock before giving up under heavy contention
const LOCK_RETRIES = 8;

const isActive = (item, now = new Date()) => item.expiresAt > now;

const toObjectId = (id) => new mongoose.Types.ObjectId(String(id));

const requireValidId = (id) => {
  if (!mongoose.Types.ObjectId.isValid(id))
    throw new CustomError(400, 'INVALID_VARIANT', {
      fa: 'شناسه کالا نامعتبر است.',
      en: 'Invalid variant id.',
    });
};

/**
 * Units of each variant locked by other users' unexpired basket rows.
 * @returns {Promise<Map<string, number>>} variantId -> locked quantity
 */
async function getLockedByOthers(variantIds, userId) {
  if (!variantIds.length) return new Map();

  const rows = await CartItem.aggregate([
    {
      $match: {
        variant: { $in: variantIds.map(toObjectId) },
        user: { $ne: toObjectId(userId) },
        expiresAt: { $gt: new Date() },
      },
    },
    { $group: { _id: '$variant', quantity: { $sum: '$quantity' } } },
  ]);

  return new Map(rows.map((row) => [String(row._id), row.quantity]));
}

// Why a variant can't be bought right now, or null
function getUnavailableReason(variant) {
  const product = variant?.product;
  if (!variant || !product) return 'removed';
  if (product.status !== 'approved' || product.marketStatus === 'non-marketable') return 'not-marketable';
  if (variant.stock <= 0) return 'out-of-stock';
  return null;
}

const UNAVAILABLE_MESSAGES = {
  removed: { fa: 'این کالا دیگر موجود نیست.', en: 'This item no longer exists.' },
  'not-marketable': {
    fa: 'این کالا در حال حاضر قابل فروش نیست.',
    en: 'This item is not for sale right now.',
  },
  'out-of-stock': { fa: 'موجودی این کالا به پایان رسیده است.', en: 'This item is out of stock.' },
};

const getUnitPrices = (variant) => {
  const unitPrice = variant.price;
  const unitOriginalPrice = variant.originalPrice > variant.price ? variant.originalPrice : variant.price;
  return { unitPrice, unitOriginalPrice };
};

function toCartItem(item, lockedByOthers, now) {
  const variant = item.variant;
  const product = variant.product;
  const unavailableReason = getUnavailableReason(variant);
  const available = Math.max(0, variant.stock - (lockedByOthers.get(String(variant._id)) || 0));
  const { unitPrice, unitOriginalPrice } = getUnitPrices(variant);

  return {
    _id: item._id,
    variantId: variant._id,
    variantCode: variant.code,
    quantity: item.quantity,
    expiresAt: item.expiresAt,
    isExpired: !isActive(item, now),
    unavailableReason,
    // Most this user could hold right now: bounded by the seller's per-order limit and the free stock
    maxQuantity: Math.min(variant.orderLimit, available),
    minQuantity: product?.minBasketQuantity || 1,
    unitPrice,
    unitOriginalPrice,
    totalPrice: unitPrice * item.quantity,
    totalOriginalPrice: unitOriginalPrice * item.quantity,
    product: product && {
      _id: product._id,
      titleFa: product.titleFa,
      titleEn: product.titleEn,
      slug: product.slug,
      image: product.images?.main || '',
    },
    color: variant.color,
    warranty: variant.warranty,
    seller: variant.seller,
    shipmentMethods: variant.shipmentMethods,
    leadTime: variant.leadTime,
  };
}

class CartService {
  /**
   * The user's basket with prices and lock state.
   * Only unexpired, available items count toward the payable summary.
   */
  async getCart(userId) {
    const rows = await CartItem.find({ user: userId })
      .sort({ createdAt: 1 })
      .populate({ path: 'variant', populate: VARIANT_POPULATE })
      .lean();

    // Variants (or their products) deleted since they were added
    const orphanIds = rows.filter((row) => !row.variant || !row.variant.product).map((row) => row._id);
    if (orphanIds.length) await CartItem.deleteMany({ _id: { $in: orphanIds } });

    const liveRows = rows.filter((row) => row.variant && row.variant.product);
    const lockedByOthers = await getLockedByOthers(
      liveRows.map((row) => row.variant._id),
      userId,
    );

    const now = new Date();
    const items = liveRows.map((row) => toCartItem(row, lockedByOthers, now));
    const payable = items.filter((item) => !item.isExpired && !item.unavailableReason);

    const subtotal = payable.reduce((sum, item) => sum + item.totalOriginalPrice, 0);
    const totalPrice = payable.reduce((sum, item) => sum + item.totalPrice, 0);

    return {
      items,
      summary: {
        itemsCount: payable.reduce((sum, item) => sum + item.quantity, 0),
        subtotal,
        discount: subtotal - totalPrice,
        totalPrice,
        hasExpired: items.some((item) => item.isExpired),
        hasUnavailable: items.some((item) => item.unavailableReason),
      },
      lockMinutes: CartItem.LOCK_MINUTES,
      removedCount: orphanIds.length,
      serverTime: now,
    };
  }

  /**
   * Put `quantity` units of a variant in the basket and (re)lock them for LOCK_MINUTES.
   * Throws when the seller's order limit or the unlocked stock doesn't allow it.
   */
  async setItemQuantity(userId, variantId, quantity) {
    requireValidId(variantId);

    quantity = Number(quantity);
    if (!Number.isInteger(quantity) || quantity < 1)
      throw new CustomError(400, 'INVALID_QUANTITY', { fa: 'تعداد نامعتبر است.', en: 'Invalid quantity.' });

    // Optimistic concurrency: lock rows for a variant only change together with a bump of its
    // lockVersion. If another buyer changed the variant's locks while we were checking, our bump
    // fails and we undo our row and check again against the fresh state.
    for (let attempt = 0; attempt < LOCK_RETRIES; attempt++) {
      const variant = await Variant.findById(variantId)
        .populate('product', 'status marketStatus minBasketQuantity')
        .lean();

      const reason = getUnavailableReason(variant);
      if (reason) throw new CustomError(409, 'VARIANT_UNAVAILABLE', UNAVAILABLE_MESSAGES[reason]);

      const minQuantity = variant.product.minBasketQuantity || 1;
      if (quantity < minQuantity)
        throw new CustomError(400, 'BELOW_MIN_QUANTITY', {
          fa: `حداقل تعداد سفارش این کالا ${minQuantity} عدد است.`,
          en: `Minimum order quantity is ${minQuantity}.`,
        });

      if (quantity > variant.orderLimit)
        throw new CustomError(400, 'ORDER_LIMIT_EXCEEDED', {
          fa: `حداکثر ${variant.orderLimit} عدد از این کالا را می‌توانید در سبد خرید داشته باشید.`,
          en: `You can have at most ${variant.orderLimit} of this item in your basket.`,
        });

      const version = variant.lockVersion || 0;
      const lockedByOthers = (await getLockedByOthers([variant._id], userId)).get(String(variant._id)) || 0;
      const available = variant.stock - lockedByOthers;
      if (quantity > available) throw this.notEnoughStockError(variant.stock, available);

      const previous = await CartItem.findOne({ user: userId, variant: variantId }).lean();
      await CartItem.updateOne(
        { user: userId, variant: variantId },
        { $set: { quantity, expiresAt: CartItem.newExpiry() } },
        { upsert: true },
      );

      // Variants created before lockVersion existed have no field, which counts as 0
      const claimed = await Variant.updateOne(
        { _id: variantId, lockVersion: version === 0 ? { $in: [0, null] } : version },
        { $inc: { lockVersion: 1 } },
      );
      if (claimed.modifiedCount) return this.getCart(userId);

      // Someone else got in between: put our row back and look again
      if (previous) {
        await CartItem.updateOne(
          { _id: previous._id },
          { $set: { quantity: previous.quantity, expiresAt: previous.expiresAt } },
        );
      } else {
        await CartItem.deleteOne({ user: userId, variant: variantId });
      }
    }

    throw new CustomError(409, 'CART_BUSY', {
      fa: 'این کالا در حال حاضر پرتقاضاست. لطفا دوباره تلاش کنید.',
      en: 'This item is in high demand right now. Please try again.',
    });
  }

  notEnoughStockError(stock, available) {
    if (available <= 0 && stock > 0)
      return new CustomError(409, 'VARIANT_RESERVED', {
        fa: 'موجودی این کالا در حال حاضر در سبد خرید سایر کاربران رزرو شده است. کمی بعد دوباره تلاش کنید.',
        en: 'All remaining stock is reserved in other baskets. Try again later.',
      });
    return new CustomError(409, 'NOT_ENOUGH_STOCK', {
      fa: `فقط ${Math.max(available, 0)} عدد از این کالا قابل سفارش است.`,
      en: `Only ${Math.max(available, 0)} of this item can be ordered.`,
    });
  }

  /**
   * Add `quantity` more units of a variant (adding an item already in the basket increases it).
   */
  async addItem(userId, variantId, quantity = 1) {
    requireValidId(variantId);
    const existing = await CartItem.findOne({ user: userId, variant: variantId }).lean();
    const add = Number(quantity) || 1;
    // An expired row no longer holds anything, so start over from its quantity rather than stacking on top
    const target = existing ? existing.quantity + (isActive(existing) ? add : 0) : add;
    return this.setItemQuantity(userId, variantId, target);
  }

  async removeItem(userId, variantId) {
    requireValidId(variantId);
    await CartItem.deleteOne({ user: userId, variant: variantId });
    return this.getCart(userId);
  }

  async clearCart(userId) {
    await CartItem.deleteMany({ user: userId });
    return this.getCart(userId);
  }

  /**
   * Re-lock every item for another LOCK_MINUTES. Items that can't be re-locked keep their old state.
   * @returns cart + `failed`: [{ variantId, message }]
   */
  async renewCart(userId) {
    const rows = await CartItem.find({ user: userId }).lean();
    const failed = [];

    for (const row of rows) {
      try {
        await this.setItemQuantity(userId, row.variant, row.quantity);
      } catch (error) {
        failed.push({
          variantId: row.variant,
          message: error instanceof CustomError ? error.message : UNAVAILABLE_MESSAGES.removed,
        });
      }
    }

    return { ...(await this.getCart(userId)), failed };
  }

  /**
   * Pay for the basket. There is no payment gateway yet, so payment always succeeds:
   * stock is decremented, one paid order is created per seller and the locks are released.
   */
  async checkout(userId) {
    const now = new Date();
    const rows = await CartItem.find({ user: userId })
      .populate({ path: 'variant', populate: VARIANT_POPULATE })
      .lean();

    if (!rows.length)
      throw new CustomError(400, 'CART_EMPTY', { fa: 'سبد خرید شما خالی است.', en: 'Your basket is empty.' });

    if (rows.some((row) => !isActive(row, now)))
      throw new CustomError(409, 'CART_EXPIRED', {
        fa: 'زمان رزرو برخی کالاهای سبد خرید به پایان رسیده است. لطفا رزرو را تمدید کنید.',
        en: 'Some basket reservations have expired. Please renew them.',
      });

    const unavailable = rows.find((row) => getUnavailableReason(row.variant));
    if (unavailable)
      throw new CustomError(409, 'VARIANT_UNAVAILABLE', {
        fa: `«${unavailable.variant?.product?.titleFa || 'یکی از کالاها'}» قابل خرید نیست. لطفا آن را از سبد خرید حذف کنید.`,
        en: 'An item in your basket is no longer available.',
      });

    // Take the stock. The lock should guarantee it's there, but a seller may have lowered stock meanwhile.
    const taken = [];
    const rollback = () =>
      Promise.all(
        taken.map((row) => Variant.updateOne({ _id: row.variant._id }, { $inc: { stock: row.quantity } })),
      );

    for (const row of rows) {
      const result = await Variant.updateOne(
        { _id: row.variant._id, stock: { $gte: row.quantity } },
        { $inc: { stock: -row.quantity } },
      );
      if (!result.modifiedCount) {
        await rollback();
        throw new CustomError(409, 'NOT_ENOUGH_STOCK', {
          fa: `موجودی «${row.variant.product.titleFa}» کافی نیست. لطفا تعداد آن را تغییر دهید.`,
          en: 'Not enough stock for an item in your basket.',
        });
      }
      taken.push(row);
    }

    const checkoutId = crypto.randomUUID();
    const paidAt = new Date();
    const bySeller = new Map();
    rows.forEach((row) => {
      const sellerId = String(row.variant.seller?._id || row.variant.seller);
      if (!bySeller.has(sellerId)) bySeller.set(sellerId, []);
      bySeller.get(sellerId).push(row);
    });

    let orders;
    try {
      const docs = [];
      for (const [sellerId, sellerRows] of bySeller) {
        const items = sellerRows.map(({ variant, quantity }) => {
          const { unitPrice, unitOriginalPrice } = getUnitPrices(variant);
          return {
            variant: variant._id,
            product: variant.product._id,
            variantCode: variant.code || '',
            titleFa: variant.product.titleFa || '',
            titleEn: variant.product.titleEn || '',
            slug: variant.product.slug || '',
            image: variant.product.images?.main || '',
            color: { title: variant.color?.title || '', hexCode: variant.color?.hexCode || '' },
            warranty: variant.warranty?.titleFa || variant.warranty?.titleEn || '',
            unitPrice,
            unitOriginalPrice,
            quantity,
            totalPrice: unitPrice * quantity,
          };
        });
        const subtotal = items.reduce((sum, item) => sum + item.unitOriginalPrice * item.quantity, 0);
        const totalPrice = items.reduce((sum, item) => sum + item.totalPrice, 0);

        docs.push({
          code: await generateOrderCode(),
          checkoutId,
          user: userId,
          seller: sellerId,
          items,
          itemsCount: items.reduce((sum, item) => sum + item.quantity, 0),
          subtotal,
          discount: subtotal - totalPrice,
          totalPrice,
          payment: {
            method: 'simulated',
            status: 'paid',
            reference: `SIM-${crypto.randomBytes(6).toString('hex').toUpperCase()}`,
            paidAt,
          },
          status: 'paid',
          statusHistory: [{ status: 'paid', at: paidAt, by: 'buyer' }],
        });
      }
      orders = await Order.insertMany(docs);
    } catch (error) {
      await rollback();
      await Order.deleteMany({ checkoutId });
      throw error;
    }

    await CartItem.deleteMany({ _id: { $in: rows.map((row) => row._id) } });

    return {
      checkoutId,
      orders: await Order.find({ checkoutId }).populate('seller', Seller.PUBLIC_FIELDS).lean(),
      totalPrice: orders.reduce((sum, order) => sum + order.totalPrice, 0),
    };
  }
}

// 10-digit order number, e.g. "3000123456"
async function generateOrderCode() {
  for (;;) {
    const code = `3${crypto.randomInt(100000000, 1000000000)}`;
    if (!(await Order.exists({ code }))) return code;
  }
}

module.exports = new CartService();
