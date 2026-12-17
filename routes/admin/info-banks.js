const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const InfoBank = require('../../models/info-bank');
const InfoBankItem = require('../../models/info-bank-item');
const Attribute = require('../../models/attribute');
const CustomError = require('../../classes/custom-error');
const { syncBankOptions, renameOptionInProducts, cleanItemData } = require('../../utilities/info-banks');

const authMiddleware = require('../../middlewares/authorization');
const roleMiddleware = require('../../middlewares/role');

router.use(authMiddleware);
router.use(roleMiddleware(['admin']));

const validationError = (fa, en) => new CustomError(400, 'VALIDATION_ERROR', { fa, en });

const bankNotFound = () =>
  new CustomError(404, 'INFO_BANK_NOT_FOUND', {
    fa: 'بانک اطلاعات یافت نشد.',
    en: 'Info bank not found.',
  });

const itemNotFound = () =>
  new CustomError(404, 'INFO_BANK_ITEM_NOT_FOUND', {
    fa: 'مورد یافت نشد.',
    en: 'Item not found.',
  });

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Keys of banks and fields: a letter, then letters, digits or underscores (countries, compatibleDevices)
const KEY_PATTERN = /^[A-Za-z][A-Za-z0-9_]*$/;
// Item values every bank has outside `data`
const RESERVED_FIELD_KEYS = ['code', 'title', 'isActive', 'order'];

const findBank = async (id) => {
  if (!mongoose.Types.ObjectId.isValid(id)) throw bankNotFound();
  const bank = await InfoBank.findById(id);
  if (!bank) throw bankNotFound();
  return bank;
};

const findItem = async (bank, itemId) => {
  if (!mongoose.Types.ObjectId.isValid(itemId)) throw itemNotFound();
  const item = await InfoBankItem.findOne({ _id: itemId, bank: bank._id });
  if (!item) throw itemNotFound();
  return item;
};

// The bank fields of a request body: [{ key, label, type }], checked
const cleanFields = (fields) => {
  if (fields === undefined) return [];
  if (!Array.isArray(fields)) {
    throw validationError('فیلدها باید یک آرایه باشند.', 'fields must be an array.');
  }
  const cleaned = fields.map((field, index) => {
    const key = String(field?.key ?? '').trim();
    const label = String(field?.label ?? '').trim();
    const type = String(field?.type ?? 'text').trim();
    const row = index + 1;
    if (!KEY_PATTERN.test(key)) {
      throw validationError(
        `کلید فیلد ${row} باید با حرف انگلیسی شروع شود و فقط حرف، عدد و زیرخط داشته باشد.`,
        `Field ${row} key is invalid.`,
      );
    }
    if (RESERVED_FIELD_KEYS.includes(key)) {
      throw validationError(`کلید فیلد «${key}» رزرو شده است.`, `Field key "${key}" is reserved.`);
    }
    if (!label) throw validationError(`عنوان فیلد ${row} الزامی است.`, `Field ${row} label is required.`);
    if (!InfoBank.FIELD_TYPES.includes(type)) {
      throw validationError(`نوع فیلد «${label}» نامعتبر است.`, `Field "${key}" type is invalid.`);
    }
    return { key, label, type };
  });
  const keys = cleaned.map((field) => field.key);
  const repeated = keys.find((key, index) => keys.indexOf(key) !== index);
  if (repeated) {
    throw validationError(`کلید فیلد «${repeated}» تکراری است.`, `Field key "${repeated}" is repeated.`);
  }
  return cleaned;
};

const assertUniqueBankKey = async (key, exceptId) => {
  if (await InfoBank.exists({ key, ...(exceptId && { _id: { $ne: exceptId } }) })) {
    throw new CustomError(409, 'DUPLICATE_KEY', {
      fa: `بانک اطلاعات با کلید «${key}» وجود دارد.`,
      en: `An info bank with key "${key}" already exists.`,
    });
  }
};

