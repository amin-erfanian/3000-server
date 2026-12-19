const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();
const Category = require('../../models/category');
const Product = require('../../models/product');
const PublicId = require('../../models/public-id');
const CustomError = require('../../classes/custom-error');
const {
  ATTRIBUTES_POPULATE,
  withAttributeOptions,
  normalizeCategoryAttributes,
  normalizeHeaders,
  assertFinalCategory,
} = require('../../utilities/category-attributes');
const {
  cleanPublicIdList,
  unknownPublicIds,
  resolvePublicIdList,
  setCategoryPublicIds,
  addCategoryPublicIds,
} = require('../../utilities/public-ids');

const authMiddleware = require('../../middlewares/authorization');
const roleMiddleware = require('../../middlewares/role');

router.use(authMiddleware);
router.use(roleMiddleware(['admin']));

const validateTypeAndOrder = (type, order) => {
  if (type !== undefined && !Category.TYPES.includes(type)) {
    throw new CustomError(400, 'VALIDATION_ERROR', {
      fa: `نوع دسته‌بندی باید یکی از ${Category.TYPES.join('، ')} باشد.`,
      en: `Category type must be one of ${Category.TYPES.join(', ')}.`,
    });
  }
  if (order !== undefined && !Number.isInteger(order)) {
    throw new CustomError(400, 'VALIDATION_ERROR', {
      fa: 'ترتیب نمایش باید عدد صحیح باشد.',
      en: 'Order must be an integer.',
    });
  }
};

// Categories saved before `type` existed have none; they count as final
const typeOf = (category) => category.type ?? 'final';

const displayCannotHaveChildren = (category) =>
  new CustomError(400, 'INVALID_PARENT', {
    fa: `دسته‌بندی «${category.titleFa}» نمایشی است و نمی‌تواند زیرمجموعه داشته باشد.`,
    en: `Category "${category.slug}" is a display category and cannot have children.`,
  });

// Only final categories have attributes, so one that has them can't become a parent
const finalHasAttributes = (category) =>
  new CustomError(400, 'PARENT_HAS_ATTRIBUTES', {
    fa: `دسته‌بندی «${category.titleFa}» ویژگی دارد و فقط دسته‌بندی نهایی ویژگی دارد؛ ابتدا ویژگی‌های آن را حذف کنید.`,
    en: `Category "${category.slug}" has attributes, which only a final category can have; remove them first.`,
  });

const finalHasProducts = (category, count) =>
  new CustomError(400, 'PARENT_HAS_PRODUCTS', {
    fa: `دسته‌بندی «${category.titleFa}» ${count} کالا دارد؛ ابتدا کالاها را به دسته‌بندی دیگری منتقل کنید.`,
    en: `Category "${category.slug}" has ${count} products; move them to another category first.`,
  });

// A category with children is a parent: a final category becomes one when it gets its
// first child (markAsParent). That is refused while products are listed in it, since they
// would be left in a parent, and a display category can't have children at all.
const assertCanHaveChildren = async (parentCategory) => {
  const type = typeOf(parentCategory);
  if (type === 'display') throw displayCannotHaveChildren(parentCategory);
  if (type === 'final') {
    const productsCount = await Product.countDocuments({ category: parentCategory._id });
    if (productsCount > 0) throw finalHasProducts(parentCategory, productsCount);
    if (parentCategory.attributes?.length > 0) throw finalHasAttributes(parentCategory);
  }
};

// Run after the child is saved. Parents and collections keep their type.
const markAsParent = (parentIds) =>
  Category.updateMany(
    { _id: { $in: parentIds }, type: { $nin: ['parent', 'collection'] } },
    { type: 'parent' },
  );

