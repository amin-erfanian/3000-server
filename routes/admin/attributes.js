const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const Attribute = require('../../models/attribute');
const Category = require('../../models/category');
const InfoBank = require('../../models/info-bank');
const CustomError = require('../../classes/custom-error');
const {
  ATTRIBUTES_POPULATE,
  withAttributeOptions,
  normalizeCategoryAttributes,
  assertFinalCategory,
} = require('../../utilities/category-attributes');
const { fillBankOptions } = require('../../utilities/info-banks');

const authMiddleware = require('../../middlewares/authorization');
const roleMiddleware = require('../../middlewares/role');

router.use(authMiddleware);
router.use(roleMiddleware(['admin']));

const validationError = (fa, en) => new CustomError(400, 'VALIDATION_ERROR', { fa, en });

const typeError = (type) =>
  validationError(
    `نوع ویژگی «${type}» نامعتبر است؛ یکی از ${Attribute.TYPES.join('، ')} مجاز است.`,
    `Attribute type "${type}" is invalid; allowed: ${Attribute.TYPES.join(', ')}.`,
  );

// Options are kept only for select and multiselect, which need at least one.
// Returns the cleaned list, or null when an option type has none.
const cleanOptions = (type, options) => {
  if (!Attribute.OPTION_TYPES.includes(type)) return [];
  const list = Array.isArray(options) ? options : [];
  const cleaned = [...new Set(list.map((option) => String(option ?? '').trim()).filter(Boolean))];
  return cleaned.length ? cleaned : null;
};

const optionsError = (label) =>
  validationError(
    `ویژگی «${label}» از نوع انتخابی است و حداقل یک گزینه لازم دارد.`,
    `Attribute "${label}" is a select type and needs at least one option.`,
  );

// The bank a select / multiselect takes its options from, by id or key; null when `value` is empty.
// 400 when the bank doesn't exist or the type has no options.
const findOptionBank = async (type, value) => {
  const ref = value?._id ?? value;
  if (ref === undefined || ref === null || ref === '') return null;
  if (!Attribute.OPTION_TYPES.includes(type)) {
    throw validationError(
      'فقط ویژگی‌های انتخابی و چندانتخابی می‌توانند گزینه‌ها را از بانک اطلاعات بگیرند.',
      'Only select and multiselect attributes can take options from an info bank.',
    );
  }
  const text = String(ref).trim();
  const bank = mongoose.Types.ObjectId.isValid(text)
    ? await InfoBank.findById(text).select('key title').lean()
    : await InfoBank.findOne({ key: text }).select('key title').lean();
  if (!bank) {
    throw validationError(`بانک اطلاعات «${text}» یافت نشد.`, `Info bank "${text}" not found.`);
  }
  return bank;
};

const BANK_POPULATE = { path: 'bank', select: 'key title' };

// An attribute document as a response: its bank populated and, when it has one, the bank's options
const attributeResponse = async (attribute) => {
  const [result] = await fillBankOptions([(await attribute.populate(BANK_POPULATE)).toObject()]);
  return result;
};

// The fields of an attribute definition from a request body, with defaults
const attributeFields = (body) => ({
  key: String(body.key ?? '').trim(),
  code: String(body.code ?? '').trim(),
  header: String(body.header ?? '').trim(),
  label: String(body.label ?? '').trim(),
  type: String(body.type ?? '').trim(),
  unit: String(body.unit ?? '').trim(),
  placeholder: String(body.placeholder ?? '').trim(),
  showToBuyer: body.showToBuyer !== undefined ? body.showToBuyer !== false : true,
  isActive: body.isActive !== undefined ? body.isActive !== false : true,
});

const populatedCategory = async (categoryId) =>
  withAttributeOptions(
    await Category.findById(categoryId).populate(ATTRIBUTES_POPULATE).populate('parent', 'titleFa titleEn slug'),
  );

// Adds the header of each new attribute to the category's header order, after the ones it has
const addHeaders = (category, headers) => {
  for (const header of headers) {
    if (header && !category.headers.includes(header)) category.headers.push(header);
  }
};