// 409 when another item of the bank has this code or title
const assertUniqueItem = async (bankId, { code, title }, exceptId) => {
  const others = { bank: bankId, ...(exceptId && { _id: { $ne: exceptId } }) };
  if (await InfoBankItem.exists({ ...others, code })) {
    throw new CustomError(409, 'DUPLICATE_CODE', {
      fa: `کد «${code}» در این بانک تکراری است.`,
      en: `Code "${code}" already exists in this bank.`,
    });
  }
  if (await InfoBankItem.exists({ ...others, title })) {
    throw new CustomError(409, 'DUPLICATE_TITLE', {
      fa: `عنوان «${title}» در این بانک تکراری است.`,
      en: `Title "${title}" already exists in this bank.`,
    });
  }
};

/**
 * @route   GET /admin/info-banks
 * @desc    All banks, each with its item counts and the attributes that take options from it
 */
router.get('/', async (req, res) => {
  const [banks, counts, attributes] = await Promise.all([
    InfoBank.find().sort({ createdAt: 1 }).lean(),
    InfoBankItem.aggregate([
      { $group: { _id: '$bank', total: { $sum: 1 }, active: { $sum: { $cond: ['$isActive', 1, 0] } } } },
    ]),
    Attribute.find({ bank: { $ne: null } })
      .select('key label type bank')
      .lean(),
  ]);

  const countByBank = new Map(counts.map((count) => [String(count._id), count]));

  res.json(
    banks.map((bank) => ({
      ...bank,
      itemCount: countByBank.get(String(bank._id))?.total ?? 0,
      activeItemCount: countByBank.get(String(bank._id))?.active ?? 0,
      attributes: attributes
        .filter((attribute) => String(attribute.bank) === String(bank._id))
        .map(({ bank: _bank, ...attribute }) => attribute),
    })),
  );
});

/**
 * @route   POST /admin/info-banks
 * @desc    Create a bank. Body: { key, title, description, fields: [{ key, label, type }] }
 */
router.post('/', async (req, res) => {
  const key = String(req.body.key ?? '').trim();
  const title = String(req.body.title ?? '').trim();

  if (!KEY_PATTERN.test(key)) {
    throw validationError(
      'کلید بانک باید با حرف انگلیسی شروع شود و فقط حرف، عدد و زیرخط داشته باشد.',
      'Bank key is invalid.',
    );
  }
  if (!title) throw validationError('عنوان بانک الزامی است.', 'Bank title is required.');
  const fields = cleanFields(req.body.fields);
  await assertUniqueBankKey(key);

  const bank = await InfoBank.create({
    key,
    title,
    description: String(req.body.description ?? '').trim(),
    fields,
  });

  res.status(201).json(bank);
});

/**
 * @route   PUT /admin/info-banks/:id
 * @desc    Update a bank. Removing a field leaves its values in the items, unused.
 */
router.put('/:id', async (req, res) => {
  const bank = await findBank(req.params.id);
  const { key, title, description, fields } = req.body;

  if (key !== undefined) {
    const cleanKey = String(key).trim();
    if (!KEY_PATTERN.test(cleanKey)) {
      throw validationError(
        'کلید بانک باید با حرف انگلیسی شروع شود و فقط حرف، عدد و زیرخط داشته باشد.',
        'Bank key is invalid.',
      );
    }
    await assertUniqueBankKey(cleanKey, bank._id);
    bank.key = cleanKey;
  }
  if (title !== undefined) {
    if (!String(title).trim()) throw validationError('عنوان بانک الزامی است.', 'Bank title is required.');
    bank.title = String(title).trim();
  }
  if (description !== undefined) bank.description = String(description ?? '').trim();
  if (fields !== undefined) bank.fields = cleanFields(fields);

  await bank.save();

  res.json(bank);
});

/**
 * @route   DELETE /admin/info-banks/:id
 * @desc    Delete a bank and its items; refused while an attribute takes options from it
 */
router.delete('/:id', async (req, res) => {
  const bank = await findBank(req.params.id);

  const linked = await Attribute.find({ bank: bank._id }).select('label').lean();
  if (linked.length) {
    throw new CustomError(409, 'INFO_BANK_IN_USE', {
      fa: `این بانک منبع گزینه‌های ویژگی‌های ${linked.map((attribute) => `«${attribute.label}»`).join('، ')} است؛ ابتدا بانک را از این ویژگی‌ها جدا کنید.`,
      en: 'Attributes take their options from this bank; unlink them first.',
    });
  }

  await InfoBankItem.deleteMany({ bank: bank._id });
  await bank.deleteOne();

  res.json({ deleted: true });
});

