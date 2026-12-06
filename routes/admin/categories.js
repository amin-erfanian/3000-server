const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();
const Category = require('../../models/category');
const CustomError = require('../../classes/custom-error');

const authMiddleware = require('../../middlewares/authorization');
const roleMiddleware = require('../../middlewares/role');

router.use(authMiddleware);
router.use(roleMiddleware(['admin']));

const validatePublicIds = (publicIds) => {
  const isValid =
    Array.isArray(publicIds) &&
    publicIds.every((publicId) => publicId?.id && publicId.description?.trim());

  if (!isValid) {
    throw new CustomError(400, 'VALIDATION_ERROR', {
      fa: 'شناسه و توضیحات هر شناسه عمومی الزامی است.',
      en: 'Each public id requires an id and a description.',
    });
  }
};

// POST create new category
router.post('/', async (req, res) => {
  const { titleFa, titleEn, slug, parent, image, returnReasonAlert, isActive, commission, publicIds } =
    req.body;

  if (!titleFa || !slug) {
    throw new CustomError(400, 'VALIDATION_ERROR', {
      fa: 'عنوان فارسی و اسلاگ الزامی است.',
      en: 'Persian title and slug are required.',
    });
  }

  if (publicIds !== undefined) validatePublicIds(publicIds);

  // Check if slug already exists
  const existingCategory = await Category.findOne({ slug });
  if (existingCategory) {
    throw new CustomError(409, 'DUPLICATE_SLUG', {
      fa: 'اسلاگ تکراری است.',
      en: 'Slug already exists.',
    });
  }

  // Validate parent exists if provided
  if (parent) {
    const parentCategory = await Category.findById(parent);
    if (!parentCategory) {
      throw new CustomError(404, 'PARENT_NOT_FOUND', {
        fa: 'دسته‌بندی والد یافت نشد.',
        en: 'Parent category not found.',
      });
    }
  }

  const category = new Category({
    titleFa,
    titleEn: titleEn || '',
    slug,
    parent: parent || null,
    image: image || '',
    returnReasonAlert: returnReasonAlert || '',
    isActive: isActive !== undefined ? isActive : true,
    commission: commission !== undefined ? commission : 0,
    publicIds: publicIds || [],
  });

  await category.save();

  const populatedCategory = await Category.findById(category._id)
    .populate('parent', 'titleFa titleEn slug')
    .populate('attributes');

  res.status(201).json(populatedCategory);
});

// Same rule as the admin form's `slug` validator
const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const BATCH_MAX_ROWS = 2000;
// At most this many row errors are listed in the response message
const BATCH_MAX_REPORTED_ERRORS = 15;

