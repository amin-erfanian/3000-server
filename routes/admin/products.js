const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();
const productService = require('../../services/product.service');
const authMiddleware = require('../../middlewares/authorization');
const roleMiddleware = require('../../middlewares/role');
const Product = require('../../models/product');
const Seller = require('../../models/seller');
const Variant = require('../../models/variant');
const PublicId = require('../../models/public-id');
const SellerProduct = require('../../models/seller-product');
const Review = require('../../models/review');
const User = require('../../models/user');
const { deleteProductImageDirs } = require('../../services/image/productImageFiles');
const { describeProductImages } = require('../../services/image/productImageDetails');
const logger = require('../../classes/custom-logger');

router.use(authMiddleware);
router.use(roleMiddleware(['admin']));

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Persian (۰-۹) and Arabic (٠-٩) digits -> latin, then digits only
const digitsOf = (value) =>
  String(value)
    .replace(/[۰-۹]/g, (digit) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(digit))
    .replace(/[٠-٩]/g, (digit) => '٠١٢٣٤٥٦٧٨٩'.indexOf(digit))
    .replace(/\D/g, '');

// Seller filters of the product list, matched while the admin types:
// code by prefix, phone by any part of the number (0912…, 912…, +98912…), title by any part
// with Arabic ي/ك matching Persian ی/ک. Returns null when a filter can't match any seller.
const buildSellerQuery = ({ code, phone, title }) => {
  const query = {};

  if (code) {
    const digits = digitsOf(code);
    if (!digits) return null;
    query.code = { $regex: `^${digits}` };
  }

  if (phone) {
    // Stored as 09xxxxxxxxx; drop the country/trunk prefix so every form matches
    const digits = digitsOf(phone).replace(/^(0098|98|0)/, '');
    if (!digits) return null;
    query.phone = { $regex: digits };
  }

  const name = String(title ?? '').trim();
  if (name) {
    const pattern = escapeRegex(name).replace(/[یي]/g, '[یي]').replace(/[کك]/g, '[کك]');
    query.title = { $regex: pattern, $options: 'i' };
  }

  return query;
};

router.get('/', async (req, res, next) => {
  try {
    const {
      page = 1,
      limit = 20,
      sort_column = 'createdAt',
      sort_order = 'desc',
      code,
      title,
      phone,
      status,
      keyword,
      needsReview,
    } = req.query;

    const pageNum = parseInt(page, 10) || 1;
    const limitNum = parseInt(limit, 10) || 20;
    const filters = {};

    if (status) {
      const statuses = String(status).split(',');
      const allowedStatuses = Product.schema.path('status').enumValues;

      if (!statuses.every((item) => allowedStatuses.includes(item))) {
        return res.status(400).json({
          status: 'error',
          message: 'وضعیت نامعتبر است',
        });
      }

      filters.status = { $in: statuses };
    }

    // Products with at least one image flagged as possibly blurry on upload
    const needsReviewFilter =
      String(needsReview) === 'true'
        ? [{ $or: [{ 'images.main.needsReview': true }, { 'images.gallery.needsReview': true }] }]
        : [];

    const search = typeof keyword === 'string' ? keyword.trim() : '';
    if (search) {
      // Escape regex special chars so the keyword is matched literally
      const regex = { $regex: escapeRegex(search), $options: 'i' };
      filters.$or = [{ titleFa: regex }, { titleEn: regex }, { description: regex }, { code: regex }];
    }

    if (code || title || phone) {
      const sellerQuery = buildSellerQuery({ code, phone, title });
      const sellerIds = sellerQuery ? await Seller.find(sellerQuery).distinct('_id') : [];
      if (!sellerIds.length)
        return res.json({
          status: 'ok',
          data: {
            items: [],
            pager: { page: pageNum, item_per_page: limitNum, total_pages: 0, total_rows: 0 },
          },
        });

      filters.createdBy = { $in: sellerIds };
    }

    if (needsReviewFilter.length) filters.$and = needsReviewFilter;

    const sort = { [sort_column]: sort_order === 'asc' ? 1 : -1 };
    const skip = (pageNum - 1) * limitNum;

    const [items, total_rows] = await Promise.all([
      Product.find(filters)
        .populate('brand')
        .populate('category')
        .populate('createdBy', 'title phone nationalId code')
        .sort(sort)
        .skip(skip)
        .limit(limitNum)
        .lean(),
      Product.countDocuments(filters),
    ]);

    // count variants only for the products on this page (uses the variant.product index)
    const variantCounts = await Variant.aggregate([
      { $match: { product: { $in: items.map((item) => item._id) } } },
      { $group: { _id: '$product', count: { $sum: 1 } } },
    ]);
    const countByProduct = new Map(
      variantCounts.map(({ _id, count }) => [String(_id), count]),
    );
    items.forEach((item) => {
      item.variantsCount = countByProduct.get(String(item._id)) ?? 0;
    });

    res.json({
      status: 'ok',
      data: {
        sort_data: { sort_column, sort_order },
        pager: {
          page: pageNum,
          item_per_page: limitNum,
          total_pages: Math.ceil(total_rows / limitNum),
          total_rows,
        },
        items,
      },
    });
  } catch (err) {
    next(err);
  }
});

