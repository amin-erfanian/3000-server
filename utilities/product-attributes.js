// Product attribute values, checked against the category's attribute definitions, and the
// attribute filters of the buyer's product list.
const mongoose = require('mongoose');
const Attribute = require('../models/attribute');
const Category = require('../models/category');
const CustomError = require('../classes/custom-error');
const { ATTRIBUTES_POPULATE, sortAttributeLinks } = require('./category-attributes');
const { fillBankOptions } = require('./info-banks');

const toEnglishDigits = (value) =>
  String(value)
    .replace(/[۰-۹]/g, (digit) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(digit))
    .replace(/[٠-٩]/g, (digit) => '٠١٢٣٤٥٦٧٨٩'.indexOf(digit));

// "1,250.5", "۱٬۲۵۰٫۵" -> 1250.5; undefined when not a number
const parseNumber = (value) => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value !== 'string') return undefined;
  const text = toEnglishDigits(value).trim().replace(/[,٬\s]/g, '').replace('٫', '.');
  return /^-?\d+(\.\d+)?$/.test(text) ? Number(text) : undefined;
};

const isBlank = (value) =>
  value === undefined ||
  value === null ||
  (typeof value === 'string' && !value.trim()) ||
  (Array.isArray(value) && !value.length);

// Returns { value } or { error } for one attribute; { value: undefined } when left empty.
// A boolean `false` is a value, not an empty field.
const parseValue = (attribute, raw) => {
  if (isBlank(raw)) return { value: undefined };

  switch (attribute.type) {
    case 'text':
      if (typeof raw !== 'string' && typeof raw !== 'number') return { error: 'متن نامعتبر' };
      return { value: String(raw).trim() };

    case 'number': {
      const value = parseNumber(raw);
      return value === undefined ? { error: 'باید عدد باشد' } : { value };
    }

    case 'select': {
      if (typeof raw !== 'string') return { error: 'باید یکی از گزینه‌ها باشد' };
      const value = raw.trim();
      return attribute.options.includes(value) ? { value } : { error: 'باید یکی از گزینه‌ها باشد' };
    }

    case 'multiselect': {
      const list = Array.isArray(raw) ? raw : [raw];
      if (!list.every((item) => typeof item === 'string')) return { error: 'گزینه نامعتبر' };
      const value = [...new Set(list.map((item) => item.trim()).filter(Boolean))];
      const unknown = value.filter((item) => !attribute.options.includes(item));
      if (unknown.length) return { error: `گزینه نامعتبر: ${unknown.join('، ')}` };
      return { value: value.length ? value : undefined };
    }

    case 'boolean':
      if (raw === true || raw === 'true') return { value: true };
      if (raw === false || raw === 'false') return { value: false };
      return { error: 'باید بله یا خیر باشد' };

    case 'date': {
      if (typeof raw !== 'string' && !(raw instanceof Date)) return { error: 'تاریخ نامعتبر' };
      const value = new Date(raw);
      return Number.isNaN(value.getTime()) ? { error: 'تاریخ نامعتبر' } : { value };
    }

    default:
      return { error: 'نوع ویژگی ناشناخته' };
  }
};

/**
 * The category's active attribute links, populated and in display order, with the options of
 * bank-linked attributes filled from their banks. Links to deleted or inactive attributes are left out.
 */
const getActiveAttributeLinks = async (categoryId) => {
  const category = await Category.findById(categoryId).select('attributes headers').populate(ATTRIBUTES_POPULATE).lean();
  if (!category) return null;
  const links = category.attributes.filter((link) => link.attribute && link.attribute.isActive);
  await fillBankOptions(links.map((link) => link.attribute));
  return sortAttributeLinks(links, category.headers);
};

/**
 * Checks the attribute values a seller sent for a product of `categoryId` and returns the list to
 * store: [{ key, label, value }] in the category's display order, with empty values left out.
 * `key` and `label` come from the Attribute, so a sent `label` is ignored.
 * Values for keys the category doesn't have (or whose attribute is inactive) are dropped.
 * 400 listing every invalid value and every required attribute left empty.
 */