// POST batch create categories (all or nothing)
// Body: { categories: [{ row, titleFa, titleEn, slug, parent, commission, publicIds }] }
// - `parent` is the parent's slug: an existing category or another row of the batch; empty for a root.
// - Rows whose slug already exists are skipped, never updated; they can still be used as parents.
router.post('/batch', async (req, res) => {
  const { categories } = req.body;

  if (!Array.isArray(categories) || categories.length === 0) {
    throw new CustomError(400, 'VALIDATION_ERROR', {
      fa: 'categories باید یک آرایه غیرخالی باشد.',
      en: 'categories must be a non-empty array.',
    });
  }
  if (categories.length > BATCH_MAX_ROWS) {
    throw new CustomError(400, 'VALIDATION_ERROR', {
      fa: `حداکثر ${BATCH_MAX_ROWS} دسته‌بندی در هر بار مجاز است.`,
      en: `At most ${BATCH_MAX_ROWS} categories are allowed per batch.`,
    });
  }

  const errors = [];
  // `row` is the excel row number sent by the client; fall back to the array position
  const rowLabel = (item, index) => {
    const row = Number(item?.row) || index + 1;
    return { fa: `سطر ${row}`, en: `Row ${row}` };
  };
  const addError = (item, index, fa, en) => {
    const label = rowLabel(item, index);
    errors.push({ fa: `${label.fa}: ${fa}`, en: `${label.en}: ${en}` });
  };

  const items = categories.map((item) => ({
    row: item?.row,
    titleFa: String(item?.titleFa ?? '').trim(),
    titleEn: String(item?.titleEn ?? '').trim(),
    slug: String(item?.slug ?? '').trim(),
    parent: String(item?.parent ?? '').trim(),
    commission: item?.commission,
    publicIds: item?.publicIds,
  }));

  const slugs = items.map((item) => item.slug).filter(Boolean);
  const parentSlugs = items.map((item) => item.parent).filter(Boolean);
  const existing = await Category.find({ slug: { $in: [...new Set([...slugs, ...parentSlugs])] } })
    .select('_id slug')
    .lean();
  const existingIdBySlug = new Map(existing.map((category) => [category.slug, category._id]));

  // Validate the new rows and give each one its id up front, so children can point at it
  const newItems = [];
  const newItemBySlug = new Map();
  let skipped = 0;

  items.forEach((item, index) => {
    if (!item.slug) {
      addError(item, index, 'اسلاگ الزامی است.', 'Slug is required.');
      return;
    }
    if (existingIdBySlug.has(item.slug)) {
      skipped += 1;
      return;
    }
    if (newItemBySlug.has(item.slug)) {
      addError(item, index, `اسلاگ «${item.slug}» در فایل تکراری است.`, `Duplicate slug "${item.slug}" in the batch.`);
      return;
    }
    if (!SLUG_REGEX.test(item.slug)) {
      addError(
        item,
        index,
        `اسلاگ «${item.slug}» فقط باید شامل حروف کوچک انگلیسی، اعداد و خط تیره باشد.`,
        `Slug "${item.slug}" must be lowercase letters, digits and hyphens.`,
      );
    }
    if (!item.titleFa) {
      addError(item, index, 'عنوان فارسی الزامی است.', 'Persian title is required.');
    }

    const commission =
      item.commission === undefined || item.commission === null || item.commission === ''
        ? 0
        : Number(item.commission);
    if (!Number.isFinite(commission) || commission < 0 || commission > 100) {
      addError(item, index, 'کمیسیون باید عددی بین ۰ تا ۱۰۰ باشد.', 'Commission must be a number from 0 to 100.');
    }

    const publicIds = item.publicIds ?? [];
    const publicIdsValid =
      Array.isArray(publicIds) &&
      publicIds.every(
        (publicId) => /^\d+$/.test(String(publicId?.id ?? '')) && String(publicId?.description ?? '').trim(),
      );
    if (!publicIdsValid) {
      addError(
        item,
        index,
        'هر شناسه عمومی باید یک عدد و توضیحات داشته باشد.',
        'Each public id needs a numeric id and a description.',
      );
    }

    const newItem = {
      index,
      source: item,
      doc: {
        _id: new mongoose.Types.ObjectId(),
        titleFa: item.titleFa,
        titleEn: item.titleEn,
        slug: item.slug,
        parent: null,
        commission: Number.isFinite(commission) ? commission : 0,
        publicIds: publicIdsValid
          ? publicIds.map((publicId) => ({
              id: String(publicId.id),
              description: String(publicId.description).trim(),
            }))
          : [],
      },
    };
    newItems.push(newItem);
    newItemBySlug.set(item.slug, newItem);
  });

  // Resolve parents: an existing category, or another new row
  for (const newItem of newItems) {
    const parentSlug = newItem.source.parent;
    if (!parentSlug) continue;

    if (parentSlug === newItem.doc.slug) {
      addError(newItem.source, newItem.index, 'دسته‌بندی نمی‌تواند والد خودش باشد.', 'A category cannot be its own parent.');
    } else if (newItemBySlug.has(parentSlug)) {
      newItem.doc.parent = newItemBySlug.get(parentSlug).doc._id;
    } else if (existingIdBySlug.has(parentSlug)) {
      newItem.doc.parent = existingIdBySlug.get(parentSlug);
    } else {
      addError(
        newItem.source,
        newItem.index,
        `دسته‌بندی والد با اسلاگ «${parentSlug}» یافت نشد.`,
        `Parent category with slug "${parentSlug}" not found.`,
      );
    }
  }

  // New rows that point at each other in a loop never reach an existing category or a root
  const newItemById = new Map(newItems.map((newItem) => [String(newItem.doc._id), newItem]));
  for (const newItem of newItems) {
    const seen = new Set();
    let current = newItem;
    while (current && current.doc.parent) {
      const id = String(current.doc._id);
      if (seen.has(id)) {
        addError(newItem.source, newItem.index, 'والدها یک حلقه ساخته‌اند.', 'Parents form a loop.');
        break;
      }
      seen.add(id);
      current = newItemById.get(String(current.doc.parent));
    }
  }

  if (errors.length > 0) {
    const shown = errors.slice(0, BATCH_MAX_REPORTED_ERRORS);
    const more = errors.length - shown.length;
    throw new CustomError(400, 'VALIDATION_ERROR', {
      fa: shown.map((e) => e.fa).join('\n') + (more > 0 ? `\nو ${more} خطای دیگر` : ''),
      en: shown.map((e) => e.en).join('\n') + (more > 0 ? `\nand ${more} more errors` : ''),
    });
  }

  if (newItems.length === 0) {
    return res.status(200).json({ count: 0, skipped });
  }

  // All rows are valid: insert them together. If the insert still fails part way
  // (e.g. a slug taken in the meantime), remove what was inserted, so nothing is kept.
  const documents = newItems.map((newItem) => newItem.doc);
  try {
    await Category.insertMany(documents, { ordered: true });
  } catch (err) {
    await Category.deleteMany({ _id: { $in: documents.map((doc) => doc._id) } });
    if (err?.code === 11000 || err?.writeErrors?.some?.((e) => e.code === 11000)) {
      throw new CustomError(409, 'DUPLICATE_SLUG', {
        fa: 'اسلاگ یکی از دسته‌بندی‌ها تکراری است. هیچ دسته‌بندی‌ای ثبت نشد.',
        en: 'A category slug already exists. No categories were created.',
      });
    }
    throw err;
  }

  res.status(201).json({ count: documents.length, skipped });
});

