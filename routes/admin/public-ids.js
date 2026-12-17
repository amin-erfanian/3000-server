const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const PublicId = require('../../models/public-id');
const Category = require('../../models/category');
const Product = require('../../models/product');
const CustomError = require('../../classes/custom-error');
const { normalizePublicId, isPublicIdFormat, findPublicIdSource } = require('../../utilities/public-ids');

const authMiddleware = require('../../middlewares/authorization');
const roleMiddleware = require('../../middlewares/role');

router.use(authMiddleware);
router.use(roleMiddleware(['admin']));

const validationError = (fa, en) => new CustomError(400, 'VALIDATION_ERROR', { fa, en });

const notFound = () =>
  new CustomError(404, 'PUBLIC_ID_NOT_FOUND', {
    fa: 'شناسه عمومی یافت نشد.',
    en: 'Public ID not found.',
  });

const duplicate = (id) =>
  new CustomError(409, 'DUPLICATE_PUBLIC_ID', {
    fa: `شناسه عمومی «${id}» از قبل ثبت شده است.`,
    en: `Public ID "${id}" already exists.`,
  });

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const CATEGORIES_POPULATE = { path: 'categories', select: 'titleFa slug type' };

const BATCH_MAX_ROWS = 50000;
const BATCH_MAX_REPORTED_ERRORS = 15;

// Each check returns the cleaned value, or throws a validation error naming the field
const checkId = (value) => {
  const id = normalizePublicId(value);
  if (!isPublicIdFormat(id)) throw validationError('شناسه عمومی باید فقط عدد باشد.', 'ID must be digits only.');
  return id;
};

const checkVat = (value) => {
  const vat = value === undefined || value === null || value === '' ? 0 : Number(value);
  if (!Number.isFinite(vat) || vat < 0 || vat > 100) {
    throw validationError('مالیات بر ارزش افزوده باید عددی بین ۰ تا ۱۰۰ باشد.', 'VAT must be a number from 0 to 100.');
  }
  return vat;
};

const checkType = (value) => {
  if (!PublicId.TYPES.includes(value)) {
    throw validationError('نوع شناسه باید تولید داخل یا وارداتی باشد.', 'Type must be domestic or imported.');
  }
  return value;
};

// Category ids that exist; 400 otherwise
const checkCategories = async (value) => {
  if (!Array.isArray(value)) {
    throw validationError('دسته‌بندی‌ها باید یک آرایه باشند.', 'categories must be an array.');
  }
  const ids = [...new Set(value.map((item) => String(item?._id ?? item)))];
  if (!ids.every((id) => mongoose.Types.ObjectId.isValid(id))) {
    throw validationError('شناسه دسته‌بندی نامعتبر است.', 'A category id is invalid.');
  }
  if ((await Category.countDocuments({ _id: { $in: ids } })) !== ids.length) {
    throw new CustomError(404, 'CATEGORY_NOT_FOUND', {
      fa: 'یک یا چند دسته‌بندی یافت نشد.',
      en: 'One or more categories not found.',
    });
  }
  return ids;
};

const findPublicId = async (_id) => {
  if (!mongoose.Types.ObjectId.isValid(_id)) throw notFound();
  const publicId = await PublicId.findById(_id);
  if (!publicId) throw notFound();
  return publicId;
};

/**
 * @route   GET /admin/public-ids
 * @desc    A page of public IDs, searched in ID and description
 * @query   page, limit (max 500), search, type (domestic | imported), category (id), isActive (true | false)
 */
