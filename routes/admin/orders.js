// routes/admin/orders.js
// Responses follow the admin panel's shape: { status: 'ok', data: ... } with { items, pager } for lists.
const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const Order = require('../../models/order');
const Product = require('../../models/product');
const Seller = require('../../models/seller');
const CustomError = require('../../classes/custom-error');
const authMiddleware = require('../../middlewares/authorization');
const role = require('../../middlewares/role');
// Registers the User model for populate('user')
require('../../models/user');

router.use(authMiddleware);
router.use(role(['admin']));

const SELLER_FIELDS = 'title code phone';
const BUYER_FIELDS = 'phone profile.firstName profile.lastName';

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Admins may type Persian or Arabic digits
const toEnglishDigits = (text) =>
  text.replace(/[۰-۹]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d)).replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d));

// Matches the keyword against everything that identifies an order, its items, their variants and products:
// order code, checkout id, payment trace number, item titles, slug and variant code (copied onto the order),
// product code and pid (looked up on the product), and any of their database ids
const buildSearchFilter = async (search) => {
  const keyword = toEnglishDigits(String(search || '').trim());
  if (!keyword) return null;

  const regex = { $regex: escapeRegex(keyword), $options: 'i' };
  const or = [
    { code: regex },
    { checkoutId: regex },
    { 'payment.reference': regex },
    { 'items.titleFa': regex },
    { 'items.titleEn': regex },
    { 'items.slug': regex },
    { 'items.variantCode': regex },
  ];

  if (mongoose.isValidObjectId(keyword) && /^[0-9a-f]{24}$/i.test(keyword)) {
    const id = new mongoose.Types.ObjectId(keyword);
    or.push({ _id: id }, { 'items.product': id }, { 'items.variant': id });
  }

  const products = await Product.find({ $or: [{ code: regex }, { pid: regex }] })
    .select('_id')
    .limit(500)
    .lean();
  if (products.length) or.push({ 'items.product': { $in: products.map((p) => p._id) } });

  return { $or: or };
};

/**
 * @route   GET /admin/orders
 * @desc    All orders, newest first, with a count per status (for the same seller and search) for the filter.
 *          query: { status, seller, search, page = 1, limit = 20 }
 * @access  Admin
 */
router.get('/', async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 20));

  // Everything but the status, so the status counts follow the other filters
  const base = {};
  if (req.query.seller) {
    if (!mongoose.isValidObjectId(req.query.seller))
      throw new CustomError(400, 'INVALID_SELLER', { fa: 'فروشنده نامعتبر است.', en: 'Invalid seller id.' });
    base.seller = new mongoose.Types.ObjectId(String(req.query.seller));
  }
  const searchFilter = await buildSearchFilter(req.query.search);
  if (searchFilter) Object.assign(base, searchFilter);

  const filters = { ...base };
  if (Order.STATUSES.includes(req.query.status)) filters.status = req.query.status;

  const [orders, total, statusCounts] = await Promise.all([
    Order.find(filters)
      .populate('seller', SELLER_FIELDS)
      .populate('user', BUYER_FIELDS)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    Order.countDocuments(filters),
    Order.aggregate([{ $match: base }, { $group: { _id: '$status', count: { $sum: 1 } } }]),
  ]);

  const counts = Object.fromEntries(Order.STATUSES.map((status) => [status, 0]));
  statusCounts.forEach(({ _id, count }) => {
    if (_id in counts) counts[_id] = count;
  });
  counts.all = statusCounts.reduce((sum, { count }) => sum + count, 0);

  res.json({
    status: 'ok',
    data: {
      items: orders,
      counts,
      pager: { page, item_per_page: limit, total_pages: Math.ceil(total / limit), total_rows: total },
    },
  });
});

/**
 * @route   GET /admin/orders/sellers
 * @desc    Sellers that have at least one order, for the seller filter
 * @access  Admin
 */
router.get('/sellers', async (req, res) => {
  const ids = await Order.distinct('seller');
  const sellers = await Seller.find({ _id: { $in: ids } })
    .select(SELLER_FIELDS)
    .sort({ title: 1 })
    .lean();
  res.json({ status: 'ok', data: sellers });
});

/**
 * @route   PATCH /admin/orders/:code/status
 * @desc    Move an order on after the seller marked it ready: ready-to-collect → collected → shipped → delivered.
 *          body: { status }
 * @access  Admin
 */
router.patch('/:code/status', async (req, res) => {
  const target = req.body.status;
  const order = await Order.findOne({ code: req.params.code }).lean();
  if (!order)
    throw new CustomError(404, 'ORDER_NOT_FOUND', { fa: 'سفارش یافت نشد.', en: 'Order not found.' });

  if (!Order.ADMIN_TRANSITIONS[order.status]?.includes(target))
    throw new CustomError(400, 'INVALID_STATUS_CHANGE', {
      fa: 'تغییر وضعیت سفارش به این حالت امکان‌پذیر نیست.',
      en: `Can't change an order from ${order.status} to ${target}.`,
    });

  const updated = await Order.findOneAndUpdate(
    // Only from the status we checked, so a concurrent change isn't overwritten
    { _id: order._id, status: order.status },
    {
      $set: { status: target },
      $push: { statusHistory: { status: target, at: new Date(), by: 'admin' } },
    },
    { new: true, runValidators: true },
  )
    .populate('seller', SELLER_FIELDS)
    .populate('user', BUYER_FIELDS)
    .lean();

  if (!updated)
    throw new CustomError(409, 'ORDER_CHANGED', {
      fa: 'وضعیت این سفارش همزمان تغییر کرده است. صفحه را دوباره بارگذاری کنید.',
      en: 'The order was changed meanwhile. Reload and try again.',
    });

  res.json({ status: 'ok', data: updated });
});

module.exports = router;