/**
 * @route   GET /api/admin/products/reference-price-requests
 * @desc    List products with unwatched reference price requests (only unwatched requests are returned)
 * @access  Private (Admin)
 */
router.get('/reference-price-requests', async (req, res, next) => {
  try {
    const { page = 1, limit = 20 } = req.query;

    const pageNum = parseInt(page, 10) || 1;
    const limitNum = parseInt(limit, 10) || 20;
    const skip = (pageNum - 1) * limitNum;
    const filters = { referencePriceRequests: { $elemMatch: { isWatched: false } } };

    const [products, total_rows] = await Promise.all([
      Product.find(filters)
        .select('titleFa titleEn code images referencePrice referencePriceRequests')
        .populate('referencePriceRequests.seller', 'title phone code')
        .sort({ updatedAt: -1 })
        .skip(skip)
        .limit(limitNum)
        .lean(),
      Product.countDocuments(filters),
    ]);

    const items = products.map((product) => ({
      ...product,
      referencePriceRequests: product.referencePriceRequests.filter(
        (request) => !request.isWatched,
      ),
    }));

    res.json({
      status: 'ok',
      data: {
        pager: {
          page: pageNum,
          item_per_page: limitNum,
          total_pages: Math.ceil(total_rows / limitNum),
          total_rows,
        },
        items,
      },
    });
  } catch (error) {
    next(error);
  }
});

/**
 * @route   PATCH /api/admin/products/:productId/reference-price-requests/watched
 * @desc    Mark reference price requests as watched without changing the price
 * @access  Private (Admin)
 * @body    { requestIds?: string[] } - when omitted, all requests are marked as watched
 */
router.patch('/:productId/reference-price-requests/watched', async (req, res, next) => {
  try {
    const { productId } = req.params;
    const { requestIds } = req.body;

    if (!mongoose.Types.ObjectId.isValid(productId)) {
      return res.status(400).json({
        status: 'error',
        message: 'شناسه محصول نامعتبر است',
      });
    }

    if (
      requestIds !== undefined &&
      (!Array.isArray(requestIds) ||
        !requestIds.length ||
        !requestIds.every((id) => mongoose.Types.ObjectId.isValid(id)))
    ) {
      return res.status(400).json({
        status: 'error',
        message: 'شناسه درخواست‌ها نامعتبر است',
      });
    }

    const product = requestIds
      ? await Product.findByIdAndUpdate(
          productId,
          { $set: { 'referencePriceRequests.$[request].isWatched': true } },
          {
            new: true,
            arrayFilters: [
              {
                'request._id': {
                  $in: requestIds.map((id) => new mongoose.Types.ObjectId(id)),
                },
              },
            ],
          },
        ).lean()
      : await Product.findByIdAndUpdate(
          productId,
          { $set: { 'referencePriceRequests.$[].isWatched': true } },
          { new: true },
        ).lean();

    if (!product) {
      return res.status(404).json({
        status: 'error',
        message: 'محصول یافت نشد',
      });
    }

    res.json({
      status: 'ok',
      data: product,
      message: 'درخواست‌ها به عنوان دیده‌شده علامت‌گذاری شدند',
    });
  } catch (error) {
    next(error);
  }
});

