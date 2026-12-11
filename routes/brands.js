const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();
const Brand = require('../models/brand');
const Category = require('../models/category');
const CustomError = require('../classes/custom-error');
const authMiddleware = require('../middlewares/authorization');
const roleMiddleware = require('../middlewares/role');
const brandSlug = require('../utilities/brand-slug');

// Pending category requests are admin data, so they never leave public responses
const PUBLIC_FIELDS = '-categoryRequests';

const toPublicBrand = (brand) => {
  const { categoryRequests, ...data } = brand.toObject();
  return data;
};

router.get('/', async (req, res) => {
  const { page = 1, limit = 20, isActive, status = 'approved', search, category } = req.query;

  const filter = { status };

  if (isActive !== undefined) {
    filter.isActive = isActive === 'true';
  }

  if (category) {
    filter.categories = category;
  }

  const keyword = typeof search === 'string' ? search.trim() : '';
  if (keyword) {
    // Escape regex special chars so the keyword is matched literally
    const regex = { $regex: keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
    filter.$or = [{ titleFa: regex }, { titleEn: regex }, { slug: regex }];
  }

  const skip = (parseInt(page) - 1) * parseInt(limit);

  const [brands, total] = await Promise.all([
    Brand.find(filter).select(PUBLIC_FIELDS).sort({ createdAt: -1 }).skip(skip).limit(parseInt(limit)),
    Brand.countDocuments(filter),
  ]);

  res.json({
    data: brands,
    pagination: {
      page: parseInt(page),
      limit: parseInt(limit),
      total,
      pages: Math.ceil(total / parseInt(limit)),
    },
  });
});

/**
 * @route   POST /brands
 * @desc    Request a brand for a final category. Links an existing brand (by `brandId`, or by
 *          the slug of `titleEn`) or creates a new one; either way an admin reviews it.
 *          Responds with `type`:
 *            create       - new brand (or one still under review) waits for approval as a whole
 *            add-category - approved brand waits for approval of this category only
 *            exists       - brand is already approved for this category, nothing to review
 * @access  Private (Seller)
 */
router.post('/', authMiddleware, roleMiddleware(['seller']), async (req, res) => {
  const { brandId, titleFa, titleEn, logo, category: categoryId } = req.body;

  if (!mongoose.Types.ObjectId.isValid(categoryId)) {
    throw new CustomError(400, 'BAD_REQUEST', {
      fa: 'دسته‌بندی نامعتبر است.',
      en: 'Category is invalid.',
    });
  }

  const category = await Category.findById(categoryId).select('type');
  if (!category || category.type !== 'final') {
    throw new CustomError(400, 'BAD_REQUEST', {
      fa: 'برند فقط به دسته‌بندی نهایی اضافه می‌شود.',
      en: 'A brand can only be added to a final category.',
    });
  }

  let brand;
  let slug;

  if (brandId) {
    if (!mongoose.Types.ObjectId.isValid(brandId)) {
      throw new CustomError(400, 'BAD_REQUEST', {
        fa: 'برند نامعتبر است.',
        en: 'Brand is invalid.',
      });
    }

    brand = await Brand.findById(brandId);
    if (!brand) {
      throw new CustomError(404, 'NOT_FOUND', {
        fa: 'برند یافت نشد.',
        en: 'Brand not found.',
      });
    }
  } else {
    if (!titleFa) {
      throw new CustomError(400, 'BAD_REQUEST', {
        fa: 'عنوان فارسی الزامی است.',
        en: 'Farsi title is required.',
      });
    }

    if (!titleEn) {
      throw new CustomError(400, 'BAD_REQUEST', {
        fa: 'عنوان انگلیسی الزامی است.',
        en: 'English title is required.',
      });
    }

    slug = brandSlug(titleEn);
    if (!slug) {
      throw new CustomError(400, 'BAD_REQUEST', {
        fa: 'عنوان انگلیسی باید شامل حروف یا اعداد لاتین باشد.',
        en: 'English title must contain latin letters or digits.',
      });
    }

    // The seller may type an existing brand's full name instead of picking it
    brand = await Brand.findOne({ $or: [{ titleEn }, { slug }] });
  }

  const sellerId = req.seller._id;

  if (!brand) {
    brand = new Brand({
      titleFa,
      titleEn,
      categories: [categoryId],
      sellers: [sellerId],
      slug,
      logo,
      status: 'pending',
    });

    try {
      await brand.save();
    } catch (err) {
      if (err.code === 11000) {
        throw new CustomError(400, 'BAD_REQUEST', {
          fa: 'برندی با این عنوان انگلیسی از قبل وجود دارد.',
          en: 'A brand with this English title already exists.',
        });
      }
      throw err;
    }

    return res.status(201).json({ type: 'create', brand: toPublicBrand(brand) });
  }

  const hasCategory = brand.categories.some((id) => id.equals(categoryId));

  if (brand.status === 'approved') {
    if (hasCategory) {
      return res.json({ type: 'exists', brand: toPublicBrand(brand) });
    }

    // One pending request per category; later sellers join it so they can follow its status too
    const pendingRequest = brand.categoryRequests.find(
      (request) => request.status === 'pending' && request.category.equals(categoryId),
    );
    if (pendingRequest) {
      pendingRequest.sellers.addToSet(sellerId);
    } else {
      brand.categoryRequests.push({ category: categoryId, sellers: [sellerId] });
    }
    await brand.save();

    return res.status(201).json({ type: 'add-category', brand: toPublicBrand(brand) });
  }

  // Not approved yet (or rejected before): the category joins the brand and the whole brand is reviewed
  brand.categories.addToSet(categoryId);
  brand.sellers.addToSet(sellerId);

  if (brand.status !== 'pending') {
    // Resubmitting a rejected brand takes the seller's latest titles and logo
    if (!brandId) {
      brand.titleFa = titleFa;
      brand.titleEn = titleEn;
      if (logo) brand.logo = logo;
    }
    brand.status = 'pending';
    brand.rejectionReason = { propertyKeys: [], message: '' };
    brand.rejectionIssues = [];
  }

  await brand.save();
  res.status(201).json({ type: 'create', brand: toPublicBrand(brand) });
});

/**
 * @route   GET /brands/my
 * @desc    The seller's brand requests, newest first. One row per request:
 *            create       - a brand the seller asked for; its status is the brand's status
 *            add-category - the seller asked to list a brand under another category; its own status
 * @access  Private (Seller)
 */
router.get('/my', authMiddleware, roleMiddleware(['seller']), async (req, res) => {
  const sellerId = new mongoose.Types.ObjectId(req.seller._id);

  const brands = await Brand.find({ $or: [{ sellers: sellerId }, { 'categoryRequests.sellers': sellerId }] })
    .populate('categories', 'titleFa')
    .populate('categoryRequests.category', 'titleFa')
    .lean();

  const brandInfo = ({ _id, titleFa, titleEn, slug, logo }) => ({ brandId: _id, titleFa, titleEn, slug, logo });
  const rows = [];

  // Lean documents skip schema defaults, so brands saved before a field existed lack its array
  brands.forEach((brand) => {
    if ((brand.sellers ?? []).some((id) => id.equals(sellerId))) {
      rows.push({
        _id: brand._id,
        ...brandInfo(brand),
        type: 'create',
        categories: (brand.categories ?? []).map((category) => category?.titleFa).filter(Boolean),
        status: brand.status,
        rejectionReason: brand.status === 'rejected' ? brand.rejectionReason?.message || '' : '',
        requestedAt: brand.createdAt,
      });
    }

    (brand.categoryRequests ?? [])
      .filter((request) => (request.sellers ?? []).some((id) => id.equals(sellerId)))
      .forEach((request) => {
        rows.push({
          _id: request._id,
          ...brandInfo(brand),
          type: 'add-category',
          categories: [request.category?.titleFa].filter(Boolean),
          status: request.status,
          rejectionReason: request.rejectionReason || '',
          requestedAt: request.createdAt,
        });
      });
  });

  rows.sort((a, b) => new Date(b.requestedAt) - new Date(a.requestedAt));
  res.json(rows);
});

// GET brand by ID
router.get('/:id', async (req, res) => {
  const brand = await Brand.findById(req.params.id).select(PUBLIC_FIELDS);

  if (!brand) {
    throw new CustomError(404, 'NOT_FOUND', {
      fa: 'برند یافت نشد.',
      en: 'Brand not found.',
    });
  }

  res.json(brand);
});

// GET brand by slug
router.get('/slug/:slug', async (req, res) => {
  const brand = await Brand.findOne({ slug: req.params.slug }).select(PUBLIC_FIELDS);

  if (!brand) {
    throw new CustomError(404, 'NOT_FOUND', {
      fa: 'برند یافت نشد.',
      en: 'Brand not found.',
    });
  }

  res.json(brand);
});

module.exports = router;
