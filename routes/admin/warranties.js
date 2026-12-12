const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const Warranty = require('../../models/warranty');
const Variant = require('../../models/variant');
const CustomError = require('../../classes/custom-error');

const authMiddleware = require('../../middlewares/authorization');
const roleMiddleware = require('../../middlewares/role');

router.use(authMiddleware);
router.use(roleMiddleware(['admin']));

/**
 * @route   GET /api/admin/warranties
 * @desc    List warranties, optionally filtered by status and searched by name, nameEn and description
 * @access  Private (Admin)
 */
router.get('/', async (req, res) => {
  const { page = 1, limit = 20, status, search } = req.query;

  const pageNum = parseInt(page, 10) || 1;
  const limitNum = parseInt(limit, 10) || 20;
  const skip = (pageNum - 1) * limitNum;
  const filters = status ? { status } : {};

  const keyword = typeof search === 'string' ? search.trim() : '';
  if (keyword) {
    // Escape regex special chars so the keyword is matched literally
    const regex = { $regex: keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
    filters.$or = [{ name: regex }, { nameEn: regex }, { description: regex }];
  }

  const [items, total_rows] = await Promise.all([
    Warranty.find(filters).sort({ createdAt: -1 }).skip(skip).limit(limitNum).lean(),
    Warranty.countDocuments(filters),
  ]);

  res.json({
    status: 'ok',
    data: {
      pager: {
        page: pageNum,
        item_per_page: limitNum,
        total_pages: Math.ceil(total_rows / limitNum),
        total_rows,
      },
      items,
    },
  });
});

/**
 * @route   POST /api/admin/warranties
 * @desc    Create a warranty (admin-created warranties are approved immediately)
 * @access  Private (Admin)
 */
router.post('/', async (req, res) => {
  const { name, nameEn, description, duration, images } = req.body;

  if (!name?.trim()) {
    throw new CustomError(400, 'BAD_REQUEST', {
      fa: 'عنوان فارسی الزامی است.',
      en: 'Farsi title is required.',
    });
  }

  const warranty = await Warranty.create({
    name,
    nameEn: nameEn || '',
    description: description || '',
    duration: {
      value: duration?.value !== undefined ? parseInt(duration.value, 10) || 0 : 0,
      unit: duration?.unit || 'month',
    },
    images: {
      front: images?.front || '',
      back: images?.back || '',
    },
    status: 'approved',
  });

  res.status(201).json({ status: 'ok', data: warranty });
});

const findWarranty = async (warrantyId) => {
  const warranty = mongoose.Types.ObjectId.isValid(warrantyId) ? await Warranty.findById(warrantyId) : null;
  if (!warranty) {
    throw new CustomError(404, 'NOT_FOUND', {
      fa: 'گارانتی یافت نشد.',
      en: 'Warranty not found.',
    });
  }
  return warranty;
};

const DURATION_UNITS = Warranty.schema.path('duration.unit').enumValues;

/**
 * @route   PUT /api/admin/warranties/:id
 * @desc    Edit a warranty. Only the fields sent are changed; the status is kept.
 * @body    { name?, nameEn?, description?, duration?: { value, unit }, images?: { front, back } }
 * @access  Private (Admin)
 */
router.put('/:id', async (req, res) => {
  const { name, nameEn, description, duration, images } = req.body;
  const warranty = await findWarranty(req.params.id);

  if (name !== undefined) {
    if (typeof name !== 'string' || !name.trim()) {
      throw new CustomError(400, 'BAD_REQUEST', {
        fa: 'عنوان فارسی الزامی است.',
        en: 'Farsi title is required.',
      });
    }
    warranty.name = name.trim();
  }
  if (nameEn !== undefined) warranty.nameEn = String(nameEn || '').trim();
  if (description !== undefined) warranty.description = String(description || '');

  if (duration !== undefined) {
    const value = parseInt(duration?.value, 10);
    if (!Number.isFinite(value) || value < 0) {
      throw new CustomError(400, 'BAD_REQUEST', {
        fa: 'مدت اعتبار نامعتبر است.',
        en: 'Duration is invalid.',
      });
    }
    const unit = duration?.unit || warranty.duration?.unit || 'month';
    if (!DURATION_UNITS.includes(unit)) {
      throw new CustomError(400, 'BAD_REQUEST', {
        fa: 'واحد مدت اعتبار نامعتبر است.',
        en: 'Duration unit is invalid.',
      });
    }
    warranty.duration = { value, unit };
  }

  if (images !== undefined) {
    warranty.images = {
      front: images?.front ?? warranty.images?.front ?? '',
      back: images?.back ?? warranty.images?.back ?? '',
    };
  }

  await warranty.save();
  res.json({ status: 'ok', data: warranty });
});

/**
 * @route   DELETE /api/admin/warranties/:id
 * @desc    Delete a warranty that no variant uses
 * @access  Private (Admin)
 */
router.delete('/:id', async (req, res) => {
  const warranty = await findWarranty(req.params.id);

  const usedBy = await Variant.countDocuments({ warranty: warranty._id });
  if (usedBy) {
    throw new CustomError(409, 'WARRANTY_IN_USE', {
      fa: `این گارانتی در ${usedBy.toLocaleString('fa-IR')} تنوع کالا استفاده شده و قابل حذف نیست.`,
      en: `This warranty is used by ${usedBy} variant(s) and cannot be deleted.`,
    });
  }

  await warranty.deleteOne();
  res.json({ status: 'ok', data: { _id: warranty._id } });
});

const updatePendingStatus = async (warrantyId, status) => {
  const warranty = await Warranty.findById(warrantyId);

  if (!warranty) {
    throw new CustomError(404, 'NOT_FOUND', {
      fa: 'گارانتی یافت نشد.',
      en: 'Warranty not found.',
    });
  }

  if (warranty.status !== 'pending') {
    throw new CustomError(400, 'BAD_REQUEST', {
      fa: 'فقط گارانتی‌های در انتظار تایید قابل تغییر وضعیت هستند.',
      en: 'Only pending warranties can be reviewed.',
    });
  }

  warranty.status = status;
  await warranty.save();

  return warranty;
};

/**
 * @route   POST /api/admin/warranties/:id/approve
 * @desc    Approve a pending warranty
 * @access  Private (Admin)
 */
router.post('/:id/approve', async (req, res) => {
  const warranty = await updatePendingStatus(req.params.id, 'approved');
  res.json({ status: 'ok', data: warranty });
});

/**
 * @route   POST /api/admin/warranties/:id/reject
 * @desc    Reject a pending warranty
 * @access  Private (Admin)
 */
router.post('/:id/reject', async (req, res) => {
  const warranty = await updatePendingStatus(req.params.id, 'rejected');
  res.json({ status: 'ok', data: warranty });
});

module.exports = router;