// PUT update category
router.put('/:id', async (req, res) => {
  const {
    titleFa,
    titleEn,
    slug,
    parent,
    image,
    returnReasonAlert,
    isActive,
    attributes,
    commission,
    publicIds,
  } = req.body;

  if (publicIds !== undefined) validatePublicIds(publicIds);

  const category = await Category.findById(req.params.id);

  if (!category) {
    throw new CustomError(404, 'NOT_FOUND', {
      fa: 'دسته‌بندی یافت نشد.',
      en: 'Category not found.',
    });
  }

  // Check if slug is being changed and if it's unique
  if (slug && slug !== category.slug) {
    const existingCategory = await Category.findOne({ slug });
    if (existingCategory) {
      throw new CustomError(409, 'DUPLICATE_SLUG', {
        fa: 'اسلاگ تکراری است.',
        en: 'Slug already exists.',
      });
    }
  }

  // Prevent setting parent to self or creating circular reference
  if (parent && parent === req.params.id) {
    throw new CustomError(400, 'INVALID_PARENT', {
      fa: 'دسته‌بندی نمی‌تواند والد خودش باشد.',
      en: 'Category cannot be its own parent.',
    });
  }

  // Validate parent exists if provided
  if (parent && parent !== category.parent?.toString()) {
    const parentCategory = await Category.findById(parent);
    if (!parentCategory) {
      throw new CustomError(404, 'PARENT_NOT_FOUND', {
        fa: 'دسته‌بندی والد یافت نشد.',
        en: 'Parent category not found.',
      });
    }
  }

  // Update fields
  if (titleFa !== undefined) category.titleFa = titleFa;
  if (titleEn !== undefined) category.titleEn = titleEn;
  if (slug !== undefined) category.slug = slug;
  if (parent !== undefined) category.parent = parent || null;
  if (image !== undefined) category.image = image;
  if (returnReasonAlert !== undefined) category.returnReasonAlert = returnReasonAlert;
  if (isActive !== undefined) category.isActive = isActive;
  if (attributes !== undefined) category.attributes = attributes;
  if (commission !== undefined) category.commission = commission;
  if (publicIds !== undefined) category.publicIds = publicIds;

  await category.save();

  const updatedCategory = await Category.findById(category._id)
    .populate('parent', 'titleFa titleEn slug')
    .populate('attributes');

  res.json(updatedCategory);
});

// DELETE category
router.delete('/:id', async (req, res) => {
  const category = await Category.findById(req.params.id);

  if (!category) {
    throw new CustomError(404, 'NOT_FOUND', {
      fa: 'دسته‌بندی یافت نشد.',
      en: 'Category not found.',
    });
  }

  // Check if category has children
  const childrenCount = await Category.countDocuments({ parent: req.params.id });
  if (childrenCount > 0) {
    throw new CustomError(400, 'HAS_CHILDREN', {
      fa: 'این دسته‌بندی دارای زیرمجموعه است و نمی‌توان آن را حذف کرد.',
      en: 'Cannot delete category with children.',
    });
  }

  // Optional: Check if category is used by products
  // const Product = require('../models/product');
  // const productsCount = await Product.countDocuments({ category: req.params.id });
  // if (productsCount > 0) {
  //   throw new CustomError(400, 'HAS_PRODUCTS', {
  //     fa: 'این دسته‌بندی دارای محصول است و نمی‌توان آن را حذف کرد.',
  //     en: 'Cannot delete category with products.',
  //   });
  // }

  await category.deleteOne();

  res.json({
    message: {
      fa: 'دسته‌بندی با موفقیت حذف شد.',
      en: 'Category deleted successfully.',
    },
  });
});

// PUT replace attributes array
router.put('/:id/attributes', async (req, res) => {
  const { attributes } = req.body;

  if (!Array.isArray(attributes)) {
    throw new CustomError(400, 'VALIDATION_ERROR', {
      fa: 'attributes باید یک آرایه باشد.',
      en: 'attributes must be an array.',
    });
  }

  const category = await Category.findByIdAndUpdate(
    req.params.id,
    { attributes },
    { new: true, runValidators: true },
  )
    .populate('parent', 'titleFa titleEn slug')
    .populate('attributes');

  if (!category) {
    throw new CustomError(404, 'NOT_FOUND', {
      fa: 'دسته‌بندی یافت نشد.',
      en: 'Category not found.',
    });
  }

  res.json(category);
});

module.exports = router;
