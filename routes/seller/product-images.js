// routes/seller/product-images.js
const express = require('express');
const multer = require('multer');
const mongoose = require('mongoose');
const fs = require('fs/promises');

const authMiddleware = require('../../middlewares/authorization');
const roleMiddleware = require('../../middlewares/role');
const CustomError = require('../../classes/custom-error');
const Product = require('../../models/product');
const SellerProduct = require('../../models/seller-product');
const config = require('../../services/image/config');
const files = require('../../services/image/productImageFiles');
const { processProductImage } = require('../../services/image/processProductImage');

const router = express.Router();

router.use(authMiddleware);
router.use(roleMiddleware(['seller']));

// In memory only: the bytes are validated and converted before anything touches the disk.
// No MIME/extension filter on purpose: the format is read from the content by sharp.
const multerUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.MAX_FILE_SIZE, files: 1 },
}).single('image');

const uploadImage = (req, res, next) =>
  multerUpload(req, res, (error) => {
    if (!error) return next();
    if (error.code === 'LIMIT_FILE_SIZE')
      return next(
        new CustomError(413, 'IMAGE_FILE_TOO_LARGE', {
          fa: `حجم تصویر باید کمتر از ${config.MAX_FILE_SIZE / (1024 * 1024)} مگابایت باشد.`,
          en: `The image must be smaller than ${config.MAX_FILE_SIZE / (1024 * 1024)} MB.`,
        }),
      );
    return next(
      new CustomError(
        400,
        'INVALID_UPLOAD',
        { fa: 'ارسال فایل نامعتبر است. در هر درخواست فقط یک تصویر ارسال کنید.', en: 'Invalid upload. Send one image per request.' },
        error.message,
      ),
    );
  });

const notFound = () =>
  new CustomError(404, 'PRODUCT_NOT_FOUND', {
    fa: 'محصول یافت نشد یا دسترسی به آن ندارید',
    en: 'Product not found or access denied',
  });

// Images of a product that doesn't exist yet may only be touched by whoever uploaded them
const draftUploaders = async (productId) => {
  let entries = [];
  try {
    entries = await fs.readdir(files.productOriginalsDir(productId));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const ids = entries.filter((entry) => entry.endsWith('.json')).map((entry) => entry.slice(0, -5));
  const manifests = await Promise.all(ids.map((id) => files.readManifest(productId, id)));
  return new Set(manifests.filter(Boolean).map((manifest) => manifest.uploadedBy));
};

/**
 * @route   POST /seller/products/images
 * @desc    Upload one product image (multipart field `image`). Stored as sm/md/lg WebP + the original.
 *          `productId`: an existing product of this seller, or the draft id returned by an earlier
 *          upload for a product not created yet; omitted → a new draft id is created and returned.
 *          `title`: product title, used for the file name and the default alt text.
 * @access  Private (Seller)
 * @returns { success, data: { productId, image }, message }
 */
router.post('/', uploadImage, async (req, res) => {
  if (!req.file?.buffer?.length)
    throw new CustomError(400, 'NO_IMAGE', { fa: 'هیچ تصویری ارسال نشده است', en: 'No image was uploaded' });

  const sellerId = String(req.seller._id);
  const bodyTitle = typeof req.body.title === 'string' ? req.body.title.trim() : '';
  let productId = typeof req.body.productId === 'string' ? req.body.productId.trim() : '';
  let title = bodyTitle;

  if (productId) {
    if (!files.isValidProductId(productId))
      throw new CustomError(400, 'INVALID_PRODUCT_ID', { fa: 'شناسه محصول نامعتبر است', en: 'Invalid product id' });

    const product = await Product.findById(productId).select('titleFa').lean();
    if (product) {
      if (!(await SellerProduct.exists({ seller: sellerId, product: productId }))) throw notFound();
      title = bodyTitle || product.titleFa;
    } else {
      const uploaders = await draftUploaders(productId);
      if ([...uploaders].some((uploader) => uploader !== sellerId)) throw notFound();
    }
  } else {
    productId = new mongoose.Types.ObjectId().toString();
  }

  const image = await processProductImage({ buffer: req.file.buffer, productId, title, uploadedBy: sellerId });

  res.status(201).json({
    success: true,
    data: { productId, image },
    message: 'تصویر با موفقیت آپلود شد',
  });
});

/**
 * @route   DELETE /seller/products/images/:productId/:imageId
 * @desc    Delete an uploaded image that is not saved on the product (e.g. removed before saving).
 *          Images saved on a product are deleted when the product is saved without them.
 * @access  Private (Seller)
 */
router.delete('/:productId/:imageId', async (req, res) => {
  const { productId, imageId } = req.params;
  if (!files.isValidProductId(productId) || !files.isValidImageId(imageId)) throw notFound();

  const sellerId = String(req.seller._id);
  const product = await Product.findById(productId).select('images').lean();

  if (product) {
    if (!(await SellerProduct.exists({ seller: sellerId, product: productId }))) throw notFound();
    const isSaved = files.flattenImages(product.images).some((image) => image?.id === imageId);
    if (isSaved)
      throw new CustomError(409, 'IMAGE_IN_USE', {
        fa: 'این تصویر روی کالا ذخیره شده است. برای حذف، آن را از کالا حذف و کالا را ذخیره کنید.',
        en: 'This image is saved on the product. Remove it from the product and save the product instead.',
      });
  } else {
    const manifest = await files.readManifest(productId, imageId);
    if (manifest && manifest.uploadedBy !== sellerId) throw notFound();
  }

  await files.deleteProductImageFiles(productId, imageId);
  res.json({ success: true, message: 'تصویر حذف شد' });
});

module.exports = router;