const buildProductAttributes = async (categoryId, input = []) => {
  if (!categoryId || !mongoose.Types.ObjectId.isValid(String(categoryId))) return [];

  const links = await getActiveAttributeLinks(categoryId);
  if (!links) {
    throw new CustomError(400, 'VALIDATION_ERROR', {
      fa: 'دسته‌بندی یافت نشد',
      en: 'Category not found',
    });
  }

  if (input !== undefined && input !== null && !Array.isArray(input)) {
    throw new CustomError(400, 'VALIDATION_ERROR', {
      fa: 'ویژگی‌ها باید یک آرایه باشند.',
      en: 'attributes must be an array.',
    });
  }

  // First value sent for a key wins
  const rawByKey = new Map();
  for (const item of input || []) {
    if (item && typeof item.key === 'string' && !rawByKey.has(item.key)) rawByKey.set(item.key, item.value);
  }

  const result = [];
  const invalid = [];
  const missing = [];

  for (const link of links) {
    const { attribute } = link;
    const { value, error } = parseValue(attribute, rawByKey.get(attribute.key));
    if (error) {
      invalid.push({ attribute, error });
    } else if (value === undefined) {
      if (link.required) missing.push(attribute);
    } else {
      result.push({ key: attribute.key, label: attribute.label, value });
    }
  }

  if (invalid.length || missing.length) {
    const fa = [
      ...invalid.map(({ attribute, error }) => `«${attribute.label}»: ${error}`),
      ...(missing.length ? [`مقدار ویژگی‌های الزامی وارد نشده است: ${missing.map((a) => a.label).join('، ')}`] : []),
    ];
    const en = [
      ...invalid.map(({ attribute }) => `Invalid value for ${attribute.key} (${attribute.type})`),
      ...(missing.length ? [`Missing required attributes: ${missing.map((a) => a.key).join(', ')}`] : []),
    ];
    throw new CustomError(400, missing.length && !invalid.length ? 'MISSING_REQUIRED_ATTRIBUTES' : 'INVALID_ATTRIBUTES', {
      fa: fa.join('\n'),
      en: en.join('\n'),
    });
  }

  return result;
};

const asList = (value) => (Array.isArray(value) ? value : [value]).filter((item) => typeof item === 'string' && item.trim());

/**
 * Mongo conditions for the buyer's attribute filters, or [] when there are none.
 * `query` is req.query.attrs, keyed by attribute key:
 *   select / multiselect: attrs[key]=a or attrs[key][]=a&attrs[key][]=b (any of them)
 *   boolean:              attrs[key]=true | false
 *   number:               attrs[key][min]=1&attrs[key][max]=5 (either bound may be left out)
 * Only keys that are filterable in one of `categoryIds` are used; others are ignored.
 */
const buildAttributeFilters = async (categoryIds, query) => {
  if (!query || typeof query !== 'object' || !categoryIds?.length) return [];

  const categories = await Category.find({ _id: { $in: categoryIds } })
    .select('attributes')
    .lean();
  const filterableIds = categories.flatMap((category) =>
    category.attributes.filter((link) => link.filterable).map((link) => link.attribute),
  );
  if (!filterableIds.length) return [];

  const attributes = await Attribute.find({
    _id: { $in: filterableIds },
    key: { $in: Object.keys(query) },
    isActive: true,
  })
    .select('key type options')
    .lean();

  const conditions = [];
  for (const attribute of attributes) {
    const raw = query[attribute.key];
    let value;

    if (attribute.type === 'number') {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      const min = parseNumber(raw.min);
      const max = parseNumber(raw.max);
      if (min === undefined && max === undefined) continue;
      value = { ...(min !== undefined && { $gte: min }), ...(max !== undefined && { $lte: max }) };
    } else if (attribute.type === 'boolean') {
      if (raw !== 'true' && raw !== 'false') continue;
      value = raw === 'true';
    } else if (Attribute.OPTION_TYPES.includes(attribute.type)) {
      const options = asList(raw).map((item) => item.trim());
      if (!options.length) continue;
      value = { $in: options };
    } else {
      continue;
    }

    conditions.push({ attributes: { $elemMatch: { key: attribute.key, value } } });
  }

  return conditions;
};

module.exports = {
  buildProductAttributes,
  buildAttributeFilters,
  getActiveAttributeLinks,
  parseNumber,
};
