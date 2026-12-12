/**
 * Converts product images stored as plain paths (images.main / images.gallery strings, from before
 * the WebP pipeline) into image objects with sm/md/lg WebP variants, using the same module as uploads
 * (services/image/processProductImage.js).
 *
 * - The old files are kept: delete them yourself once the new images are verified.
 * - Safe to run more than once: images that are already objects are skipped, and images that
 *   failed stay as strings (the frontends still show them) and are retried on the next run.
 * - A product edited while the script runs is left as it is and its new files are removed.
 *
 * Usage:
 *   node seeds/migrate-product-images-webp.js [--dry-run] [--allow-small] [--limit=N]
 *     --dry-run      only report what would be converted
 *     --allow-small  also convert images whose shorter side is under 600px (rejected by default)
 *     --limit=N      process at most N products
 */

require('dotenv').config();
const fs = require('fs/promises');
const path = require('path');
const mongoose = require('mongoose');
const Product = require('../models/product');
const config = require('../services/image/config');
const files = require('../services/image/productImageFiles');
const { processProductImage } = require('../services/image/processProductImage');

const DB_PORT = process.env.DB_PORT;
const DB_PASS = process.env.DB_PASS;

const args = process.argv.slice(2);
const DRY_RUN = args.includes('--dry-run');
const ALLOW_SMALL = args.includes('--allow-small');
const LIMIT = Number(args.find((arg) => arg.startsWith('--limit='))?.split('=')[1]) || 0;

const LEGACY_FILTER = {
  $or: [{ 'images.main': { $type: 'string', $ne: '' } }, { 'images.gallery': { $type: 'string' } }],
};

// '/uploads/product/123.jpg' → absolute path inside uploads/, or null for anything else
const legacyPathToDisk = (url) => {
  if (typeof url !== 'string' || !url.startsWith('/uploads/')) return null;
  const diskPath = path.resolve(config.SERVER_ROOT, `.${url}`);
  return diskPath.startsWith(config.UPLOADS_ROOT + path.sep) ? diskPath : null;
};

async function migrate() {
  await mongoose.connect(`mongodb://admin:${DB_PASS}@localhost:${DB_PORT}/store3000?authSource=admin`);

  const report = { products: 0, converted: 0, failed: 0, skipped: 0, changedMeanwhile: 0, failures: [] };

  let query = Product.find(LEGACY_FILTER).select('titleFa images').sort({ _id: 1 }).lean();
  if (LIMIT) query = query.limit(LIMIT);
  const products = await query;

  for (const product of products) {
    report.products += 1;
    const productId = String(product._id);
    const before = files.flattenImages(product.images);
    const after = [];
    const created = [];

    for (const entry of before) {
      if (typeof entry !== 'string') {
        report.skipped += 1;
        after.push(entry);
        continue;
      }

      const fail = (reason) => {
        report.failed += 1;
        report.failures.push({ productId, image: entry, reason });
        after.push(entry);
      };

      const diskPath = legacyPathToDisk(entry);
      if (!diskPath) {
        fail('not a local /uploads path');
        continue;
      }

      let buffer;
      try {
        buffer = await fs.readFile(diskPath);
      } catch (error) {
        fail(error.code === 'ENOENT' ? 'file not found' : error.message);
        continue;
      }

      if (DRY_RUN) {
        report.converted += 1;
        after.push(entry);
        continue;
      }

      try {
        const image = await processProductImage({
          buffer,
          productId,
          title: product.titleFa,
          minSide: ALLOW_SMALL ? 1 : undefined,
        });
        created.push(image);
        after.push(image);
        report.converted += 1;
      } catch (error) {
        fail(error.errorCode ? `${error.errorCode}: ${error.message.en}` : error.message);
      }
    }

    if (DRY_RUN || !created.length) continue;

    const images = after.map((image, order) => (typeof image === 'string' ? image : { ...image, order }));
    // Only if the images weren't changed while this product was being converted
    const { matchedCount } = await Product.collection.updateOne(
      { _id: product._id, images: product.images },
      { $set: { images: { main: images[0] ?? '', gallery: images.slice(1) } } },
    );

    if (!matchedCount) {
      report.changedMeanwhile += 1;
      report.converted -= created.length;
      await Promise.all(created.map((image) => files.deleteProductImageFiles(productId, image)));
    }
  }

  console.log(`\n${DRY_RUN ? '[dry run] ' : ''}Products with legacy images: ${report.products}`);
  console.log(`✓ converted: ${report.converted}`);
  console.log(`✗ failed:    ${report.failed}`);
  console.log(`- skipped (already WebP objects): ${report.skipped}`);
  if (report.changedMeanwhile) console.log(`! products edited during the run, left unchanged: ${report.changedMeanwhile}`);
  report.failures.forEach(({ productId, image, reason }) => console.log(`  ✗ ${productId} ${image} — ${reason}`));
  if (!DRY_RUN && report.converted) console.log('\nOld files were kept. Delete them once the new images are verified.');
}

migrate()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
