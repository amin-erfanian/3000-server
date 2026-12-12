// File details of a product's images (format, dimensions, byte sizes), for the admin panel.
// Read from disk, so they are accurate for every image, including those uploaded before the
// manifest kept the source info and legacy string images.
const fs = require('fs/promises');
const path = require('path');
const sharp = require('sharp');
const config = require('./config');
const files = require('./productImageFiles');
const { imageKey, imageRejectionKey } = require('./productImages');

const SIZES = ['sm', 'md', 'lg'];

// { format, width, height, bytes } of a file on disk, or null when it is missing or unreadable
const describeFile = async (filePath) => {
  if (!filePath) return null;
  try {
    // Read into memory: sharp opening the path itself keeps the file locked on Windows,
    // which would block deleting the image afterwards
    const buffer = await fs.readFile(filePath);
    const metadata = await sharp(buffer, { limitInputPixels: config.LIMIT_INPUT_PIXELS }).metadata();
    return { format: metadata.format, width: metadata.width, height: metadata.height, bytes: buffer.length };
  } catch {
    return null;
  }
};

// Legacy images are public paths such as /uploads/seller/123.png; only files inside uploads/ are read
const legacyUrlToDisk = (url) => {
  if (typeof url !== 'string' || !url.startsWith('/uploads/')) return null;
  const filePath = path.resolve(config.UPLOADS_ROOT, `.${url.slice('/uploads'.length)}`);
  return filePath.startsWith(config.UPLOADS_ROOT + path.sep) ? filePath : null;
};

const describeImage = async (productId, image, index) => {
  const base = {
    key: imageKey(image),
    rejectionKey: imageRejectionKey(image),
    index,
    isMain: index === 0,
  };

  if (typeof image === 'string') {
    const original = await describeFile(legacyUrlToDisk(image));
    return {
      ...base,
      legacy: true,
      url: image,
      alt: '',
      original,
      variants: {},
      sharpness: null,
      needsReview: false,
      uploadedAt: null,
      missing: !original,
    };
  }

  const manifest = await files.readManifest(productId, image.id).catch(() => null);
  const variantEntries = await Promise.all(
    SIZES.map(async (size) => [size, await describeFile(files.publicUrlToDisk(productId, image[size]))]),
  );
  const variants = Object.fromEntries(variantEntries.filter(([, info]) => info));

  // The manifest's source info is exact; older manifests don't have it, so read the original file
  const source = manifest?.source;
  const original = source
    ? { format: source.format, width: source.width, height: source.height, bytes: source.bytes }
    : await describeFile(files.originalToDisk(productId, image.original));

  return {
    ...base,
    legacy: false,
    url: image.sm || image.md || image.lg || '',
    alt: image.alt || '',
    original,
    variants,
    sharpness: typeof source?.sharpness === 'number' ? source.sharpness : null,
    needsReview: image.needsReview === true,
    uploadedAt: manifest?.createdAt || null,
    missing: !original && !Object.keys(variants).length,
  };
};

/**
 * @param {string} productId
 * @param {object} images the product's { main, gallery }
 * @returns {Promise<object[]>} one entry per image, in order (first = main)
 */
const describeProductImages = (productId, images) => {
  const pid = String(productId);
  return Promise.all(files.flattenImages(images).map((image, index) => describeImage(pid, image, index)));
};

module.exports = { describeProductImages };