// GET all attributes
router.get('/', async (req, res) => {
  const attributes = await Attribute.find().sort({ createdAt: -1 }).populate(BANK_POPULATE).lean();

  res.json(await fillBankOptions(attributes));
});

// GET unique headers
router.get('/headers', async (req, res) => {
  const headers = await Attribute.distinct('header', {
    isActive: true,
    header: { $ne: '' },
  });

  res.json(headers);
});

// GET the categories that use an attribute, with the attribute's settings in each
router.get('/:id/categories', async (req, res) => {
  if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
    throw new CustomError(404, 'ATTRIBUTE_NOT_FOUND', {
      fa: 'ویژگی یافت نشد.',
      en: 'Attribute not found.',
    });
  }

  const categories = await Category.find({ 'attributes.attribute': req.params.id })
    .select('titleFa titleEn slug attributes')
    .lean();

  res.json(
    categories.map(({ attributes, ...category }) => ({
      ...category,
      settings: attributes.find((link) => String(link.attribute) === req.params.id),
    })),
  );
});

// POST create new attribute
router.post('/', async (req, res) => {
  const fields = attributeFields(req.body);

  if (!fields.key || !fields.label || !fields.type) {
    throw validationError('کلید، برچسب و نوع ویژگی الزامی است.', 'Attribute key, label and type are required.');
  }
  if (!Attribute.TYPES.includes(fields.type)) throw typeError(fields.type);

  // A bank-linked attribute keeps no options of its own: they are read from the bank's items
  const bank = await findOptionBank(fields.type, req.body.bank);
  const options = bank ? [] : cleanOptions(fields.type, req.body.options);
  if (!options) throw optionsError(fields.label);

  if (await Attribute.exists({ key: fields.key })) {
    throw new CustomError(409, 'DUPLICATE_KEY', {
      fa: 'کلید ویژگی تکراری است.',
      en: 'Attribute key already exists.',
    });
  }

  const attribute = await Attribute.create({ ...fields, options, bank: bank?._id ?? null });

  res.status(201).json(await attributeResponse(attribute));
});

