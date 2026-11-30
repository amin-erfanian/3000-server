// routes/seller/orders.js
// Responses follow the seller panel's shape: { status: 'ok', data: ... } with { items, pager } for lists.
const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const Order = require('../../models/order');
const Variant = require('../../models/variant');
const CustomError = require('../../classes/custom-error');
const authMiddleware = require('../../middlewares/authorization');
const role = require('../../middlewares/role');
// Registers the User model for populate('user')
require('../../models/user');

router.use(authMiddleware);
router.use(role(['seller']));

// Buyers see only what's needed to ship
const BUYER_FIELDS = 'phone profile.firstName profile.lastName';

const sellerId = (req) => new mongoose.Types.ObjectId(String(req.seller._id));

const toSellerOrder = (order) => ({ ...order, isNew: !order.seenBySellerAt });

const findSellerOrder = async (req) => {
  const order = await Order.findOne({ code: req.params.code, seller: req.seller._id })
    .populate('user', BUYER_FIELDS)
    .lean();
  if (!order)
    throw new CustomError(404, 'ORDER_NOT_FOUND', { fa: 'سفارش یافت نشد.', en: 'Order not found.' });
  return order;
};

/**
 * @route   GET /seller/orders
 * @desc    The seller's orders, newest first, with a count per status for the tabs.
 *          query: { status, code, page = 1, limit = 10 }
 * @access  Seller
 */
router.get('/', async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const limit = Math.min(50, Math.max(1, parseInt(req.query.limit) || 10));

  const filters = { seller: req.seller._id };
  if (Order.STATUSES.includes(req.query.status)) filters.status = req.query.status;
  // Order codes are digits only; anything else can't match (and mustn't reach the regex)
  const code = String(req.query.code || '').replace(/[^0-9]/g, '');
  if (req.query.code) filters.code = code ? { $regex: `^${code}` } : null;

  const [orders, total, statusCounts] = await Promise.all([
    Order.find(filters)
      .populate('user', BUYER_FIELDS)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    Order.countDocuments(filters),
    Order.aggregate([
      { $match: { seller: sellerId(req) } },
      { $group: { _id: '$status', count: { $sum: 1 } } },
    ]),
  ]);

  const counts = Object.fromEntries(Order.STATUSES.map((status) => [status, 0]));
  statusCounts.forEach(({ _id, count }) => (counts[_id] = count));
  counts.all = statusCounts.reduce((sum, { count }) => sum + count, 0);

  res.json({
    status: 'ok',
    data: {
      items: orders.map(toSellerOrder),
      counts,
      pager: { page, item_per_page: limit, total_pages: Math.ceil(total / limit), total_rows: total },
    },
  });
});

/**
 * @route   GET /seller/orders/unseen-count
 * @desc    How many orders the seller hasn't seen yet (the header bell badge)
 * @access  Seller
 */
router.get('/unseen-count', async (req, res) => {
  const count = await Order.countDocuments({ seller: req.seller._id, seenBySellerAt: null });
  res.json({ status: 'ok', data: { count } });
});

/**
 * @route   POST /seller/orders/mark-seen
 * @desc    Mark every order as seen; called when the seller opens the orders page
 * @access  Seller
 */
router.post('/mark-seen', async (req, res) => {
  const result = await Order.updateMany(
    { seller: req.seller._id, seenBySellerAt: null },
    { $set: { seenBySellerAt: new Date() } },
  );
  res.json({ status: 'ok', data: { marked: result.modifiedCount, count: 0 } });
});

/**
 * @route   GET /seller/orders/:code
 * @desc    One of the seller's orders by its order number
 * @access  Seller
 */
router.get('/:code', async (req, res) => {
  res.json({ status: 'ok', data: toSellerOrder(await findSellerOrder(req)) });
});

/**
 * @route   PATCH /seller/orders/:code/status
 * @desc    Move an order along: paid → processing → shipped → delivered, or cancel it before shipping.
 *          Cancelling puts the items back in stock and marks the payment refunded. body: { status }
 * @access  Seller
 */
router.patch('/:code/status', async (req, res) => {
  const target = req.body.status;
  const order = await findSellerOrder(req);

  if (!Order.SELLER_TRANSITIONS[order.status]?.includes(target))
    throw new CustomError(400, 'INVALID_STATUS_CHANGE', {
      fa: 'تغییر وضعیت سفارش به این حالت امکان‌پذیر نیست.',
      en: `Can't change an order from ${order.status} to ${target}.`,
    });

  const isCancel = target === 'cancelled';
  const updated = await Order.findOneAndUpdate(
    // Only from the status we checked, so two clicks can't cancel (and restock) twice
    { _id: order._id, status: order.status },
    {
      $set: { status: target, ...(isCancel && { 'payment.status': 'refunded' }) },
      $push: { statusHistory: { status: target, at: new Date(), by: 'seller' } },
    },
    { new: true },
  )
    .populate('user', BUYER_FIELDS)
    .lean();

  if (!updated)
    throw new CustomError(409, 'ORDER_CHANGED', {
      fa: 'وضعیت این سفارش همزمان تغییر کرده است. صفحه را دوباره بارگذاری کنید.',
      en: 'The order was changed meanwhile. Reload and try again.',
    });

  if (isCancel) {
    await Promise.all(
      order.items.map((item) => Variant.updateOne({ _id: item.variant }, { $inc: { stock: item.quantity } })),
    );
  }

  res.json({ status: 'ok', data: toSellerOrder(updated) });
});

module.exports = router;
