/**
 * Moves orders from the old statuses to the current flow
 * (registered → ready-to-collect → collected → shipped → delivered):
 *   paid, processing → registered (the seller marks them ready again)
 *   shipped, delivered → unchanged
 * pending-payment and cancelled have no equivalent: they are only counted and listed, never changed.
 * Safe to run more than once.
 *
 * Usage:
 *   node seeds/migrate-order-statuses.js
 */

require('dotenv').config();
const mongoose = require('mongoose');

const DB_PORT = process.env.DB_PORT;
const DB_PASS = process.env.DB_PASS;

const MAP = { paid: 'registered', processing: 'registered' };
const UNMAPPED = ['pending-payment', 'cancelled'];

async function migrate() {
  await mongoose.connect(`mongodb://admin:${DB_PASS}@localhost:${DB_PORT}/store3000?authSource=admin`);
  const orders = mongoose.connection.collection('orders');

  for (const [from, to] of Object.entries(MAP)) {
    const result = await orders.updateMany(
      { status: from },
      { $set: { status: to }, $push: { statusHistory: { status: to, at: new Date(), by: 'system' } } },
    );
    console.log(`✓ ${from} → ${to}: ${result.modifiedCount} orders`);
  }

  const left = await orders.find({ status: { $in: UNMAPPED } }).project({ code: 1, status: 1 }).toArray();
  if (left.length) {
    console.log(`! ${left.length} orders kept an old status (decide what to do with them):`);
    left.forEach((order) => console.log(`  ${order.code}  ${order.status}`));
  }
}

migrate()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