/**
 * @route   GET /api/admin/products/:id
 * @desc    Get product details (for viewing variant's product info)
 * @access  Private (Admin)
 */
router.get('/:id', async (req, res, next) => {
  try {
    const result = await productService.getProductById(req.params.id);
    if (result.success && result.data) {
      // File details of each image (format, dimensions, sizes); the product loads without them on failure
      try {
        result.data.imageDetails = await describeProductImages(result.data._id, result.data.images);
      } catch (error) {
        logger.error(`[product-image] details failed for product=${result.data._id}: ${error.message}`);
        result.data.imageDetails = [];
      }
      // The public ID behind `pid`, for its description and type; null for a private ID
      result.data.publicId = result.data.pid
        ? await PublicId.findOne({ id: result.data.pid }).select('id description type vat taxable').lean()
        : null;
      // The seller who created the product; populated here rather than in the shared service so
      // the seller API doesn't expose another seller's contact details
      result.data.createdBy = result.data.createdBy
        ? await Seller.findById(result.data.createdBy).select(Seller.ADMIN_FIELDS).lean()
        : null;
    }
    res.json(result);
  } catch (error) {
    next(error);
  }
});

/**
 * @route   GET /api/admin/products/:productId/variants
 * @desc    Get a product with all of its variants (from every seller)
 * @access  Private (Admin)
 */
router.get('/:productId/variants', async (req, res, next) => {
  try {
    const { productId } = req.params;

    if (!mongoose.Types.ObjectId.isValid(productId)) {
      return res.status(400).json({
        status: 'error',
        message: 'شناسه محصول نامعتبر است',
      });
    }

    const sellerFields = Seller.ADMIN_FIELDS;

    const [product, variants] = await Promise.all([
      Product.findById(productId)
        .populate('brand', 'titleFa titleEn slug logo')
        .populate('category', 'titleFa titleEn slug commission')
        .populate('createdBy', sellerFields)
        .lean(),
      Variant.find({ product: productId })
        .populate({
          path: 'product',
          select: 'titleFa titleEn code images referencePrice status category brand',
          populate: [
            { path: 'category', select: 'titleFa titleEn slug commission' },
            { path: 'brand', select: 'titleFa titleEn slug' },
          ],
        })
        .populate('seller', sellerFields)
        .populate('color')
        .populate('warranty')
        .sort({ createdAt: -1 })
        .lean(),
    ]);

    if (!product) {
      return res.status(404).json({
        status: 'error',
        message: 'محصول یافت نشد',
      });
    }

    res.json({
      status: 'ok',
      data: {
        product,
        items: variants,
        total_rows: variants.length,
      },
    });
  } catch (error) {
    next(error);
  }
});

/**
 * @route   DELETE /api/admin/products/:productId
 * @desc    Delete a product entirely, with its variants and everything referencing it
 * @access  Private (Admin)
 */
