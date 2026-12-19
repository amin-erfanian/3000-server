// A category's attribute list: Category.attributes links an Attribute to the category with
// per-category settings (required, filterable, isMain, order); Category.headers orders the groups.
const mongoose = require('mongoose');
const Attribute = require('../models/attribute');
const CustomError = require('../classes/custom-error');
const { fillBankOptions } = require('./info-banks');

// Populate option for the attribute definitions behind a category's links, with the
// بانک اطلاعات an attribute takes its options from
const ATTRIBUTES_POPULATE = {
  path: 'attributes.attribute',
  populate: { path: 'bank', select: 'key title' },
};

const plain = (doc) => (doc && typeof doc.toObject === 'function' ? doc.toObject() : doc);

/**
 * Display order of populated links: by the header's position in `headers` (headers not listed
 * come after, grouped by name), then by `order` inside the group, then by label.
 */
const sortAttributeLinks = (links, headers = []) => {
  const rank = new Map(headers.map((header, index) => [header, index]));
  const headerOf = (link) => link.attribute?.header ?? '';
  const rankOf = (link) => rank.get(headerOf(link)) ?? headers.length;

  return [...links].sort(
    (a, b) =>
      rankOf(a) - rankOf(b) ||
      headerOf(a).localeCompare(headerOf(b), 'fa') ||
      (a.order ?? 0) - (b.order ?? 0) ||
      (a.attribute?.label ?? '').localeCompare(b.attribute?.label ?? '', 'fa'),
  );
};

/**
 * A category (document or lean object, attributes populated) as a plain object for a response,
 * with its attributes in display order. Links whose attribute was deleted are left out.
 */
const withSortedAttributes = (category) => {
  if (!category) return category;
  const result = plain(category);
  const links = (result.attributes ?? []).filter((link) => link?.attribute && typeof link.attribute === 'object');
  result.attributes = sortAttributeLinks(links, result.headers ?? []);
  return result;
};

/** withSortedAttributes, with the options of bank-linked attributes filled from their banks */
const withAttributeOptions = async (category) => {
  const result = withSortedAttributes(category);
  if (result) await fillBankOptions(result.attributes.map((link) => link.attribute));
  return result;
};

const validationError = (fa, en) => new CustomError(400, 'VALIDATION_ERROR', { fa, en });

/**
 * Checks a category attribute list sent by the admin and returns it cleaned:
 * [{ attribute, required, filterable, isMain, order }]. `attribute` may be an id or a populated
 * object with `_id`. 400 when an attribute doesn't exist or is marked filterable but its type
 * can't be filtered. Duplicates are not checked: the admin panel keeps each attribute once.
 */
const normalizeCategoryAttributes = async (links) => {
  if (!Array.isArray(links)) {
    throw validationError('attributes باید یک آرایه باشد.', 'attributes must be an array.');
  }

  const cleaned = links.map((link, index) => {
    const id = String(link?.attribute?._id ?? link?.attribute ?? '');
    if (!mongoose.Types.ObjectId.isValid(id)) {
      throw validationError(`ویژگی ردیف ${index + 1} نامعتبر است.`, `Attribute at index ${index} is invalid.`);
    }
    const order = link.order === undefined || link.order === null || link.order === '' ? 0 : Number(link.order);
    if (!Number.isFinite(order)) {
      throw validationError(`ترتیب ردیف ${index + 1} باید عدد باشد.`, `Order at index ${index} must be a number.`);
    }
    return {
      attribute: id,
      required: link.required === true,
      filterable: link.filterable === true,
      isMain: link.isMain === true,
      order,
    };
  });

  const ids = [...new Set(cleaned.map((link) => link.attribute))];
  const attributes = await Attribute.find({ _id: { $in: ids } })
    .select('type label')
    .lean();
  if (attributes.length !== ids.length) {
    throw new CustomError(404, 'ATTRIBUTE_NOT_FOUND', {
      fa: 'یک یا چند ویژگی یافت نشد.',
      en: 'One or more attributes not found.',
    });
  }

  const byId = new Map(attributes.map((attribute) => [String(attribute._id), attribute]));
  const notFilterable = cleaned
    .filter((link) => link.filterable && !Attribute.FILTERABLE_TYPES.includes(byId.get(link.attribute).type))
    .map((link) => byId.get(link.attribute).label);
  if (notFilterable.length) {
    throw validationError(
      `این ویژگی‌ها از نوع قابل فیلتر نیستند: ${notFilterable.join('، ')}. فقط ویژگی‌های عددی، انتخابی، چندانتخابی و بله/خیر قابل فیلترند.`,
      `These attributes can't be filterable: ${notFilterable.join(', ')}. Only number, select, multiselect and boolean attributes can.`,
    );
  }

  return cleaned;
};

/** Trimmed, non-empty, without repeats, in the order given */
const normalizeHeaders = (headers) => {
  if (!Array.isArray(headers)) {
    throw validationError('headers باید یک آرایه باشد.', 'headers must be an array.');
  }
  return [...new Set(headers.map((header) => String(header ?? '').trim()).filter(Boolean))];
};

/** 400 unless the category is final; called before giving a category attributes */
const assertFinalCategory = (category) => {
  if ((category.type ?? 'final') !== 'final') {
    throw new CustomError(400, 'NOT_FINAL_CATEGORY', {
      fa: `دسته‌بندی «${category.titleFa}» نهایی نیست؛ فقط دسته‌بندی‌های نهایی ویژگی دارند.`,
      en: `Category "${category.slug}" is not final; only final categories have attributes.`,
    });
  }
};

module.exports = {
  ATTRIBUTES_POPULATE,
  sortAttributeLinks,
  withSortedAttributes,
  withAttributeOptions,
  normalizeCategoryAttributes,
  normalizeHeaders,
  assertFinalCategory,
};
