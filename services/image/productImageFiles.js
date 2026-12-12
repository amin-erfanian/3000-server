// Paths, naming and file operations for product images (see processProductImage.js)
const fs = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const mongoose = require('mongoose');
const normalizePersian = require('../../utilities/normalize-persian');
const config = require('./config');

const IMAGE_ID_PATTERN = /^[a-z0-9]{6}$/;
const ID_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
const PERSIAN_DIGITS = /[۰-۹٠-٩]/g;

const isValidProductId = (productId) =>
  typeof productId === 'string' && /^[a-f0-9]{24}$/i.test(productId) && mongoose.Types.ObjectId.isValid(productId);

const isValidImageId = (id) => typeof id === 'string' && IMAGE_ID_PATTERN.test(id);

const shortRandomId = (length = 6) => {
  const bytes = crypto.randomBytes(length);
  return Array.from(bytes, (byte) => ID_ALPHABET[byte % ID_ALPHABET.length]).join('');
};

/**
 * Safe file-name slug that keeps Persian letters, e.g. "گوشی Samsung A55 مشکی" → "گوشی-samsung-a55-مشکی".
 * Falls back to the product id when nothing usable is left.
 */
const slugifyForFile = (title, fallback) => {
  const slug = normalizePersian(String(title || ''))
    .normalize('NFKC')
    // Persian/Arabic digits → 0-9 (each block is contiguous, so the offset is the digit)
    .replace(PERSIAN_DIGITS, (digit) => String((digit.charCodeAt(0) - 0x660) % 0x90))
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '');
  return slug || String(fallback);
};

const productUploadDir = (productId) => path.join(config.UPLOADS_ROOT, 'products', String(productId));
const productOriginalsDir = (productId) => path.join(config.ORIGINALS_ROOT, String(productId));
const manifestPath = (productId, imageId) => path.join(productOriginalsDir(productId), `${imageId}.json`);

// Writes to a dot-prefixed temp file in the same folder, then renames, so a half-written
// file is never visible under its final name (nginx also refuses dot files)
const writeFileAtomic = async (finalPath, data) => {
  await fs.mkdir(path.dirname(finalPath), { recursive: true });
  const tmpPath = path.join(path.dirname(finalPath), `.tmp-${shortRandomId(8)}-${path.basename(finalPath)}`);
  try {
    await fs.writeFile(tmpPath, data);
    await fs.rename(tmpPath, finalPath);
  } catch (error) {
    await fs.rm(tmpPath, { force: true });
    throw error;
  }
};

// Maps a stored public URL / original path back to disk, only if it really is a file of this product
const publicUrlToDisk = (productId, url) => {
  const prefix = `${config.PUBLIC_PREFIX}/${productId}/`;
  if (typeof url !== 'string' || !url.startsWith(prefix)) return null;
  const file = url.slice(prefix.length);
  if (!file || file !== path.basename(file) || file.startsWith('.')) return null;
  return path.join(productUploadDir(productId), file);
};

const originalToDisk = (productId, original) => {
  const prefix = `${config.ORIGINALS_PREFIX}/${productId}/`;
  if (typeof original !== 'string' || !original.startsWith(prefix)) return null;
  const file = original.slice(prefix.length);
  if (!file || file !== path.basename(file) || file.startsWith('.')) return null;
  return path.join(productOriginalsDir(productId), file);
};

const readManifest = async (productId, imageId) => {
  if (!isValidProductId(productId) || !isValidImageId(imageId)) return null;
  try {
    return JSON.parse(await fs.readFile(manifestPath(productId, imageId), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
};

// Every file of one image: its variants, its original and its manifest
const imageFilePaths = (productId, image) => {
  const paths = ['sm', 'md', 'lg'].map((size) => publicUrlToDisk(productId, image?.[size]));
  paths.push(originalToDisk(productId, image?.original));
  if (isValidImageId(image?.id)) paths.push(manifestPath(productId, image.id));
  return paths.filter(Boolean);
};

const removeFiles = (paths) => Promise.all(paths.map((filePath) => fs.rm(filePath, { force: true })));

/**
 * Deletes the files of one image. Accepts the stored image object or just its id
 * (the manifest is then used to find the files). Legacy string images are left alone.
 */
const deleteProductImageFiles = async (productId, imageOrId) => {
  if (!isValidProductId(String(productId))) return;
  const pid = String(productId);
  let image = imageOrId;
  if (typeof imageOrId === 'string') {
    if (!isValidImageId(imageOrId)) return;
    image = (await readManifest(pid, imageOrId)) || { id: imageOrId };
  }
  if (!image || typeof image !== 'object') return;
  await removeFiles(imageFilePaths(pid, image));
};

// Deletes every product image file (variants, originals, manifests) of a product
const deleteProductImageDirs = async (productId) => {
  if (!isValidProductId(String(productId))) return;
  await Promise.all([
    fs.rm(productUploadDir(String(productId)), { recursive: true, force: true }),
    fs.rm(productOriginalsDir(String(productId)), { recursive: true, force: true }),
  ]);
};

// { main, gallery } (either entry may be a legacy string or an image object) → flat ordered list
const flattenImages = (images) => {
  if (!images || typeof images !== 'object') return [];
  return [images.main, ...(Array.isArray(images.gallery) ? images.gallery : [])].filter(
    (image) => (typeof image === 'string' ? image.trim() : image && typeof image === 'object'),
  );
};

module.exports = {
  isValidProductId,
  isValidImageId,
  shortRandomId,
  slugifyForFile,
  productUploadDir,
  productOriginalsDir,
  manifestPath,
  writeFileAtomic,
  readManifest,
  publicUrlToDisk,
  originalToDisk,
  removeFiles,
  deleteProductImageFiles,
  deleteProductImageDirs,
  flattenImages,
};
