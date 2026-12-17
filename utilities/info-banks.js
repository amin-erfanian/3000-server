// بانک اطلاعات: keeps the options of attributes linked to a bank equal to the titles of the
// bank's active items, and the item values the admin sends in the shape of the bank's fields.
const Attribute = require('../models/attribute');
const InfoBankItem = require('../models/info-bank-item');
const Product = require('../models/product');

const collator = new Intl.Collator('fa', { numeric: true, sensitivity: 'base' });

/** Titles of the bank's active items, sorted, as attribute options */
const bankOptions = async (bankId) => {
  const items = await InfoBankItem.find({ bank: bankId, isActive: true }).select('title').lean();
  return items.map((item) => item.title).sort(collator.compare);
};

/** Sets the options of every attribute linked to these banks from the banks' items */
const syncBankOptions = async (...bankIds) => {
  for (const bankId of new Set(bankIds.filter(Boolean).map(String))) {
    await Attribute.updateMany({ bank: bankId }, { $set: { options: await bankOptions(bankId) } });
  }
};

/**
 * Products store an option's text, so renaming an item renames the value in the products whose
 * attributes are linked to the bank: a select's value, or the entry in a multiselect's list.
 */
const renameOptionInProducts = async (bankId, from, to) => {
  if (!from || from === to) return;
  const attributes = await Attribute.find({ bank: bankId }).select('key type').lean();
  const keysOf = (type) => attributes.filter((attribute) => attribute.type === type).map((attribute) => attribute.key);

  const selectKeys = keysOf('select');
  if (selectKeys.length) {
    await Product.updateMany(
      { attributes: { $elemMatch: { key: { $in: selectKeys }, value: from } } },
      { $set: { 'attributes.$[link].value': to } },
      { arrayFilters: [{ 'link.key': { $in: selectKeys }, 'link.value': from }] },
    );
  }

  const multiKeys = keysOf('multiselect');
  if (multiKeys.length) {
    await Product.updateMany(
      { attributes: { $elemMatch: { key: { $in: multiKeys }, value: from } } },
      { $set: { 'attributes.$[link].value.$[option]': to } },
      { arrayFilters: [{ 'link.key': { $in: multiKeys }, 'link.value': from }, { option: from }] },
    );
  }
};

// A list field takes an array or one text with values separated by commas (, or ،)
const cleanFieldValue = (field, value) => {
  if (field.type === 'list') {
    const list = Array.isArray(value) ? value : String(value ?? '').split(/[,،]/);
    return [...new Set(list.map((item) => String(item ?? '').trim()).filter(Boolean))];
  }
  return value === undefined || value === null ? '' : String(value).trim();
};

/** An item's `data` with one value per field of the bank; keys the bank doesn't have are dropped */
const cleanItemData = (fields, data) =>
  Object.fromEntries(fields.map((field) => [field.key, cleanFieldValue(field, data?.[field.key])]));

module.exports = {
  bankOptions,
  syncBankOptions,
  renameOptionInProducts,
  cleanItemData,
};
