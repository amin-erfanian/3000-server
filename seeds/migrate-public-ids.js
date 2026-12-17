/**
 * Moves the public IDs embedded in categories (Category.publicIds: [{ id, description }] or
 * plain strings) into the PublicId collection, linking each to its categories, then removes
 * the field from the categories that were fully moved.
 *
 * A PublicId needs a type. It is read from the description when it says تولید داخل or
 * وارداتی; otherwise --default-type is used. IDs without a type are left in their category and
 * listed, so the script can be run again with --default-type.
 * An ID that already exists keeps its fields; only the category link is added. VAT and
 * taxable start as 0 and مشمول: import the official file afterwards to set them.
 * Safe to run more than once.
 *
 * Usage:
 *   node seeds/migrate-public-ids.js [--default-type=domestic|imported]
 */

require('dotenv').config();
const mongoose = require('mongoose');
const PublicId = require('../models/public-id');
const { normalizePublicId, isPublicIdFormat } = require('../utilities/public-ids');

const DB_PORT = process.env.DB_PORT;
const DB_PASS = process.env.DB_PASS;

const defaultTypeArg = process.argv.find((arg) => arg.startsWith('--default-type='));
const defaultType = defaultTypeArg ? defaultTypeArg.split('=')[1] : null;

const typeFromDescription = (description) => {
  if (/وارداتی/.test(description)) return 'imported';
  if (/تولید\s*داخل|داخلی/.test(description)) return 'domestic';
  return defaultType;
};

async function migrate() {
  if (defaultType && !PublicId.TYPES.includes(defaultType)) {
    throw new Error(`--default-type must be one of ${PublicId.TYPES.join(', ')}`);
  }

  await mongoose.connect(`mongodb://admin:${DB_PASS}@localhost:${DB_PORT}/store3000?authSource=admin`);

  const categories = mongoose.connection.collection('categories');
  const withIds = await categories
    .find({ 'publicIds.0': { $exists: true } })
    .project({ titleFa: 1, publicIds: 1 })
    .toArray();

  let linked = 0;
  const left = [];

  for (const category of withIds) {
    let complete = true;

    for (const entry of category.publicIds) {
      const id = normalizePublicId(typeof entry === 'string' ? entry : entry?.id);
      const description = typeof entry === 'string' ? '' : String(entry?.description ?? '').trim();
      const type = typeFromDescription(description);
      // A registered ID only needs the link, so it needs no type
      const exists = isPublicIdFormat(id) && (await PublicId.exists({ id }));

      if (!isPublicIdFormat(id) || (!type && !exists)) {
        complete = false;
        left.push(`${category.titleFa}: ${id || '(خالی)'} ${description}`);
        continue;
      }

      await PublicId.updateOne(
        { id },
        {
          ...(!exists && { $setOnInsert: { description, type, vat: 0, taxable: true, isActive: true } }),
          $addToSet: { categories: category._id },
        },
        { upsert: !exists },
      );
      linked++;
    }

    if (complete) await categories.updateOne({ _id: category._id }, { $unset: { publicIds: '' } });
  }

  console.log(`✓ Linked ${linked} public IDs from ${withIds.length} categories`);
  if (left.length) {
    console.log(`\n${left.length} IDs were left in their category (no type, or not all digits):`);
    left.forEach((line) => console.log(`  - ${line}`));
    console.log('\nRun again with --default-type=domestic or --default-type=imported to move them.');
  }

  // Categories with no IDs left keep an empty array from the old default; drop it too
  const { modifiedCount } = await categories.updateMany({ publicIds: { $size: 0 } }, { $unset: { publicIds: '' } });
  if (modifiedCount) console.log(`✓ Removed the empty publicIds field from ${modifiedCount} categories`);
}

migrate()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
