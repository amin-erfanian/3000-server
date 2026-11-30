// routes/buyer/orders.js
const express = require('express');
const router = express.Router();
const Order = require('../../models/order');
const Seller = require('../../models/seller');
const CustomError = require('../../classes/custom-error');
const authMiddleware = require('../../middlewares/authorization');
const role = require('../../middlewares/role');

router.use(authMiddleware);
router.use(role(['user']));

/**
 * @route   GET /orders
 * @desc    The user's orders, newest first. query: { checkoutId, page = 1, limit = 20 }
 * @access  User
 */
router.get('/', async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const limit = Math.min(50, Math.max(1, parseInt(req.query.limit) || 20));
  const filters = { user: req.user._id };
  if (req.query.checkoutId) filters.checkoutId = String(req.query.checkoutId);

  const [orders, total] = await Promise.all([
    Order.find(filters)
      .populate('seller', Seller.PUBLIC_FIELDS)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    Order.countDocuments(filters),
  ]);

  res.json({ data: orders, pagination: { page, limit, total, pages: Math.ceil(total / limit) } });
});

/**
 * @route   GET /orders/:code
 * @desc    One of the user's orders by its order number
 * @access  User
 */
router.get('/:code', async (req, res) => {
  const order = await Order.findOne({ code: req.params.code, user: req.user._id })
    .populate('seller', Seller.PUBLIC_FIELDS)
    .lean();
  if (!order)
    throw new CustomError(404, 'ORDER_NOT_FOUND', { fa: 'سفارش یافت نشد.', en: 'Order not found.' });
  res.json({ data: order });
});

module.exports = router;