router.get('/', async (req, res) => {
  const { page = 1, limit = 50, search, type, category, isActive } = req.query;

  const pageNum = Math.max(parseInt(page, 10) || 1, 1);
  const limitNum = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 500);

  const filters = {};
  if (PublicId.TYPES.includes(type)) filters.type = type;
  if (isActive === 'true' || isActive === 'false') filters.isActive = isActive === 'true';
  if (category) {
    if (!mongoose.Types.ObjectId.isValid(category)) throw validationError('دسته‌بندی نامعتبر است.', 'Invalid category.');
    filters.categories = category;
  }

  const keyword = typeof search === 'string' ? search.trim() : '';
  if (keyword) {
    const digits = normalizePublicId(keyword);
    filters.$or = [
      { description: { $regex: escapeRegex(keyword), $options: 'i' } },
      ...(isPublicIdFormat(digits) ? [{ id: { $regex: `^${digits}` } }] : []),
    ];
  }

  const [items, total_rows] = await Promise.all([
    PublicId.find(filters)
      .sort({ id: 1 })
      .skip((pageNum - 1) * limitNum)
      .limit(limitNum)
      .populate(CATEGORIES_POPULATE)
      .lean(),
    PublicId.countDocuments(filters),
  ]);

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
 * @route   GET /admin/public-ids/category-links
 * @desc    The IDs linked to each category: { [category id]: [ID, ...] }, for the category Excel
 */
router.get('/category-links', async (req, res) => {
  const links = await PublicId.aggregate([
    { $match: { 'categories.0': { $exists: true } } },
    { $unwind: '$categories' },
    { $sort: { id: 1 } },
    { $group: { _id: '$categories', ids: { $push: '$id' } } },
  ]);

  res.json(Object.fromEntries(links.map((link) => [String(link._id), link.ids])));
});

/**
 * @route   GET /admin/public-ids/source/:categoryId
 * @desc    The category whose public IDs sellers get for this category: itself, or the nearest
 *          one above it with public IDs. { _id, titleFa, inherited, count } or null
 */
router.get('/source/:categoryId', async (req, res) => {
  if (!mongoose.Types.ObjectId.isValid(req.params.categoryId)) {
    throw validationError('دسته‌بندی نامعتبر است.', 'Invalid category.');
  }
  const source = await findPublicIdSource(req.params.categoryId);
  if (!source) return res.json(null);

  const count = await PublicId.countDocuments({ categories: source._id, isActive: true });
  res.json({ ...source, count });
});

/**
 * @route   POST /admin/public-ids
 * @desc    Create a public ID. Body: { id, description, vat, taxable, type, categories, isActive }
 */
router.post('/', async (req, res) => {
  const id = checkId(req.body.id);
  const fields = {
    id,
    description: String(req.body.description ?? '').trim(),
    vat: checkVat(req.body.vat),
    taxable: req.body.taxable !== false,
    type: checkType(req.body.type),
    categories: req.body.categories !== undefined ? await checkCategories(req.body.categories) : [],
    isActive: req.body.isActive !== false,
  };

  if (await PublicId.exists({ id })) throw duplicate(id);

  const publicId = await PublicId.create(fields);

  res.status(201).json(await publicId.populate(CATEGORIES_POPULATE));
});

/**
 * @route   POST /admin/public-ids/batch
 * @desc    Import the official public ID file (all or nothing). An ID that exists is updated;
 *          `categories` (slugs) are added to its links, never removed.
 * Body: { publicIds: [{ row, id, description, vat, taxable, type, categories: [slug] }] }
 */
router.post('/batch', async (req, res) => {
  const { publicIds } = req.body;

  if (!Array.isArray(publicIds) || publicIds.length === 0) {
    throw validationError('publicIds باید یک آرایه غیرخالی باشد.', 'publicIds must be a non-empty array.');
  }
  if (publicIds.length > BATCH_MAX_ROWS) {
    throw validationError(
      `حداکثر ${BATCH_MAX_ROWS} شناسه در هر بار مجاز است.`,
      `At most ${BATCH_MAX_ROWS} public IDs are allowed per batch.`,
    );
  }

  const errors = [];
  const rows = [];
  const rowById = new Map();

  publicIds.forEach((item, index) => {
    const row = Number(item?.row) || index + 1;
    const fail = (message) => errors.push(`سطر ${row}: ${message}`);
    try {
      const id = checkId(item?.id);
      if (rowById.has(id)) return fail(`شناسه «${id}» در سطر ${rowById.get(id)} هم آمده است.`);
      rowById.set(id, row);
      rows.push({
        row,
        id,
        description: String(item?.description ?? '').trim(),
        vat: checkVat(item?.vat),
        taxable: item?.taxable !== false,
        type: checkType(item?.type),
        categorySlugs: Array.isArray(item?.categories)
          ? [...new Set(item.categories.map((slug) => String(slug ?? '').trim()).filter(Boolean))]
          : [],
      });
    } catch (error) {
      fail(error.message?.fa ?? String(error));
    }
  });

  const slugs = [...new Set(rows.flatMap((row) => row.categorySlugs))];
  const categories = slugs.length ? await Category.find({ slug: { $in: slugs } }).select('slug').lean() : [];
  const categoryIdBySlug = new Map(categories.map((category) => [category.slug, category._id]));
  for (const row of rows) {
    const missing = row.categorySlugs.filter((slug) => !categoryIdBySlug.has(slug));
    if (missing.length) errors.push(`سطر ${row.row}: دسته‌بندی با اسلاگ ${missing.map((s) => `«${s}»`).join('، ')} یافت نشد.`);
  }

  if (errors.length) {
    const shown = errors.slice(0, BATCH_MAX_REPORTED_ERRORS);
    const more = errors.length - shown.length;
    throw validationError(
      shown.join('\n') + (more > 0 ? `\nو ${more} خطای دیگر` : ''),
      `${errors.length} invalid rows; see the Persian message.`,
    );
  }

  const result = await PublicId.bulkWrite(
    rows.map((row) => ({
      updateOne: {
        filter: { id: row.id },
        update: {
          $set: { description: row.description, vat: row.vat, taxable: row.taxable, type: row.type },
          $setOnInsert: { isActive: true },
          ...(row.categorySlugs.length && {
            $addToSet: { categories: { $each: row.categorySlugs.map((slug) => categoryIdBySlug.get(slug)) } },
          }),
        },
        upsert: true,
      },
    })),
    { ordered: false },
  );

  res.status(201).json({
    total: rows.length,
    created: result.upsertedCount,
    updated: result.modifiedCount,
  });
});

/**
 * @route   PUT /admin/public-ids/:id
 * @desc    Update a public ID (by its document _id); `categories`, when sent, replaces its links.
 *          A changed ID is also written into the products that chose the old one.
 */
router.put('/:id', async (req, res) => {
  const publicId = await findPublicId(req.params.id);
  const previousId = publicId.id;
  const { id, description, vat, taxable, type, categories, isActive } = req.body;

  if (id !== undefined) {
    const cleanId = checkId(id);
    if (cleanId !== publicId.id && (await PublicId.exists({ id: cleanId }))) throw duplicate(cleanId);
    publicId.id = cleanId;
  }
  if (description !== undefined) publicId.description = String(description ?? '').trim();
  if (vat !== undefined) publicId.vat = checkVat(vat);
  if (taxable !== undefined) publicId.taxable = taxable !== false;
  if (type !== undefined) publicId.type = checkType(type);
  if (categories !== undefined) publicId.categories = await checkCategories(categories);
  if (isActive !== undefined) publicId.isActive = isActive !== false;

  await publicId.save();
  if (publicId.id !== previousId) await Product.updateMany({ pid: previousId }, { $set: { pid: publicId.id } });

  res.json(await publicId.populate(CATEGORIES_POPULATE));
});

/**
 * @route   DELETE /admin/public-ids/:id
 * @desc    Delete a public ID. Products that chose it keep the ID string they stored.
 */
router.delete('/:id', async (req, res) => {
  const publicId = await findPublicId(req.params.id);
  await publicId.deleteOne();

  res.json({ deleted: true });
});

module.exports = router;