// POST create new category
// `publicIds`: the IDs (strings) of registered public IDs the category may use
router.post('/', async (req, res) => {
  const {
    titleFa,
    titleEn,
    slug,
    parent,
    type,
    order,
    image,
    returnReasonAlert,
    isActive,
    commission,
    publicIds,
  } = req.body;

  if (!titleFa || !slug) {
    throw new CustomError(400, 'VALIDATION_ERROR', {
      fa: 'عنوان فارسی و اسلاگ الزامی است.',
      en: 'Persian title and slug are required.',
    });
  }

  const linkedPublicIds = publicIds !== undefined ? await resolvePublicIdList(publicIds) : [];
  validateTypeAndOrder(type, order);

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
    await assertCanHaveChildren(parentCategory);
  }

  const category = new Category({
    titleFa,
    titleEn: titleEn || '',
    slug,
    parent: parent || null,
    ...(type !== undefined && { type }),
    ...(order !== undefined && { order }),
    image: image || '',
    returnReasonAlert: returnReasonAlert || '',
    isActive: isActive !== undefined ? isActive : true,
    commission: commission !== undefined ? commission : 0,
  });

  await category.save();
  if (parent) await markAsParent([parent]);
  await setCategoryPublicIds(category._id, linkedPublicIds);

  const populatedCategory = await Category.findById(category._id)
    .populate('parent', 'titleFa titleEn slug')
    .populate(ATTRIBUTES_POPULATE);

  res.status(201).json(await withAttributeOptions(populatedCategory));
});

// Same rule as the admin form's `slug` validator
const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const BATCH_MAX_ROWS = 2000;
// At most this many row errors are listed in the response message
const BATCH_MAX_REPORTED_ERRORS = 15;

