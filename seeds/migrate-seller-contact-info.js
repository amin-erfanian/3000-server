/**
 * Moves seller `contactInfo` to top-level fields:
 *   contactInfo.email                         -> email
 *   contactInfo.address (string)              -> address.street
 *   contactInfo.city / province / postalCode  -> address.city / province / postalCode
 * and removes `contactInfo`.
 * Safe to run more than once: already migrated sellers are not matched.
 *
 * Usage:
 *   node seeds/migrate-seller-contact-info.js
 */

require('dotenv').config();
const mongoose = require('mongoose');

const DB_PORT = process.env.DB_PORT;
const DB_PASS = process.env.DB_PASS;

async function migrate() {
  await mongoose.connect(`mongodb://admin:${DB_PASS}@localhost:${DB_PORT}/store3000?authSource=admin`);

  // Uses the raw collection, because the Seller model no longer has `contactInfo`
  const sellers = mongoose.connection.collection('sellers');
  const cursor = sellers.find({ contactInfo: { $exists: true } });

  let migrated = 0;
  for await (const seller of cursor) {
    const contact = seller.contactInfo ?? {};

    await sellers.updateOne(
      { _id: seller._id },
      {
        $set: {
          email: seller.email || contact.email || '',
          address: {
            province: contact.province || '',
            city: contact.city || '',
            street: typeof contact.address === 'string' ? contact.address : '',
            postalCode: contact.postalCode || '',
          },
        },
        $unset: { contactInfo: '' },
      },
    );
    migrated++;
  }

  console.log(`✓ Migrated contact info on ${migrated} sellers`);
}

migrate()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
