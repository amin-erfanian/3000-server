/**
 * Sets the options of every attribute linked to a بانک اطلاعات (Attribute.bank) to the titles of
 * the bank's active items. The admin panel does this on every bank change; run this after banks,
 * items or attribute links were written to the database directly.
 * Safe to run more than once.
 *
 * Usage:
 *   node seeds/sync-info-bank-options.js
 */

require('dotenv').config();
const mongoose = require('mongoose');
const Attribute = require('../models/attribute');
const { syncBankOptions } = require('../utilities/info-banks');

const DB_PORT = process.env.DB_PORT;
const DB_PASS = process.env.DB_PASS;

async function sync() {
  await mongoose.connect(`mongodb://admin:${DB_PASS}@localhost:${DB_PORT}/store3000?authSource=admin`);

  const bankIds = await Attribute.distinct('bank', { bank: { $ne: null } });
  await syncBankOptions(...bankIds);

  const attributes = await Attribute.find({ bank: { $ne: null } })
    .select('key options')
    .lean();
  console.log(`✓ Synced the options of ${attributes.length} attributes from ${bankIds.length} banks`);
  const empty = attributes.filter((attribute) => !attribute.options.length);
  if (empty.length) {
    console.log(`\nThese attributes' banks have no active items, so they have no options:`);
    empty.forEach((attribute) => console.log(`  - ${attribute.key}`));
  }
}

sync()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
