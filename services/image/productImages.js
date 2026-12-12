// Product image objects on the product document: { main, gallery }, each entry either the
// image object built by processProductImage or a legacy string path (until the migration runs)
const CustomError = require('../../classes/custom-error');
const config = require('./config');
const files = require('./productImageFiles');

const invalidImages = (fa, en, logDetails) => new CustomError(400, 'INVALID_PRODUCT_IMAGES', { fa, en }, logDetails);

const imageKey = (image) => (typeof image === 'string' ? image : image?.id);

// Rejection property of one image: `images.<image id>` (legacy string images: `images.<path>`)
const IMAGE_REJECTION_PREFIX = 'images.';
const imageRejectionKey = (image) => `${IMAGE_REJECTION_PREFIX}${imageKey(image)}`;

/**
 * URL of one size of a stored image, for server-side snapshots (e.g. order items).
 * Legacy string images are returned as they are.
 */
const productImageUrl = (image, size = 'md') => {
  if (typeof image === 'string') return image;
  if (!image || typeof image !== 'object') return '';
  return image[size] || image.md || image.lg || image.sm || '';
};

/**
 * Turns the { main, gallery } a client sends into what is stored.
 * New-format images are rebuilt from their manifest on disk: only `alt` and the order
 * come from the client. Legacy string images are kept only if the product already has them.
 *
 * @param {string} productId
 * @param {object} images            client { main, gallery }
 * @param {object} [options]
 * @param {object} [options.current] the product's stored images (for legacy strings)
 * @param {string} [options.title]   default alt text
 * @param {string} [options.uploadedBy] when set, new images must have been uploaded by this user
 */
const resolveImagesForSave = async (productId, images, { current = null, title = '', uploadedBy = null } = {}) => {
  const pid = String(productId);
  const currentList = files.flattenImages(current);
  const currentLegacy = new Set(currentList.filter((image) => typeof image === 'string'));
  const currentIds = new Set(currentList.filter((image) => typeof image === 'object').map((image) => image.id));
  const seen = new Set();
  const result = [];

  for (const entry of files.flattenImages(images)) {
    const key = imageKey(entry);
    if (seen.has(key)) continue;
    seen.add(key);

    if (typeof entry === 'string') {
      if (!currentLegacy.has(entry))
        throw invalidImages('تصویر نامعتبر است. لطفا تصویر را دوباره آپلود کنید.', 'Unknown image.', entry);
      result.push(entry);
      continue;
    }

    const manifest = await files.readManifest(pid, entry.id);
    if (!manifest)
      throw invalidImages(
        'یکی از تصاویر پیدا نشد. لطفا تصویر را دوباره آپلود کنید.',
        'An image was not found. Please upload it again.',
        `product=${pid} image=${entry.id}`,
      );
    if (uploadedBy && !currentIds.has(entry.id) && manifest.uploadedBy && manifest.uploadedBy !== String(uploadedBy))
      throw invalidImages('تصویر نامعتبر است.', 'Invalid image.', `image ${entry.id} uploaded by ${manifest.uploadedBy}`);

    const { uploadedBy: _uploadedBy, createdAt: _createdAt, source: _source, ...stored } = manifest;
    const alt = typeof entry.alt === 'string' ? entry.alt.trim().slice(0, config.MAX_ALT_LENGTH) : '';
    result.push({ ...stored, alt: alt || String(title || '').trim(), order: result.length });
  }

  return { main: result[0] ?? '', gallery: result.slice(1) };
};

// New-format images in `before` that are no longer in `after` (their files can be deleted)
const removedImages = (before, after) => {
  const kept = new Set(files.flattenImages(after).map(imageKey));
  return files.flattenImages(before).filter((image) => typeof image === 'object' && !kept.has(image.id));
};

const deleteImages = (productId, images) =>
  Promise.all(images.map((image) => files.deleteProductImageFiles(productId, image)));

module.exports = {
  IMAGE_REJECTION_PREFIX,
  imageKey,
  imageRejectionKey,
  productImageUrl,
  resolveImagesForSave,
  removedImages,
  deleteImages,
};