// POST batch create categories (all or nothing)
// Body: { categories: [{ row, titleFa, titleEn, slug, parent, type, order, commission, publicIds }] }
// - `publicIds` lists the IDs (strings) of registered public IDs the category may use.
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
    type: String(item?.type ?? '').trim(),
    order: item?.order,
    commission: item?.commission,
    publicIds: item?.publicIds,
  }));

  const slugs = items.map((item) => item.slug).filter(Boolean);
  const parentSlugs = items.map((item) => item.parent).filter(Boolean);
  const existing = await Category.find({ slug: { $in: [...new Set([...slugs, ...parentSlugs])] } })
    .select('_id slug titleFa type attributes')
    .lean();
  const existingIdBySlug = new Map(existing.map((category) => [category.slug, category._id]));
  const existingBySlug = new Map(existing.map((category) => [category.slug, category]));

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

    const type = item.type || 'final';
    if (!Category.TYPES.includes(type)) {
      addError(
        item,
        index,
        `نوع «${item.type}» نامعتبر است؛ یکی از ${Category.TYPES.join('، ')} مجاز است.`,
        `Type "${item.type}" is invalid; allowed: ${Category.TYPES.join(', ')}.`,
      );
    }

    const order = item.order === undefined || item.order === null || item.order === '' ? 0 : Number(item.order);
    if (!Number.isInteger(order)) {
      addError(item, index, 'ترتیب نمایش باید عدد صحیح باشد.', 'Order must be an integer.');
    }

    const commission =
      item.commission === undefined || item.commission === null || item.commission === ''
        ? 0
        : Number(item.commission);
    if (!Number.isFinite(commission) || commission < 0 || commission > 100) {
      addError(item, index, 'کمیسیون باید عددی بین ۰ تا ۱۰۰ باشد.', 'Commission must be a number from 0 to 100.');
    }

    let publicIds = [];
    try {
      publicIds = cleanPublicIdList(item.publicIds ?? []);
    } catch (error) {
      addError(item, index, error.message.fa, error.message.en);
    }

    const newItem = {
      index,
      source: item,
      publicIds,
      doc: {
        _id: new mongoose.Types.ObjectId(),
        titleFa: item.titleFa,
        titleEn: item.titleEn,
        slug: item.slug,
        parent: null,
        type,
        order: Number.isInteger(order) ? order : 0,
        commission: Number.isFinite(commission) ? commission : 0,
      },
    };
    newItems.push(newItem);
    newItemBySlug.set(item.slug, newItem);
  });

  // Resolve parents: an existing category, or another new row.
  // Same rule as a single create (assertCanHaveChildren): a final parent becomes a parent,
  // a display parent is refused.
  // Existing final parents still need their products checked: id -> first row under it
  const existingFinalParents = new Map();
  const displayParentError = (newItem, parent) => {
    const error = displayCannotHaveChildren(parent);
    addError(newItem.source, newItem.index, error.message.fa, error.message.en);
  };

  for (const newItem of newItems) {
    const parentSlug = newItem.source.parent;
    if (!parentSlug) continue;

    if (parentSlug === newItem.doc.slug) {
      addError(newItem.source, newItem.index, 'دسته‌بندی نمی‌تواند والد خودش باشد.', 'A category cannot be its own parent.');
    } else if (newItemBySlug.has(parentSlug)) {
      const parentDoc = newItemBySlug.get(parentSlug).doc;
      newItem.doc.parent = parentDoc._id;
      // A new row has no products yet, so it can simply become a parent
      if (parentDoc.type === 'display') displayParentError(newItem, parentDoc);
      else if (parentDoc.type === 'final') parentDoc.type = 'parent';
    } else if (existingIdBySlug.has(parentSlug)) {
      const parent = existingBySlug.get(parentSlug);
      newItem.doc.parent = parent._id;
      if (typeOf(parent) === 'display') displayParentError(newItem, parent);
      else if (typeOf(parent) === 'final' && parent.attributes?.length > 0) {
        const error = finalHasAttributes(parent);
        addError(newItem.source, newItem.index, error.message.fa, error.message.en);
      } else if (typeOf(parent) === 'final' && !existingFinalParents.has(String(parent._id))) {
        existingFinalParents.set(String(parent._id), { parent, newItem });
      }
    } else {
      addError(
        newItem.source,
        newItem.index,
        `دسته‌بندی والد با اسلاگ «${parentSlug}» یافت نشد.`,
        `Parent category with slug "${parentSlug}" not found.`,
      );
    }
  }

  // Public IDs must be registered before categories can use them
  const unknown = new Set(await unknownPublicIds([...new Set(newItems.flatMap((newItem) => newItem.publicIds))]));
  for (const newItem of newItems) {
    const missing = newItem.publicIds.filter((id) => unknown.has(id));
    if (missing.length) {
      addError(
        newItem.source,
        newItem.index,
        `شناسه‌های عمومی ثبت‌نشده: ${missing.join('، ')}`,
        `Unregistered public IDs: ${missing.join(', ')}`,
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

  // An existing final category with products can't become a parent
  if (existingFinalParents.size > 0) {
    const productCounts = await Product.aggregate([
      { $match: { category: { $in: [...existingFinalParents.values()].map(({ parent }) => parent._id) } } },
      { $group: { _id: '$category', count: { $sum: 1 } } },
    ]);
    for (const { _id, count } of productCounts) {
      const { parent, newItem } = existingFinalParents.get(String(_id));
      const error = finalHasProducts(parent, count);
      addError(newItem.source, newItem.index, error.message.fa, error.message.en);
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

  if (existingFinalParents.size > 0) {
    await markAsParent([...existingFinalParents.values()].map(({ parent }) => parent._id));
  }
  await addCategoryPublicIds(newItems.map((newItem) => [newItem.doc._id, newItem.publicIds]));

  res.status(201).json({ count: documents.length, skipped });
});

// PUT update category
// `publicIds`, when sent, replaces the category's public IDs (a list of ID strings)
router.put('/:id', async (req, res) => {
  const {
    titleFa,
    titleEn,
    slug,
    parent,
    type,
    order,
    image,
    returnReasonAlert,
    isActive,
    attributes,
    headers,
    commission,
    publicIds,
  } = req.body;

  const linkedPublicIds = publicIds !== undefined ? await resolvePublicIdList(publicIds) : undefined;
  validateTypeAndOrder(type, order);
  const cleanAttributes = attributes !== undefined ? await normalizeCategoryAttributes(attributes) : undefined;
  const cleanHeaders = headers !== undefined ? normalizeHeaders(headers) : undefined;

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
  const parentChanged = !!parent && parent !== category.parent?.toString();
  if (parentChanged) {
    const parentCategory = await Category.findById(parent);
    if (!parentCategory) {
      throw new CustomError(404, 'PARENT_NOT_FOUND', {
        fa: 'دسته‌بندی والد یافت نشد.',
        en: 'Parent category not found.',
      });
    }
    await assertCanHaveChildren(parentCategory);
  }

  // A type change must still fit the category's children, products and attributes
  if (type !== undefined && type !== typeOf(category)) {
    if (type !== 'final' && (cleanAttributes ?? category.attributes).length > 0) {
      throw new CustomError(400, 'HAS_ATTRIBUTES', {
        fa: 'این دسته‌بندی ویژگی دارد و فقط دسته‌بندی نهایی ویژگی دارد؛ ابتدا ویژگی‌ها را حذف کنید.',
        en: 'This category has attributes, which only a final category can have; remove them first.',
      });
    }
    if (['final', 'display'].includes(type) && (await Category.exists({ parent: category._id }))) {
      throw new CustomError(400, 'HAS_CHILDREN', {
        fa: 'این دسته‌بندی زیرمجموعه دارد و نمی‌تواند نهایی یا نمایشی باشد.',
        en: 'This category has children, so it cannot be final or display.',
      });
    }
    if (typeOf(category) === 'final') {
      const productsCount = await Product.countDocuments({ category: category._id });
      if (productsCount > 0) {
        throw new CustomError(400, 'HAS_PRODUCTS', {
          fa: `این دسته‌بندی ${productsCount} کالا دارد و کالا فقط در دسته‌بندی نهایی ثبت می‌شود؛ ابتدا کالاها را منتقل کنید.`,
          en: `This category has ${productsCount} products, which can only be in a final category; move them first.`,
        });
      }
    }
  }

  // Update fields
  if (titleFa !== undefined) category.titleFa = titleFa;
  if (titleEn !== undefined) category.titleEn = titleEn;
  if (slug !== undefined) category.slug = slug;
  if (parent !== undefined) category.parent = parent || null;
  if (type !== undefined) category.type = type;
  if (order !== undefined) category.order = order;
  if (image !== undefined) category.image = image;
  if (returnReasonAlert !== undefined) category.returnReasonAlert = returnReasonAlert;
  if (isActive !== undefined) category.isActive = isActive;
  if (cleanAttributes !== undefined) {
    if (cleanAttributes.length > 0) assertFinalCategory(category);
    category.attributes = cleanAttributes;
  }
  if (cleanHeaders !== undefined) category.headers = cleanHeaders;
  if (commission !== undefined) category.commission = commission;

  await category.save();
  if (parentChanged) await markAsParent([parent]);
  if (linkedPublicIds !== undefined) await setCategoryPublicIds(category._id, linkedPublicIds);

  const updatedCategory = await Category.findById(category._id)
    .populate('parent', 'titleFa titleEn slug')
    .populate(ATTRIBUTES_POPULATE);

  res.json(await withAttributeOptions(updatedCategory));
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
  await PublicId.updateMany({ categories: category._id }, { $pull: { categories: category._id } });

  res.json({
    message: {
      fa: 'دسته‌بندی با موفقیت حذف شد.',
      en: 'Category deleted successfully.',
    },
  });
});

// PUT replace the attribute list, and optionally the header order
// Body: { attributes: [{ attribute, required, filterable, isMain, order }], headers?: [String] }
router.put('/:id/attributes', async (req, res) => {
  const { attributes, headers } = req.body;

  const category = await Category.findById(req.params.id);
  if (!category) {
    throw new CustomError(404, 'NOT_FOUND', {
      fa: 'دسته‌بندی یافت نشد.',
      en: 'Category not found.',
    });
  }

  const cleanAttributes = await normalizeCategoryAttributes(attributes);
  if (cleanAttributes.length > 0) assertFinalCategory(category);

  category.attributes = cleanAttributes;
  if (headers !== undefined) category.headers = normalizeHeaders(headers);
  await category.save();

  const updatedCategory = await Category.findById(category._id)
    .populate('parent', 'titleFa titleEn slug')
    .populate(ATTRIBUTES_POPULATE);

  res.json(await withAttributeOptions(updatedCategory));
});

module.exports = router;
