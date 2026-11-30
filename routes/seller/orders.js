// routes/seller/orders.js
const express = require('express');
const router = express.Router();
const Order = require('../../models/order');
// Registers the User model for populate('user')
require('../../models/user');
const CustomError = require('../../classes/custom-error');
const authMiddleware = require('../../middlewares/authorization');
const role = require('../../middlewares/role');

router.use(authMiddleware);
router.use(role(['seller']));

// Buyers see only what's needed to ship
const BUYER_FIELDS = 'phone profile.firstName profile.lastName';

/**
 * @route   GET /seller/orders
 * @desc    Orders placed with the logged-in seller, newest first. query: { status, page = 1, limit = 20 }
 * @access  Seller
 */
router.get('/', async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const limit = Math.min(50, Math.max(1, parseInt(req.query.limit) || 20));
  const filters = { seller: req.seller._id };
  if (Order.STATUSES.includes(req.query.status)) filters.status = req.query.status;

  const [orders, total] = await Promise.all([
    Order.find(filters)
      .populate('user', BUYER_FIELDS)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    Order.countDocuments(filters),
  ]);

  res.json({ data: orders, pagination: { page, limit, total, pages: Math.ceil(total / limit) } });
});

/**
 * @route   GET /seller/orders/:code
 * @desc    One of the seller's orders by its order number
 * @access  Seller
 */
router.get('/:code', async (req, res) => {
  const order = await Order.findOne({ code: req.params.code, seller: req.seller._id })
    .populate('user', BUYER_FIELDS)
    .lean();
  if (!order)
    throw new CustomError(404, 'ORDER_NOT_FOUND', { fa: 'سفارش یافت نشد.', en: 'Order not found.' });
  res.json({ data: order });
});

module.exports = router;
