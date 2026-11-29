const Variant = require('../models/variant');

// Variant code (شناسه تنوع): "stv-" + number, e.g. "stv-48213".
// The first variant of a product gets a random number; each later variant of the same
// product gets the highest number so far + 1. Codes are not unique across products.
const PREFIX = 'stv-';
const CODE_PATTERN = /^stv-(\d+)$/;

const codeNumber = (code) => {
  const match = CODE_PATTERN.exec(code || '');
  return match ? Number(match[1]) : null;
};

const randomStart = () => Math.floor(10000 + Math.random() * 80000); // 5 digits, room to count up

// Next code after the given existing codes of one product
const nextVariantCode = (existingCodes = []) => {
  const numbers = existingCodes.map(codeNumber).filter((n) => n !== null);
  return PREFIX + (numbers.length ? Math.max(...numbers) + 1 : randomStart());
};

async function generateVariantCode(productId) {
  const variants = await Variant.find({ product: productId, code: CODE_PATTERN }).select('code').lean();
  return nextVariantCode(variants.map((v) => v.code));
}

module.exports = { generateVariantCode, nextVariantCode };
