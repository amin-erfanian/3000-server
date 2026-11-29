/**
 * Gives existing variants a code (شناسه تنوع), like new variants get on create:
 * per product, in creation order, continuing from the product's highest code
 * (or a random start when it has none).
 * Safe to run more than once: variants that already have a code are not touched.
 *
 * Usage:
 *   node seeds/migrate-variant-codes.js
 */

require('dotenv').config();
const mongoose = require('mongoose');
const { nextVariantCode } = require('../utilities/generate-variant-code');

const DB_PORT = process.env.DB_PORT;
const DB_PASS = process.env.DB_PASS;

async function migrate() {
  await mongoose.connect(`mongodb://admin:${DB_PASS}@localhost:${DB_PORT}/store3000?authSource=admin`);

  const variants = mongoose.connection.collection('variants');
  const productIds = await variants.distinct('product', { $or: [{ code: { $exists: false } }, { code: '' }] });

  let updated = 0;
  for (const productId of productIds) {
    const all = await variants.find({ product: productId }).sort({ createdAt: 1, _id: 1 }).project({ code: 1 }).toArray();
    const codes = all.map((v) => v.code).filter(Boolean);

    for (const variant of all) {
      if (variant.code) continue;
      const code = nextVariantCode(codes);
      codes.push(code);
      await variants.updateOne({ _id: variant._id }, { $set: { code } });
      updated++;
    }
  }

  console.log(`✓ Gave a code to ${updated} variants across ${productIds.length} products`);
}

migrate()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
