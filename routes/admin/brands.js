const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const Brand = require('../../models/brand');
const Category = require('../../models/category');
const Product = require('../../models/product');
const CustomError = require('../../classes/custom-error');
const brandSlug = require('../../utilities/brand-slug');

const authMiddleware = require('../../middlewares/authorization');
const roleMiddleware = require('../../middlewares/role');

router.use(authMiddleware);
router.use(roleMiddleware(['admin']));

const notFound = () =>
  new CustomError(404, 'NOT_FOUND', {
    fa: 'برند یافت نشد.',
    en: 'Brand not found.',
  });

const requireReason = (reason) => {
  if (!reason || reason.trim() === '') {
    throw new CustomError(400, 'BAD_REQUEST', {
      fa: 'دلیل رد الزامی است.',
      en: 'Rejection reason is required.',
    });
  }
};

const REQUEST_TYPES = ['create', 'add-category'];

/**
 * @route   GET /admin/brands
 * @desc    List brands with their category requests. Filters:
 *            status - brand status, or category request status (pending, approved, rejected, draft)
 *            type   - create: match on the brand itself; add-category: match on its category requests
 *            search - titleFa, titleEn or slug
 *          With `status`, only the category requests in that status are returned.
 * @access  Private (Admin)
 */
router.get('/', async (req, res) => {
  const { page = 1, limit = 20, status, type, search } = req.query;

  const pageNum = parseInt(page, 10) || 1;
  const limitNum = parseInt(limit, 10) || 20;
  const skip = (pageNum - 1) * limitNum;

  if (status && !Brand.schema.path('status').enumValues.includes(status)) {
    throw new CustomError(400, 'BAD_REQUEST', { fa: 'وضعیت نامعتبر است.', en: 'Status is invalid.' });
  }
  if (type && !REQUEST_TYPES.includes(type)) {
    throw new CustomError(400, 'BAD_REQUEST', { fa: 'نوع درخواست نامعتبر است.', en: 'Request type is invalid.' });
  }

  const brandMatch = status ? { status } : {};
  const requestMatch = { categoryRequests: { $elemMatch: status ? { status } : { _id: { $exists: true } } } };

  const conditions = [];
  if (type === 'create') conditions.push(brandMatch);
  else if (type === 'add-category') conditions.push(requestMatch);
  else if (status) conditions.push({ $or: [brandMatch, requestMatch] });

  const keyword = typeof search === 'string' ? search.trim() : '';
  if (keyword) {
    // Escape regex special chars so the keyword is matched literally
    const regex = { $regex: keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
    conditions.push({ $or: [{ titleFa: regex }, { titleEn: regex }, { slug: regex }] });
  }

  const filters = conditions.length ? { $and: conditions } : {};

  const [brands, total_rows] = await Promise.all([
    Brand.find(filters)
      .sort({ updatedAt: -1 })
      .skip(skip)
      .limit(limitNum)
      .populate('categories', 'titleFa titleEn')
      .populate('sellers', 'title code')
      .populate('categoryRequests.category', 'titleFa titleEn')
      .populate('categoryRequests.sellers', 'title code')
      .lean(),
    Brand.countDocuments(filters),
  ]);

  // Lean documents skip schema defaults, so brands saved before categoryRequests existed lack it
  const items = brands.map((brand) => ({
    ...brand,
    categoryRequests:
      type === 'create'
        ? []
        : (brand.categoryRequests ?? [])
            .filter((request) => !status || request.status === status)
            // Pending requests first, then newest
            .sort((a, b) => (b.status === 'pending') - (a.status === 'pending') || b.createdAt - a.createdAt),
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
});

/**
 * @route   PUT /admin/brands/:id
 * @desc    Edit a brand
 * @access  Private (Admin)
 */
router.put('/:id', async (req, res) => {
  const { titleFa, titleEn, categories, logo, isActive, status } = req.body;

  const brand = mongoose.Types.ObjectId.isValid(req.params.id) ? await Brand.findById(req.params.id) : null;
  if (!brand) throw notFound();

  if (titleFa !== undefined && (typeof titleFa !== 'string' || !titleFa.trim())) {
    throw new CustomError(400, 'BAD_REQUEST', {
      fa: 'عنوان فارسی الزامی است.',
      en: 'Farsi title is required.',
    });
  }

  if (categories !== undefined) {
    const ids = Array.isArray(categories) ? [...new Set(categories.map(String))] : null;
    const finalCount =
      ids && ids.every((id) => mongoose.Types.ObjectId.isValid(id))
        ? await Category.countDocuments({ _id: { $in: ids }, type: 'final' })
        : -1;
    if (finalCount !== ids?.length) {
      throw new CustomError(400, 'BAD_REQUEST', {
        fa: 'برند فقط به دسته‌بندی نهایی اضافه می‌شود.',
        en: 'A brand can only be added to final categories.',
      });
    }
    req.body.categories = ids;
  }

  if (titleEn && titleEn !== brand.titleEn) {
    const existing = await Brand.findOne({
      $or: [{ titleEn }, { slug: brandSlug(titleEn) }],
      _id: { $ne: brand._id },
    });
    if (existing) {
      throw new CustomError(400, 'BAD_REQUEST', {
        fa: 'برندی با این عنوان انگلیسی از قبل وجود دارد.',
        en: 'A brand with this English title already exists.',
      });
    }
    brand.slug = brandSlug(titleEn);
    brand.titleEn = titleEn;
  }

  if (titleFa !== undefined) brand.titleFa = titleFa.trim();
  if (categories !== undefined) brand.categories = req.body.categories;
  if (logo !== undefined) brand.logo = logo;
  if (isActive !== undefined) brand.isActive = isActive;
  if (status !== undefined) brand.status = status;

  await brand.save();
  res.json(brand);
});

/**
 * @route   DELETE /admin/brands/:id
 * @desc    Delete a brand that no product uses
 * @access  Private (Admin)
 */
router.delete('/:id', async (req, res) => {
  const brand = mongoose.Types.ObjectId.isValid(req.params.id) ? await Brand.findById(req.params.id) : null;
  if (!brand) throw notFound();

  const usedBy = await Product.countDocuments({ brand: brand._id });
  if (usedBy) {
    throw new CustomError(409, 'BRAND_IN_USE', {
      fa: `این برند در ${usedBy.toLocaleString('fa-IR')} کالا استفاده شده و قابل حذف نیست.`,
      en: `This brand is used by ${usedBy} product(s) and cannot be deleted.`,
    });
  }

  await brand.deleteOne();
  res.json({ status: 'ok', data: { _id: brand._id } });
});

/**
 * @route   POST /admin/brands/:id/approve
 * @desc    Approve a new brand together with its categories
 * @access  Private (Admin)
 */
router.post('/:id/approve', async (req, res) => {
  const brand = await Brand.findById(req.params.id);
  if (!brand) throw notFound();

  brand.status = 'approved';
  brand.rejectionReason = { propertyKeys: [], message: '' };
  brand.rejectionIssues = [];
  await brand.save();
  res.json(brand);
});

/**
 * @route   POST /admin/brands/:id/reject
 * @desc    Reject a new brand as a whole
 * @access  Private (Admin)
 */
router.post('/:id/reject', async (req, res) => {
  const { reason, propertyKeys = [] } = req.body;
  requireReason(reason);

  const brand = await Brand.findById(req.params.id);
  if (!brand) throw notFound();

  brand.status = 'rejected';
  brand.rejectionReason = {
    propertyKeys,
    message: reason.trim(),
    rejectedAt: new Date(),
    rejectedBy: req.admin._id,
  };
  await brand.save();
  res.json(brand);
});

const findPendingCategoryRequest = async (brandId, requestId) => {
  const brand = await Brand.findById(brandId);
  if (!brand) throw notFound();

  const request = brand.categoryRequests.id(requestId);
  if (!request || request.status !== 'pending') {
    throw new CustomError(404, 'NOT_FOUND', {
      fa: 'درخواست افزودن دسته‌بندی یافت نشد یا قبلا بررسی شده است.',
      en: 'Category request not found or already reviewed.',
    });
  }

  return { brand, request };
};

/**
 * @route   POST /admin/brands/:id/category-requests/:requestId/approve
 * @desc    Add the requested category to an approved brand
 * @access  Private (Admin)
 */
router.post('/:id/category-requests/:requestId/approve', async (req, res) => {
  const { brand, request } = await findPendingCategoryRequest(req.params.id, req.params.requestId);

  brand.categories.addToSet(request.category);
  request.status = 'approved';
  request.reviewedAt = new Date();
  request.reviewedBy = req.admin._id;
  await brand.save();
  res.json(brand);
});

/**
 * @route   POST /admin/brands/:id/category-requests/:requestId/reject
 * @desc    Reject adding the requested category; the brand itself is untouched
 * @access  Private (Admin)
 */
router.post('/:id/category-requests/:requestId/reject', async (req, res) => {
  const { reason } = req.body;
  requireReason(reason);

  const { brand, request } = await findPendingCategoryRequest(req.params.id, req.params.requestId);

  request.status = 'rejected';
  request.rejectionReason = reason.trim();
  request.reviewedAt = new Date();
  request.reviewedBy = req.admin._id;
  await brand.save();
  res.json(brand);
});

module.exports = router;
