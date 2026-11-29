const CustomError = require('../classes/custom-error');
const normalizePersian = require('./normalize-persian');

const toEnglishDigits = (value) =>
  String(value)
    .replace(/[۰-۹]/g, (digit) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(digit))
    .replace(/[٠-٩]/g, (digit) => '٠١٢٣٤٥٦٧٨٩'.indexOf(digit));

const cleanText = (value) => normalizePersian(String(value ?? '')).trim();
const cleanDigits = (value) => toEnglishDigits(value ?? '').replace(/\s/g, '');

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/**
 * Each rule cleans one value and returns an error message pair when it is invalid.
 * `nationalId` depends on the seller type, which is passed as `context.type`.
 */
const RULES = {
  type: {
    clean: (value) => String(value ?? ''),
    check: (value) =>
      !['real', 'legal'].includes(value) && { fa: 'نوع فروشنده نامعتبر است.', en: 'Seller type must be real or legal.' },
  },
  nationalId: {
    clean: cleanDigits,
    check: (value, { type }) => {
      const length = type === 'legal' ? 11 : 10;
      if (!new RegExp(`^\\d{${length}}$`).test(value)) {
        return type === 'legal'
          ? { fa: 'شناسه ملی شرکت باید ۱۱ رقم باشد.', en: 'Company national ID must be 11 digits.' }
          : { fa: 'کد ملی باید ۱۰ رقم باشد.', en: 'National ID must be 10 digits.' };
      }
    },
  },
  title: {
    clean: cleanText,
    check: (value) =>
      value.length < 2 && { fa: 'نام فروشگاه باید حداقل ۲ حرف باشد.', en: 'Store name must be at least 2 characters.' },
  },
  email: {
    clean: (value) => String(value ?? '').trim().toLowerCase(),
    check: (value) => !EMAIL_PATTERN.test(value) && { fa: 'ایمیل نامعتبر است.', en: 'Email is invalid.' },
  },
  'address.province': {
    clean: cleanText,
    check: (value) => value.length < 2 && { fa: 'استان را وارد کنید.', en: 'Province is required.' },
  },
  'address.city': {
    clean: cleanText,
    check: (value) => value.length < 2 && { fa: 'شهر را وارد کنید.', en: 'City is required.' },
  },
  'address.street': {
    clean: cleanText,
    check: (value) =>
      value.length < 10 && { fa: 'آدرس باید حداقل ۱۰ حرف باشد.', en: 'Address must be at least 10 characters.' },
  },
  'address.postalCode': {
    clean: cleanDigits,
    check: (value) => !/^\d{10}$/.test(value) && { fa: 'کد پستی باید ۱۰ رقم باشد.', en: 'Postal code must be 10 digits.' },
  },
};

const getPath = (source, path) => path.split('.').reduce((value, key) => value?.[key], source);

/**
 * Cleans and checks seller fields from a request body.
 * Returns a flat object keyed by field path (e.g. `address.city`), ready for `$set`.
 * Throws a 400 with the first invalid field.
 *
 * @param {object} body     Request body, with `address` as a nested object
 * @param {string[]} fields Field paths to check; every one of them is required
 * @param {object} context  Values other rules depend on, e.g. `{ type }` for `nationalId`
 */
const validateSellerFields = (body = {}, fields, context = {}) => {
  const cleaned = {};

  for (const field of fields) {
    const rule = RULES[field];
    const value = rule.clean(getPath(body, field));
    const error = rule.check(value, { ...context, ...cleaned });

    if (error) throw new CustomError(400, 'INVALID_SELLER_DATA', error, `field: ${field}`);
    cleaned[field] = value;
  }

  return cleaned;
};

const REGISTRATION_FIELDS = [
  'type',
  'nationalId',
  'title',
  'email',
  'address.province',
  'address.city',
  'address.street',
  'address.postalCode',
];

module.exports = { validateSellerFields, REGISTRATION_FIELDS, getPath };