// POST batch create attributes (the attributes Excel)
// Body: { attributes: [{ key, code, label, header, type, options, bank, unit, placeholder, showToBuyer, isActive,
//                        categories: [{ category, required, filterable, isMain, order }] }] }
// - `bank` is the key (or id) of the بانک اطلاعات a select / multiselect takes its options from;
//   `options` is then ignored.
// - A key repeated in the batch is one attribute: the first row defines it, later rows only add categories.
// - An attribute whose key already exists is not re-created or changed; it is only linked to its categories.
// - Linking an attribute a category already has replaces its settings there.
// Everything is checked before anything is written.
router.post('/batch', async (req, res) => {
  const { attributes } = req.body;

  if (!Array.isArray(attributes) || attributes.length === 0) {
    throw validationError('attributes باید یک آرایه غیرخالی باشد.', 'attributes must be a non-empty array.');
  }

  // Dedupe by key: the first occurrence defines the attribute, all occurrences add categories
  const byKey = new Map();
  attributes.forEach((item, index) => {
    const fields = attributeFields(item ?? {});
    const links = Array.isArray(item?.categories) ? item.categories : [];
    if (!byKey.has(fields.key)) {
      byKey.set(fields.key, { index, fields, options: item?.options, bank: item?.bank, links: [...links] });
    } else {
      byKey.get(fields.key).links.push(...links);
    }
  });
  const items = [...byKey.values()];

  const existing = await Attribute.find({ key: { $in: [...byKey.keys()] } })
    .select('key type header')
    .lean();
  const existingByKey = new Map(existing.map((attribute) => [attribute.key, attribute]));

  // Check the definitions of new attributes
  const errors = [];
  const newDocuments = [];
  for (const item of items) {
    const { fields } = item;
    const row = item.index + 1;
    if (existingByKey.has(fields.key)) continue;

    if (!fields.key || !fields.label || !fields.type) {
      errors.push(`ردیف ${row}: کلید، برچسب و نوع الزامی است.`);
      continue;
    }
    if (!Attribute.TYPES.includes(fields.type)) {
      errors.push(`ردیف ${row}: نوع «${fields.type}» نامعتبر است.`);
      continue;
    }
    let bank;
    try {
      bank = await findOptionBank(fields.type, item.bank);
    } catch (error) {
      errors.push(`ردیف ${row}: ${error.message.fa}`);
      continue;
    }
    const options = bank ? [] : cleanOptions(fields.type, item.options);
    if (!options) {
      errors.push(`ردیف ${row}: ویژگی «${fields.label}» حداقل یک گزینه یا بانک اطلاعات لازم دارد.`);
      continue;
    }
    newDocuments.push({ _id: new mongoose.Types.ObjectId(), ...fields, options, bank: bank?._id ?? null });
  }

  // Every attribute — new or existing — by key, for its id, type and header
  const attributeByKey = new Map(existingByKey);
  for (const doc of newDocuments) attributeByKey.set(doc.key, doc);

  // Check the category links: categories exist and are final, filterable only on filterable types
  const linksByCategory = new Map();
  for (const item of items) {
    const attribute = attributeByKey.get(item.fields.key);
    if (!attribute) continue;
    for (const link of item.links) {
      const categoryId = String(link?.category ?? '');
      if (!mongoose.Types.ObjectId.isValid(categoryId)) {
        errors.push(`ویژگی «${item.fields.key}»: شناسه دسته‌بندی «${categoryId}» نامعتبر است.`);
        continue;
      }
      if (link.filterable === true && !Attribute.FILTERABLE_TYPES.includes(attribute.type)) {
        errors.push(`ویژگی «${item.fields.key}» از نوع ${attribute.type} است و نمی‌تواند قابل فیلتر باشد.`);
        continue;
      }
      const order = link.order === undefined || link.order === null || link.order === '' ? 0 : Number(link.order);
      if (!Number.isFinite(order)) {
        errors.push(`ویژگی «${item.fields.key}»: ترتیب باید عدد باشد.`);
        continue;
      }
      if (!linksByCategory.has(categoryId)) linksByCategory.set(categoryId, []);
      linksByCategory.get(categoryId).push({
        attribute: attribute._id,
        header: attribute.header,
        required: link.required === true,
        filterable: link.filterable === true,
        isMain: link.isMain === true,
        order,
      });
    }
  }

  const categories = await Category.find({ _id: { $in: [...linksByCategory.keys()] } });
  const categoryById = new Map(categories.map((category) => [String(category._id), category]));
  for (const categoryId of linksByCategory.keys()) {
    const category = categoryById.get(categoryId);
    if (!category) {
      errors.push(`دسته‌بندی با شناسه «${categoryId}» یافت نشد.`);
    } else if ((category.type ?? 'final') !== 'final') {
      errors.push(`دسته‌بندی «${category.titleFa}» نهایی نیست؛ فقط دسته‌بندی‌های نهایی ویژگی دارند.`);
    }
  }

  if (errors.length > 0) {
    const shown = errors.slice(0, 15);
    const more = errors.length - shown.length;
    throw validationError(
      shown.join('\n') + (more > 0 ? `\nو ${more} خطای دیگر` : ''),
      `${errors.length} invalid rows; see the Persian message.`,
    );
  }

  const createdAttributes = newDocuments.length > 0 ? await Attribute.insertMany(newDocuments, { ordered: true }) : [];

  for (const [categoryId, links] of linksByCategory) {
    const category = categoryById.get(categoryId);
    for (const { header, ...link } of links) {
      const current = category.attributes.find((item) => String(item.attribute) === String(link.attribute));
      if (current) current.set(link);
      else category.attributes.push(link);
    }
    addHeaders(
      category,
      links.map((link) => link.header),
    );
    await category.save();
  }

  res.status(201).json({
    count: createdAttributes.length,
    attributes: createdAttributes,
    existingKeys: [...existingByKey.keys()],
    categoriesUpdated: linksByCategory.size,
  });
});

