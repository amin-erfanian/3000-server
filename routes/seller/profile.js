const express = require('express');
const router = express.Router();
const Seller = require('../../models/seller');
const CustomError = require('../../classes/custom-error');
const normalizePersian = require('../../utilities/normalize-persian');
const { validateSellerFields, REGISTRATION_FIELDS, getPath } = require('../../utilities/validate-seller');

const authMiddleware = require('../../middlewares/authorization');
const roleMiddleware = require('../../middlewares/role');

router.use(authMiddleware);
router.use(roleMiddleware(['seller']));

// Fields a seller may change after registration. `type` and `nationalId` are fixed once registered.
const EDITABLE_FIELDS = ['title', 'email', 'address.province', 'address.city', 'address.street', 'address.postalCode'];
const MAX_DESCRIPTION_LENGTH = 500;
// Paths returned by POST /seller/storage/upload, e.g. /uploads/seller/1700000000-123.png
const UPLOADED_FILE_PATTERN = /^\/uploads\/[\w-]+\/[\w.-]+$/;

const findSeller = async (sellerId) => {
  const seller = await Seller.findById(sellerId);
  if (!seller)
    throw new CustomError(404, 'SELLER_NOT_FOUND', { fa: 'فروشنده یافت نشد.', en: 'Seller not found.' });
  return seller;
};

// Saves the changes and turns a duplicate national ID into a readable error
const saveSeller = async (seller) => {
  try {
    await seller.save();
  } catch (err) {
    if (err.code === 11000 && err.keyPattern?.nationalId)
      throw new CustomError(409, 'NATIONAL_ID_EXISTS', {
        fa: 'این کد ملی قبلا ثبت شده است.',
        en: 'This national ID is already registered.',
      });
    throw err;
  }
};

/**
 * @route   GET /seller/profile
 * @desc    The logged-in seller's data, with `isRegistrationComplete`
 * @access  Seller
 */
router.get('/', async (req, res) => {
  const seller = await findSeller(req.seller._id);
  res.json({ profile: seller.toProfile() });
});

/**
 * @route   PUT /seller/profile
 * @desc    Update the seller's store and contact data. Body: { profile: {...} }; only sent fields change.
 * @access  Seller
 */
router.put('/', async (req, res) => {
  const body = req.body.profile ?? {};
  const seller = await findSeller(req.seller._id);

  const sentFields = EDITABLE_FIELDS.filter((field) => getPath(body, field) !== undefined);
  const updates = validateSellerFields(body, sentFields);

  if (body.description !== undefined) {
    const description = normalizePersian(String(body.description)).trim();
    if (description.length > MAX_DESCRIPTION_LENGTH)
      throw new CustomError(400, 'INVALID_SELLER_DATA', {
        fa: `توضیحات باید حداکثر ${MAX_DESCRIPTION_LENGTH} حرف باشد.`,
        en: `Description must be at most ${MAX_DESCRIPTION_LENGTH} characters.`,
      });
    updates.description = description;
  }

  // The logo must be a file from our own upload route (or '' to remove it)
  if (body.logo !== undefined) {
    const logo = String(body.logo).trim();
    if (logo && !UPLOADED_FILE_PATTERN.test(logo))
      throw new CustomError(400, 'INVALID_SELLER_DATA', { fa: 'لوگو نامعتبر است.', en: 'Logo is invalid.' });
    updates.logo = logo;
  }

  seller.set(updates);
  await saveSeller(seller);

  res.json({ profile: seller.toProfile() });
});

/**
 * @route   POST /seller/profile/complete-registration
 * @desc    Save the registration wizard. Every field is required.
 *          Body: { type, nationalId, title, email, address: { province, city, street, postalCode } }
 * @access  Seller
 */
router.post('/complete-registration', async (req, res) => {
  const seller = await findSeller(req.seller._id);

  if (seller.isRegistrationComplete())
    throw new CustomError(409, 'REGISTRATION_ALREADY_COMPLETE', {
      fa: 'ثبت نام شما قبلا تکمیل شده است.',
      en: 'Registration is already complete.',
    });

  seller.set(validateSellerFields(req.body, REGISTRATION_FIELDS));
  await saveSeller(seller);

  res.json({ profile: seller.toProfile() });
});

module.exports = router;