/**
 * @route   GET /admin/info-banks/:id/items
 * @desc    A page of the bank's items, searched in code, title and field values
 * @query   page, limit (max 200), search, isActive (true | false)
 */
router.get('/:id/items', async (req, res) => {
  const bank = await findBank(req.params.id);
  const { page = 1, limit = 50, search, isActive } = req.query;

  const pageNum = Math.max(parseInt(page, 10) || 1, 1);
  const limitNum = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 200);

  const filters = { bank: bank._id };
  if (isActive === 'true' || isActive === 'false') filters.isActive = isActive === 'true';

  const keyword = typeof search === 'string' ? search.trim() : '';
  if (keyword) {
    const regex = { $regex: escapeRegex(keyword), $options: 'i' };
    filters.$or = [{ code: regex }, { title: regex }, ...bank.fields.map((field) => ({ [`data.${field.key}`]: regex }))];
  }

  const [items, total_rows] = await Promise.all([
    InfoBankItem.find(filters)
      .sort({ order: 1, _id: 1 })
      .skip((pageNum - 1) * limitNum)
      .limit(limitNum)
      .lean(),
    InfoBankItem.countDocuments(filters),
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
 * @route   POST /admin/info-banks/:id/items
 * @desc    Add an item. Body: { code, title, data, isActive }; an empty code gets the next free
 *          `<bank key>-00001` style code. New items go to the end of the list.
 */
router.post('/:id/items', async (req, res) => {
  const bank = await findBank(req.params.id);

  const title = String(req.body.title ?? '').trim();
  if (!title) throw validationError('عنوان الزامی است.', 'Title is required.');

  const last = await InfoBankItem.findOne({ bank: bank._id }).sort({ order: -1 }).select('order').lean();
  const order = (last?.order ?? 0) + 1;

  let code = String(req.body.code ?? '').trim();
  if (!code) {
    const count = await InfoBankItem.countDocuments({ bank: bank._id });
    code = `${bank.key}-${String(count + 1).padStart(5, '0')}`;
    if (await InfoBankItem.exists({ bank: bank._id, code })) code = `${bank.key}-${new mongoose.Types.ObjectId()}`;
  }

  await assertUniqueItem(bank._id, { code, title });

  const item = await InfoBankItem.create({
    bank: bank._id,
    code,
    title,
    data: cleanItemData(bank.fields, req.body.data),
    isActive: req.body.isActive !== false,
    order,
  });

  await syncBankOptions(bank._id);

  res.status(201).json(item);
});

/**
 * @route   PUT /admin/info-banks/:id/items/:itemId
 * @desc    Update an item. A new title is also written into the products that chose the old one.
 */
router.put('/:id/items/:itemId', async (req, res) => {
  const bank = await findBank(req.params.id);
  const item = await findItem(bank, req.params.itemId);
  const { code, title, data, isActive } = req.body;

  const previousTitle = item.title;
  const next = {
    code: code !== undefined ? String(code ?? '').trim() : item.code,
    title: title !== undefined ? String(title ?? '').trim() : item.title,
  };
  if (!next.code) throw validationError('کد الزامی است.', 'Code is required.');
  if (!next.title) throw validationError('عنوان الزامی است.', 'Title is required.');
  await assertUniqueItem(bank._id, next, item._id);

  item.code = next.code;
  item.title = next.title;
  if (data !== undefined) item.data = cleanItemData(bank.fields, data);
  if (isActive !== undefined) item.isActive = isActive !== false;

  await item.save();

  await renameOptionInProducts(bank._id, previousTitle, item.title);
  await syncBankOptions(bank._id);

  res.json(item);
});

/**
 * @route   DELETE /admin/info-banks/:id/items/:itemId
 * @desc    Delete an item. Products that chose it keep the value until they are edited.
 */
router.delete('/:id/items/:itemId', async (req, res) => {
  const bank = await findBank(req.params.id);
  const item = await findItem(bank, req.params.itemId);

  await item.deleteOne();
  await syncBankOptions(bank._id);

  res.json({ deleted: true });
});

module.exports = router;
