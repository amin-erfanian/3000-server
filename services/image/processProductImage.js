/**
 * Validates an uploaded product image and stores it as three WebP variants plus the untouched original.
 *
 * The server is the source of truth: the format is read from the file content (never the
 * extension or the client MIME type), and the stored image object is written to a manifest
 * next to the original, so routes rebuild image objects from disk instead of trusting the client.
 */
const path = require('path');
const sharp = require('sharp');
const CustomError = require('../../classes/custom-error');
const logger = require('../../classes/custom-logger');
const createSemaphore = require('../../utilities/semaphore');
const config = require('./config');
const files = require('./productImageFiles');

// One libvips thread per image, and only a few images at a time, so uploads can't saturate the CPU
sharp.concurrency(1);
const semaphore = createSemaphore(config.MAX_CONCURRENT_JOBS);

const imageError = (errorCode, fa, en, logDetails) => new CustomError(400, errorCode, { fa, en }, logDetails);

const openImage = (buffer) => sharp(buffer, { limitInputPixels: config.LIMIT_INPUT_PIXELS });

/**
 * Reads and validates an image buffer.
 * Throws 400 INVALID_IMAGE_FORMAT / IMAGE_TOO_LARGE / IMAGE_TOO_SMALL.
 * Returns { format, width, height, sharpness, needsReview }.
 */
const inspectImage = async (buffer, { minSide = config.MIN_SIDE } = {}) => {
  let metadata;
  try {
    metadata = await openImage(buffer).metadata();
  } catch (error) {
    throw imageError(
      'INVALID_IMAGE_FORMAT',
      'فایل ارسالی تصویر معتبر نیست. فقط تصاویر JPG، PNG و WebP مجاز است.',
      'The file is not a valid image. Only JPG, PNG and WebP images are allowed.',
      error.message,
    );
  }

  const { format, width, height } = metadata;
  if (!config.ALLOWED_FORMATS.includes(format)) {
    throw imageError(
      'INVALID_IMAGE_FORMAT',
      'فرمت تصویر نامعتبر است. فقط تصاویر JPG، PNG و WebP مجاز است.',
      'Invalid image format. Only JPG, PNG and WebP images are allowed.',
      `detected format: ${format}`,
    );
  }

  if (!width || !height || width * height > config.LIMIT_INPUT_PIXELS) {
    throw imageError(
      'IMAGE_TOO_LARGE',
      'ابعاد تصویر بیش از حد بزرگ است.',
      'The image dimensions are too large.',
      `${width}x${height}`,
    );
  }

  if (Math.min(width, height) < minSide) {
    throw imageError(
      'IMAGE_TOO_SMALL',
      `ابعاد تصویر خیلی کوچک است (${width}×${height}). ضلع کوچک‌تر تصویر باید حداقل ${minSide} پیکسل باشد.`,
      `The image is too small (${width}x${height}). Its shorter side must be at least ${minSide}px.`,
    );
  }

  let sharpness;
  try {
    ({ sharpness } = await openImage(buffer).stats());
  } catch (error) {
    throw imageError(
      'INVALID_IMAGE_FORMAT',
      'فایل تصویر خراب است یا قابل خواندن نیست.',
      'The image file is corrupt or unreadable.',
      error.message,
    );
  }

  return { format, width, height, sharpness, needsReview: sharpness < config.SHARPNESS_THRESHOLD };
};

/**
 * @param {object} options
 * @param {Buffer} options.buffer    the uploaded bytes
 * @param {string} options.productId product the image belongs to (also the folder name)
 * @param {string} [options.title]   product title, used for the file name and the default alt
 * @param {string} [options.uploadedBy] seller/admin id, kept in the manifest only
 * @param {number} [options.minSide] override of the 600px minimum (used by the migration script)
 * @returns {Promise<object>} the stored image object
 */
const processProductImage = ({ buffer, productId, title = '', uploadedBy = null, minSide }) =>
  semaphore.use(async () => {
    const pid = String(productId);
    if (!files.isValidProductId(pid)) throw new Error(`processProductImage: invalid product id "${pid}"`);

    const startedAt = process.hrtime.bigint();
    const info = await inspectImage(buffer, { minSide });

    const id = files.shortRandomId();
    const name = `${files.slugifyForFile(title, pid)}-${id}`;
    const uploadDir = files.productUploadDir(pid);
    const originalFile = `${name}.${config.ORIGINAL_EXTENSIONS[info.format]}`;

    const written = [];
    const writeFile = async (filePath, data) => {
      written.push(filePath);
      await files.writeFileAtomic(filePath, data);
    };

    try {
      const image = { id };
      const outputSizes = {};

      for (const { size, width } of config.VARIANTS) {
        // .rotate() applies the EXIF orientation; metadata is stripped (no withMetadata)
        const { data, info: output } = await openImage(buffer)
          .rotate()
          .resize({ width, withoutEnlargement: true })
          .webp({ quality: config.WEBP_QUALITY })
          .toBuffer({ resolveWithObject: true });

        const fileName = `${name}-${size}.webp`;
        await writeFile(path.join(uploadDir, fileName), data);
        image[size] = `${config.PUBLIC_PREFIX}/${pid}/${fileName}`;
        outputSizes[size] = data.length;
        if (size === 'lg') {
          image.width = output.width;
          image.height = output.height;
        }
      }

      await writeFile(path.join(files.productOriginalsDir(pid), originalFile), buffer);
      image.original = `${config.ORIGINALS_PREFIX}/${pid}/${originalFile}`;
      image.alt = String(title || '').trim().slice(0, config.MAX_ALT_LENGTH);
      image.needsReview = info.needsReview;
      image.order = 0;

      await writeFile(
        files.manifestPath(pid, id),
        JSON.stringify({
          ...image,
          uploadedBy: uploadedBy ? String(uploadedBy) : null,
          createdAt: new Date(),
          // The uploaded file as received (shown to admins; not copied to the product)
          source: {
            format: info.format,
            width: info.width,
            height: info.height,
            bytes: buffer.length,
            sharpness: info.sharpness,
          },
        }),
      );

      const ms = Number(process.hrtime.bigint() - startedAt) / 1e6;
      logger.info(
        `[product-image] product=${pid} image=${id} in=${buffer.length}B ${info.format} ${info.width}x${info.height} ` +
          `out sm=${outputSizes.sm}B md=${outputSizes.md}B lg=${outputSizes.lg}B ` +
          `sharpness=${info.sharpness.toFixed(2)}${info.needsReview ? ' needsReview' : ''} took=${ms.toFixed(0)}ms`,
      );

      return image;
    } catch (error) {
      // Don't leave a half-stored image behind
      await files.removeFiles(written);
      throw error;
    }
  });

module.exports = { processProductImage, inspectImage };
