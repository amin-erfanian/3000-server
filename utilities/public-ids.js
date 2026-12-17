// The public IDs (شناسه عمومی) a category may use. The link is kept on PublicId.categories;
// category requests send the category's IDs as a list of ID strings.
const PublicId = require('../models/public-id');
const Category = require('../models/category');
const CustomError = require('../classes/custom-error');

// Persian (۰-۹) and Arabic (٠-٩) digits -> latin, spaces removed
const normalizePublicId = (value) =>
  String(value ?? '')
    .replace(/[۰-۹]/g, (digit) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(digit))
    .replace(/[٠-٩]/g, (digit) => '٠١٢٣٤٥٦٧٨٩'.indexOf(digit))
    .replace(/\s/g, '');

const isPublicIdFormat = (value) => /^\d+$/.test(value);

/**
 * A category's public ID list from a request: ID strings (or { id } objects, the shape
 * categories used to embed), normalized and without repeats. 400 when one isn't all digits.
 */
const cleanPublicIdList = (value) => {
  if (!Array.isArray(value)) {
    throw new CustomError(400, 'VALIDATION_ERROR', {
      fa: 'شناسه‌های عمومی باید یک آرایه باشند.',
      en: 'publicIds must be an array.',
    });
  }
  const ids = [...new Set(value.map((item) => normalizePublicId(item?.id ?? item)).filter(Boolean))];
  const invalid = ids.filter((id) => !isPublicIdFormat(id));
  if (invalid.length) {
    throw new CustomError(400, 'VALIDATION_ERROR', {
      fa: `شناسه عمومی باید فقط عدد باشد: ${invalid.join('، ')}`,
      en: `Public IDs must be digits only: ${invalid.join(', ')}`,
    });
  }
  return ids;
};

/** The IDs of `ids` that have no PublicId */
const unknownPublicIds = async (ids) => {
  if (!ids.length) return [];
  const found = new Set(await PublicId.distinct('id', { id: { $in: ids } }));
  return ids.filter((id) => !found.has(id));
};

/** cleanPublicIdList, then 400 unless every ID is a registered PublicId */
const resolvePublicIdList = async (value) => {
  const ids = cleanPublicIdList(value);
  const unknown = await unknownPublicIds(ids);
  if (unknown.length) {
    throw new CustomError(400, 'PUBLIC_ID_NOT_FOUND', {
      fa: `این شناسه‌های عمومی ثبت نشده‌اند؛ ابتدا آنها را در صفحه شناسه‌های عمومی اضافه کنید: ${unknown.join('، ')}`,
      en: `These public IDs are not registered: ${unknown.join(', ')}`,
    });
  }
  return ids;
};

/** Makes `ids` exactly the public IDs linked to the category */
const setCategoryPublicIds = async (categoryId, ids) => {
  await PublicId.updateMany({ categories: categoryId, id: { $nin: ids } }, { $pull: { categories: categoryId } });
  if (ids.length) {
    await PublicId.updateMany({ id: { $in: ids } }, { $addToSet: { categories: categoryId } });
  }
};

/** Links each category of `idsByCategory` (category id -> ID strings) to its IDs, keeping other links */
const addCategoryPublicIds = async (idsByCategory) => {
  const categoriesById = new Map();
  for (const [categoryId, ids] of idsByCategory) {
    for (const id of ids) {
      if (!categoriesById.has(id)) categoriesById.set(id, []);
      categoriesById.get(id).push(categoryId);
    }
  }
  if (!categoriesById.size) return;
  await PublicId.bulkWrite(
    [...categoriesById].map(([id, categoryIds]) => ({
      updateOne: { filter: { id }, update: { $addToSet: { categories: { $each: categoryIds } } } },
    })),
  );
};

/**
 * The category whose public IDs a product of `categoryId` uses: the category itself when it has
 * active public IDs, otherwise the nearest category above it that has. Returns
 * { _id, titleFa, inherited } (inherited: it is an ancestor), or null when none has any.
 */
const findPublicIdSource = async (categoryId) => {
  const seen = new Set();
  let current = await Category.findById(categoryId).select('titleFa parent').lean();
  let inherited = false;

  // `seen` guards against a parent loop in bad data
  while (current && !seen.has(String(current._id))) {
    seen.add(String(current._id));
    if (await PublicId.exists({ categories: current._id, isActive: true })) {
      return { _id: current._id, titleFa: current.titleFa, inherited };
    }
    if (!current.parent) return null;
    current = await Category.findById(current.parent).select('titleFa parent').lean();
    inherited = true;
  }
  return null;
};

module.exports = {
  findPublicIdSource,
  normalizePublicId,
  isPublicIdFormat,
  cleanPublicIdList,
  unknownPublicIds,
  resolvePublicIdList,
  setCategoryPublicIds,
  addCategoryPublicIds,
};
