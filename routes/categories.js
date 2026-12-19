const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const Category = require('../models/category');
const PublicId = require('../models/public-id');
const CustomError = require('../classes/custom-error');
const { ATTRIBUTES_POPULATE, withSortedAttributes, withAttributeOptions } = require('../utilities/category-attributes');
const { findPublicIdSource } = require('../utilities/public-ids');

// GET all categories
router.get('/', async (req, res) => {
  const { page = 1, limit = 50, isActive, parent, search } = req.query;

  const filter = {};

  if (isActive !== undefined) {
    filter.isActive = isActive === 'true';
  }

  if (parent !== undefined) {
    filter.parent = parent === 'null' ? null : parent;
  }

  if (search) {
    filter.$or = [
      { titleFa: { $regex: search, $options: 'i' } },
      { titleEn: { $regex: search, $options: 'i' } },
    ];
  }

  const skip = (parseInt(page) - 1) * parseInt(limit);

  const [categories, total] = await Promise.all([
    Category.find(filter)
      .populate('parent', 'titleFa titleEn slug')
      .populate(ATTRIBUTES_POPULATE)
      .sort({ order: 1, createdAt: -1 })
      .skip(skip)
      .limit(parseInt(limit)),
    Category.countDocuments(filter),
  ]);

  res.json({
    data: categories.map(withSortedAttributes),
    pagination: {
      page: parseInt(page),
      limit: parseInt(limit),
      total,
      pages: Math.ceil(total / parseInt(limit)),
    },
  });
});

// GET all categories (flat; client assembles the tree)
router.get('/tree', async (req, res) => {
  const categories = await Category.find({ isActive: true })
    .sort({ order: 1, createdAt: 1 })
    .populate(ATTRIBUTES_POPULATE)
    .lean();
  res.json(categories.map(withSortedAttributes));
});

// GET all active categories without their attributes, for pickers (flat; client assembles the tree).
// The chosen category's attributes come from GET /:id/attributes
router.get('/tree/light', async (req, res) => {
  const categories = await Category.find({ isActive: true })
    .sort({ order: 1, createdAt: 1 })
    .select('-attributes -headers')
    .lean();
  res.json(categories);
});

// GET category by ID
router.get('/:id', async (req, res) => {
  const category = await Category.findById(req.params.id)
    .populate('parent', 'titleFa titleEn slug')
    .populate(ATTRIBUTES_POPULATE);

  if (!category) {
    throw new CustomError(404, 'NOT_FOUND', {
      fa: 'دسته‌بندی یافت نشد.',
      en: 'Category not found.',
    });
  }

  res.json(await withAttributeOptions(category));
});

// GET category by slug
router.get('/slug/:slug', async (req, res) => {
  const category = await Category.findOne({ slug: req.params.slug })
    .populate('parent', 'titleFa titleEn slug')
    .populate(ATTRIBUTES_POPULATE);

  if (!category) {
    throw new CustomError(404, 'NOT_FOUND', {
      fa: 'دسته‌بندی یافت نشد.',
      en: 'Category not found.',
    });
  }

  res.json(await withAttributeOptions(category));
});

// GET the active public IDs (شناسه عمومی) a product of the category may use, by ID.
// A category without public IDs uses those of the nearest category above it that has some.
// ?type=domestic | imported: only those of the product's origin
router.get('/:id/public-ids', async (req, res) => {
  if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
    throw new CustomError(404, 'NOT_FOUND', {
      fa: 'دسته‌بندی یافت نشد.',
      en: 'Category not found.',
    });
  }

  const source = await findPublicIdSource(req.params.id);
  if (!source) return res.json([]);

  const filters = { categories: source._id, isActive: true };
  if (PublicId.TYPES.includes(req.query.type)) filters.type = req.query.type;

  const publicIds = await PublicId.find(filters).select('id description vat taxable type').sort({ id: 1 }).lean();

  res.json(publicIds.map(({ _id, ...publicId }) => publicId));
});

// GET a category's attribute links, attribute definitions populated, in display order:
// [{ attribute: {...definition}, required, filterable, isMain, order }]
router.get('/:id/attributes', async (req, res) => {
  const category = mongoose.Types.ObjectId.isValid(req.params.id)
    ? await Category.findById(req.params.id).select('attributes headers').populate(ATTRIBUTES_POPULATE).lean()
    : null;

  if (!category) {
    throw new CustomError(404, 'NOT_FOUND', {
      fa: 'دسته‌بندی یافت نشد.',
      en: 'Category not found.',
    });
  }

  res.json((await withAttributeOptions(category)).attributes);
});

// GET category breadcrumb
router.get('/:id/breadcrumb', async (req, res) => {
  const category = await Category.findById(req.params.id);

  if (!category) {
    throw new CustomError(404, 'NOT_FOUND', {
      fa: 'دسته‌بندی یافت نشد.',
      en: 'Category not found.',
    });
  }

  const breadcrumb = await Category.populate(await category.getBreadcrumb(), ATTRIBUTES_POPULATE);
  res.json(await Promise.all(breadcrumb.map(withAttributeOptions)));
});

module.exports = router;
