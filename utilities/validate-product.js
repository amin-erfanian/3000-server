const mongoose = require('mongoose');
const CustomError = require('../classes/custom-error');
const Product = require('../models/product');
const Category = require('../models/category');
const normalizePersian = require('./normalize-persian');

// Fields a seller must send when creating or editing a product (full form, both times)
const REQUIRED_FIELDS = [
  { path: 'titleFa', label: 'عنوان فارسی' },
  { path: 'category', label: 'دسته‌بندی' },
  { path: 'brand', label: 'برند' },
  { path: 'model', label: 'مدل کالا' },
  { path: 'origin', label: 'مبدا کالا' },
  { path: 'pid', label: 'شناسه کالا' },
  { path: 'dimensions.length', label: 'طول' },
  { path: 'dimensions.width', label: 'عرض' },
  { path: 'dimensions.height', label: 'ارتفاع' },
  { path: 'packagedDimensions.length', label: 'طول به همراه بسته‌بندی' },
  { path: 'packagedDimensions.width', label: 'عرض به همراه بسته‌بندی' },
  { path: 'packagedDimensions.height', label: 'ارتفاع به همراه بسته‌بندی' },
  { path: 'weight', label: 'وزن' },
  { path: 'packagedWeight', label: 'وزن به همراه بسته‌بندی' },
  { path: 'images.main', label: 'تصویر اصلی' },
];

const NUMBER_FIELDS = [
  'dimensions.length',
  'dimensions.width',
  'dimensions.height',
  'packagedDimensions.length',
  'packagedDimensions.width',
  'packagedDimensions.height',
  'weight',
  'packagedWeight',
];

const getPath = (source, path) => path.split('.').reduce((value, key) => value?.[key], source);

// Category and brand may be sent as an id or as the whole object
const toId = (value) => (value && typeof value === 'object' ? value._id : value);

const isMissing = (value) =>
  value === undefined || value === null || (typeof value === 'string' && value.trim() === '');

const invalid = (fa, en) => new CustomError(400, 'INVALID_PRODUCT_DATA', { fa, en });

/**
 * Checks a product create/edit body.
 * Throws 400 MISSING_REQUIRED_FIELDS listing every missing field, or 400 INVALID_PRODUCT_DATA.
 * Returns the cleaned values the routes store: { categoryId, brandId, model }.
 */
const validateProductBody = (body = {}) => {
  const missing = REQUIRED_FIELDS.filter(({ path }) => {
    const value = getPath(body, path);
    return isMissing(['category', 'brand'].includes(path) ? toId(value) : value);
  });

  if (missing.length) {
    throw new CustomError(
      400,
      'MISSING_REQUIRED_FIELDS',
      {
        fa: `این فیلدهای الزامی ارسال نشده‌اند: ${missing.map((field) => field.label).join('، ')}`,
        en: `Missing required fields: ${missing.map((field) => field.path).join(', ')}`,
      },
      `missing: ${missing.map((field) => field.path).join(', ')}`,
    );
  }

  const categoryId = toId(body.category);
  const brandId = toId(body.brand);
  if (!mongoose.Types.ObjectId.isValid(categoryId)) throw invalid('دسته‌بندی نامعتبر است.', 'Category is invalid.');
  if (!mongoose.Types.ObjectId.isValid(brandId)) throw invalid('برند نامعتبر است.', 'Brand is invalid.');

  const model = normalizePersian(String(body.model)).trim();
  if (model.length > Product.MAX_MODEL_LENGTH)
    throw invalid(
      `مدل کالا باید حداکثر ${Product.MAX_MODEL_LENGTH} حرف باشد.`,
      `Model must be at most ${Product.MAX_MODEL_LENGTH} characters.`,
    );

  if (!Product.ORIGINS.includes(body.origin))
    throw invalid('مبدا کالا باید داخلی یا وارداتی باشد.', 'Origin must be domestic or imported.');

  const badNumber = REQUIRED_FIELDS.find(
    ({ path }) => NUMBER_FIELDS.includes(path) && !(Number(getPath(body, path)) > 0),
  );
  if (badNumber)
    throw invalid(`${badNumber.label} باید عددی بزرگ‌تر از صفر باشد.`, `${badNumber.path} must be a positive number.`);

  return { categoryId, brandId, model };
};

/**
 * Products are listed only in final categories.
 * On edit, pass the product's current category: keeping it is always allowed,
 * so a product whose category later became a parent can still be edited.
 */
const assertListableCategory = async (categoryId, currentCategoryId = null) => {
  if (currentCategoryId && String(currentCategoryId) === String(categoryId)) return;

  const category = await Category.findById(categoryId).select('type').lean();
  if (!category) throw invalid('دسته‌بندی یافت نشد.', 'Category not found.');
  // Categories saved before `type` existed have none; they count as final
  if ((category.type ?? 'final') !== 'final') {
    throw invalid('کالا فقط در دسته‌بندی نهایی ثبت می‌شود.', 'Products can only be listed in a final category.');
  }
};

module.exports = { validateProductBody, assertListableCategory, REQUIRED_FIELDS };