// PUT update an attribute
router.put('/:id', async (req, res) => {
  const attribute = await Attribute.findById(req.params.id);
  if (!attribute) {
    throw new CustomError(404, 'ATTRIBUTE_NOT_FOUND', {
      fa: 'ویژگی یافت نشد.',
      en: 'Attribute not found.',
    });
  }

  const { key, code, header, label, type, options, bank, unit, placeholder, showToBuyer, isActive } = req.body;

  if (key !== undefined && key !== attribute.key) {
    const existingAttribute = await Attribute.findOne({ key, _id: { $ne: attribute._id } });
    if (existingAttribute) {
      throw new CustomError(409, 'DUPLICATE_KEY', {
        fa: 'کلید ویژگی تکراری است.',
        en: 'Attribute key already exists.',
      });
    }
    attribute.key = String(key).trim();
  }

  if (type !== undefined && !Attribute.TYPES.includes(type)) throw typeError(type);
  const typeChanged = type !== undefined && type !== attribute.type;

  if (code !== undefined) attribute.code = String(code ?? '').trim();
  if (header !== undefined) attribute.header = String(header ?? '').trim();
  if (label !== undefined) attribute.label = label;
  if (type !== undefined) attribute.type = type;
  if (unit !== undefined) attribute.unit = String(unit ?? '').trim();
  if (placeholder !== undefined) attribute.placeholder = placeholder;
  if (showToBuyer !== undefined) attribute.showToBuyer = showToBuyer !== false;
  if (isActive !== undefined) attribute.isActive = isActive !== false;

  // A type without options can't keep a bank
  if (bank !== undefined || typeChanged) {
    const linked = await findOptionBank(
      attribute.type,
      bank !== undefined ? bank : Attribute.OPTION_TYPES.includes(attribute.type) ? attribute.bank : null,
    );
    attribute.bank = linked?._id ?? null;
  }

  if (attribute.bank) {
    attribute.options = [];
  } else if (options !== undefined || typeChanged || bank !== undefined) {
    const cleaned = cleanOptions(attribute.type, options !== undefined ? options : attribute.options);
    if (!cleaned) throw optionsError(attribute.label);
    attribute.options = cleaned;
  }

  await attribute.save();

  // A type that can't be filtered can't stay filterable in the categories that use it
  if (typeChanged && !Attribute.FILTERABLE_TYPES.includes(attribute.type)) {
    await Category.updateMany(
      { 'attributes.attribute': attribute._id },
      { $set: { 'attributes.$[link].filterable': false } },
      { arrayFilters: [{ 'link.attribute': attribute._id }] },
    );
  }

  res.json(await attributeResponse(attribute));
});

// POST add attributes to a category, after the ones it has
// Body: { attributes: [{ attribute, required, filterable, isMain, order }] }
router.post('/category/:categoryId', async (req, res) => {
  const category = await Category.findById(req.params.categoryId);
  if (!category) {
    throw new CustomError(404, 'CATEGORY_NOT_FOUND', {
      fa: 'دسته‌بندی یافت نشد.',
      en: 'Category not found.',
    });
  }
  assertFinalCategory(category);

  if (!Array.isArray(req.body.attributes) || req.body.attributes.length === 0) {
    throw validationError('attributes باید یک آرایه غیرخالی باشد.', 'attributes must be a non-empty array.');
  }
  const links = await normalizeCategoryAttributes(req.body.attributes);

  category.attributes.push(...links);
  const added = await Attribute.find({ _id: { $in: links.map((link) => link.attribute) } })
    .select('header')
    .lean();
  addHeaders(
    category,
    added.map((attribute) => attribute.header),
  );
  await category.save();

  res.json(await populatedCategory(category._id));
});

// DELETE remove an attribute from a category
router.delete('/category/:categoryId/:attributeId', async (req, res) => {
  const { categoryId, attributeId } = req.params;

  const category = await Category.findById(categoryId);
  if (!category) {
    throw new CustomError(404, 'CATEGORY_NOT_FOUND', {
      fa: 'دسته‌بندی یافت نشد.',
      en: 'Category not found.',
    });
  }

  const remaining = category.attributes.filter((link) => String(link.attribute) !== attributeId);
  if (remaining.length === category.attributes.length) {
    throw new CustomError(404, 'ATTRIBUTE_NOT_FOUND', {
      fa: 'ویژگی در این دسته‌بندی یافت نشد.',
      en: 'Attribute not found on this category.',
    });
  }

  category.attributes = remaining;
  await category.save();

  res.json(await populatedCategory(category._id));
});

module.exports = router;
