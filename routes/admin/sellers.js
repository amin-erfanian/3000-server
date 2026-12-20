// routes/admin/sellers.js
// Responses follow the admin panel's shape: { status: 'ok', data: ... } with { items, pager } for lists.
const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const Seller = require('../../models/seller');
const Product = require('../../models/product');
const SellerProduct = require('../../models/seller-product');
const Variant = require('../../models/variant');
const Order = require('../../models/order');
const CustomError = require('../../classes/custom-error');
const authMiddleware = require('../../middlewares/authorization');
const role = require('../../middlewares/role');

router.use(authMiddleware);
router.use(role(['admin']));

const STATUSES = Seller.schema.path('status').enumValues;
const TYPES = Seller.schema.path('type').enumValues;

// Fields of the list; the details page gets the whole seller but the password
const LIST_FIELDS = 'title code phone type status isVerified isActive logo email nationalId address createdAt';
const SORTS = { newest: { createdAt: -1 }, oldest: { createdAt: 1 }, title: { title: 1, createdAt: -1 } };

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Admins may type Persian or Arabic digits
const toEnglishDigits = (text) =>
  text.replace(/[۰-۹]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d)).replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d));
// Arabic ي/ك typed for Persian ی/ک (or the other way round) still match
const persianPattern = (text) => escapeRegex(text).replace(/[یي]/g, '[یي]').replace(/[کك]/g, '[کك]');

// Same rule as Seller#isRegistrationComplete, as a query
const REGISTRATION_COMPLETE = {
  type: { $ne: 'unknown' },
  nationalId: { $nin: [null, ''] },
  title: { $nin: [null, ''] },
  email: { $nin: [null, ''] },
  'address.province': { $nin: [null, ''] },
  'address.city': { $nin: [null, ''] },
  'address.street': { $nin: [null, ''] },
  'address.postalCode': { $nin: [null, ''] },
};

const isRegistrationComplete = (seller) => {
  const { province, city, street, postalCode } = seller.address ?? {};
  return Boolean(
    seller.type !== 'unknown' && seller.nationalId && seller.title && seller.email && province && city && street && postalCode,
  );
};

// Everything but the status, so the status counts follow the other filters.
// query: { search, type, province, registration: 'complete' | 'incomplete' }
const buildBaseFilter = (query) => {
  const and = [];

  const search = toEnglishDigits(String(query.search ?? '').trim());
  if (search) {
    const regex = { $regex: persianPattern(search), $options: 'i' };
    // Phones are stored as 09xxxxxxxxx: 912…, +98912… and 0912… all match
    const phoneDigits = search.replace(/\D/g, '').replace(/^(0098|98|0)/, '');
    and.push({
      $or: [
        { title: regex },
        { code: regex },
        { nationalId: regex },
        { email: regex },
        ...(phoneDigits ? [{ phone: { $regex: phoneDigits } }] : []),
      ],
    });
  }

  if (query.type) {
    if (!TYPES.includes(query.type))
      throw new CustomError(400, 'INVALID_TYPE', { fa: 'نوع فروشنده نامعتبر است.', en: 'Invalid seller type.' });
    and.push({ type: query.type });
  }

  if (query.province) and.push({ 'address.province': String(query.province) });

  if (query.registration === 'complete') and.push(REGISTRATION_COMPLETE);
  else if (query.registration === 'incomplete') and.push({ $nor: [REGISTRATION_COMPLETE] });

  return and.length ? { $and: and } : {};
};

// { [sellerId]: count } of a collection grouped by its seller field
const countBySeller = async (Model, field, sellerIds, match = {}) => {
  const rows = await Model.aggregate([
    { $match: { [field]: { $in: sellerIds }, ...match } },
    { $group: { _id: `$${field}`, count: { $sum: 1 } } },
  ]);
  return new Map(rows.map(({ _id, count }) => [String(_id), count]));
};

/**
 * @route   GET /admin/sellers
 * @desc    Sellers with their product, variant and order counts, and a count per status for the filter.
 *          query: { search, status, type, province, registration, sort = newest, page = 1, limit = 20 }
 * @access  Admin
 */