router.delete('/:productId', async (req, res, next) => {
  try {
    const { productId } = req.params;

    if (!mongoose.Types.ObjectId.isValid(productId)) {
      return res.status(400).json({
        status: 'error',
        message: 'شناسه محصول نامعتبر است',
      });
    }

    const product = await Product.findByIdAndDelete(productId).lean();

    if (!product) {
      return res.status(404).json({
        status: 'error',
        message: 'محصول یافت نشد',
      });
    }

    const [variants] = await Promise.all([
      Variant.deleteMany({ product: productId }),
      SellerProduct.deleteMany({ product: productId }),
      Review.deleteMany({ product: productId }),
      User.updateMany({ favorites: productId }, { $pull: { favorites: productId } }),
      // Every WebP variant, original and manifest of the product's images
      deleteProductImageDirs(productId),
    ]);

    res.json({
      status: 'ok',
      data: { productId, deletedVariants: variants.deletedCount },
      message: 'کالا با موفقیت حذف شد',
    });
  } catch (error) {
    next(error);
  }
});

/**
 * @route   PUT /api/admin/products/:productId/reference-price
 * @desc    Update a product's reference price and mark seller requests as watched
 * @access  Private (Admin)
 * @body    { referencePrice: number }
 */
router.put('/:productId/reference-price', async (req, res, next) => {
  try {
    const { productId } = req.params;
    const referencePrice = Number(req.body.referencePrice);

    if (!mongoose.Types.ObjectId.isValid(productId)) {
      return res.status(400).json({
        status: 'error',
        message: 'شناسه محصول نامعتبر است',
      });
    }

    if (!Number.isFinite(referencePrice) || referencePrice < 0) {
      return res.status(400).json({
        status: 'error',
        message: 'قیمت مرجع نامعتبر است',
      });
    }

    const product = await Product.findByIdAndUpdate(
      productId,
      {
        $set: {
          referencePrice,
          'referencePriceRequests.$[].isWatched': true,
        },
      },
      { new: true, runValidators: true },
    ).lean();

    if (!product) {
      return res.status(404).json({
        status: 'error',
        message: 'محصول یافت نشد',
      });
    }

    res.json({
      status: 'ok',
      data: product,
      message: 'قیمت مرجع با موفقیت به‌روزرسانی شد',
    });
  } catch (error) {
    next(error);
  }
});

/**
 * @route   POST /api/admin/products/:productId/approve
 * @desc    Approve a product
 * @access  Private (Admin)
 */
router.post('/:productId/approve', async (req, res) => {
  try {
    const adminId = req.user?._id || req.admin?._id;
    const { note } = req.body;

    if (!adminId) {
      return res.status(401).json({
        status: 'error',
        message: 'Admin authentication required',
      });
    }

    const result = await productService.approveProduct(req.params.productId, adminId, note);

    res.json({
      status: 'ok',
      data: result.data,
      message: result.message,
    });
  } catch (error) {
    const message = error?.message || 'Failed to approve product';
    const statusCode = /نامعتبر|invalid|required/i.test(message)
      ? 400
      : /یافت نشد|not found/i.test(message)
        ? 404
        : 500;

    res.status(statusCode).json({
      status: 'error',
      message,
    });
  }
});

/**
 * @route   POST /api/admin/products/:productId/reject
 * @desc    Reject a product
 * @access  Private (Admin)
 * @body    { rejectionReasons: { property: string, message: string }[] }
 *          property is a dot path to the rejected field, e.g. titleFa or attributes.model;
 *          `images` rejects the images as a whole, `images.<image id>` one image
 */
router.post('/:productId/reject', async (req, res) => {
  try {
    const adminId = req.user?._id || req.admin?._id;
    const { rejectionReasons } = req.body;

    if (!adminId) {
      return res.status(401).json({
        status: 'error',
        message: 'Admin authentication required',
      });
    }

    const result = await productService.rejectProduct(
      req.params.productId,
      adminId,
      rejectionReasons,
    );

    res.json({
      status: 'ok',
      data: result.data,
      message: result.message,
    });
  } catch (error) {
    const message = error?.message || 'Failed to reject product';
    const statusCode = /نامعتبر|الزامی|یک بار|invalid|required/i.test(message)
      ? 400
      : /یافت نشد|not found/i.test(message)
        ? 404
        : 500;

    res.status(statusCode).json({
      status: 'error',
      message,
    });
  }
});
module.exports = router;