router.get('/', async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 20));
  const sort = SORTS[req.query.sort] ?? SORTS.newest;

  const base = buildBaseFilter(req.query);
  const filters = STATUSES.includes(req.query.status) ? { ...base, status: req.query.status } : base;

  const [sellers, total, statusCounts] = await Promise.all([
    Seller.find(filters)
      .select(LIST_FIELDS)
      .sort(sort)
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    Seller.countDocuments(filters),
    Seller.aggregate([{ $match: base }, { $group: { _id: '$status', count: { $sum: 1 } } }]),
  ]);

  // Counts only for the sellers on this page
  const ids = sellers.map((seller) => seller._id);
  const [products, variants, orders] = await Promise.all([
    countBySeller(Product, 'createdBy', ids),
    countBySeller(Variant, 'seller', ids),
    countBySeller(Order, 'seller', ids),
  ]);

  const items = sellers.map((seller) => {
    const id = String(seller._id);
    return {
      ...seller,
      isRegistrationComplete: isRegistrationComplete(seller),
      productsCount: products.get(id) ?? 0,
      variantsCount: variants.get(id) ?? 0,
      ordersCount: orders.get(id) ?? 0,
    };
  });

  const counts = Object.fromEntries(STATUSES.map((status) => [status, 0]));
  statusCounts.forEach(({ _id, count }) => {
    if (_id in counts) counts[_id] = count;
  });
  counts.all = statusCounts.reduce((sum, { count }) => sum + count, 0);

  res.json({
    status: 'ok',
    data: {
      items,
      counts,
      pager: { page, item_per_page: limit, total_pages: Math.ceil(total / limit), total_rows: total },
    },
  });
});

/**
 * @route   GET /admin/sellers/provinces
 * @desc    Provinces sellers are in, for the province filter
 * @access  Admin
 */
router.get('/provinces', async (req, res) => {
  const provinces = await Seller.distinct('address.province', { 'address.province': { $nin: [null, ''] } });
  res.json({ status: 'ok', data: provinces.sort((a, b) => a.localeCompare(b, 'fa')) });
});

/**
 * @route   GET /admin/sellers/:id
 * @desc    A seller's full profile with stats: products they created (per status), products they sell,
 *          variants (and how many are in stock), orders (per status) and sales, plus their latest products and orders
 * @access  Admin
 */
router.get('/:id', async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id))
    throw new CustomError(400, 'INVALID_SELLER', { fa: 'فروشنده نامعتبر است.', en: 'Invalid seller id.' });

  const seller = await Seller.findById(req.params.id).select('-password').lean();
  if (!seller) throw new CustomError(404, 'SELLER_NOT_FOUND', { fa: 'فروشنده یافت نشد.', en: 'Seller not found.' });

  const sellerId = seller._id;
  const [productStatuses, sellingCount, variantCount, inStockCount, orderStatuses, latestProducts, latestOrders] =
    await Promise.all([
      Product.aggregate([{ $match: { createdBy: sellerId } }, { $group: { _id: '$status', count: { $sum: 1 } } }]),
      SellerProduct.countDocuments({ seller: sellerId }),
      Variant.countDocuments({ seller: sellerId }),
      Variant.countDocuments({ seller: sellerId, stock: { $gt: 0 } }),
      Order.aggregate([
        { $match: { seller: sellerId } },
        { $group: { _id: '$status', count: { $sum: 1 }, total: { $sum: '$totalPrice' } } },
      ]),
      Product.find({ createdBy: sellerId })
        .select('titleFa titleEn code status images createdAt')
        .sort({ createdAt: -1 })
        .limit(5)
        .lean(),
      Order.find({ seller: sellerId })
        .select('code status totalPrice createdAt items.quantity')
        .sort({ createdAt: -1 })
        .limit(5)
        .lean(),
    ]);

  const products = Object.fromEntries(productStatuses.map(({ _id, count }) => [_id, count]));
  products.all = productStatuses.reduce((sum, { count }) => sum + count, 0);

  const orders = Object.fromEntries(Order.STATUSES.map((status) => [status, 0]));
  orderStatuses.forEach(({ _id, count }) => {
    if (_id in orders) orders[_id] = count;
  });
  orders.all = orderStatuses.reduce((sum, { count }) => sum + count, 0);

  res.json({
    status: 'ok',
    data: {
      seller: { ...seller, isRegistrationComplete: isRegistrationComplete(seller) },
      stats: {
        products,
        selling: sellingCount,
        variants: { all: variantCount, inStock: inStockCount },
        orders,
        sales: {
          total: orderStatuses.reduce((sum, { total }) => sum + total, 0),
          delivered: orderStatuses.find(({ _id }) => _id === 'delivered')?.total ?? 0,
        },
      },
      latestProducts,
      latestOrders,
    },
  });
});

module.exports = router;
