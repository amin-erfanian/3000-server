// بانک اطلاعات: gives the attributes linked to a bank the titles of the bank's active items as their
// options, and keeps the item values the admin sends in the shape of the bank's fields.
const Attribute = require('../models/attribute');
const InfoBankItem = require('../models/info-bank-item');
const Product = require('../models/product');

const collator = new Intl.Collator('fa', { numeric: true, sensitivity: 'base' });

const bankIdOf = (attribute) => attribute?.bank?._id ?? attribute?.bank;

/**
 * Sets the options of the select / multiselect attributes linked to a bank to the titles of the
 * bank's active items, sorted, in place; attributes without a bank keep their own options.
 * Takes plain attribute objects (`bank` populated or an id) and returns them.
 * A bank-linked attribute stores no options of its own: they are read from the bank on every request.
 */
const fillBankOptions = async (attributes = []) => {
  const linked = attributes.filter(
    (attribute) => attribute && Attribute.OPTION_TYPES.includes(attribute.type) && bankIdOf(attribute),
  );
  if (!linked.length) return attributes;

  const bankIds = [...new Set(linked.map((attribute) => String(bankIdOf(attribute))))];
  const items = await InfoBankItem.find({ bank: { $in: bankIds }, isActive: true }).select('bank title').lean();

  const titlesByBank = new Map(bankIds.map((id) => [id, []]));
  for (const item of items) titlesByBank.get(String(item.bank)).push(item.title);
  for (const titles of titlesByBank.values()) titles.sort(collator.compare);

  for (const attribute of linked) attribute.options = titlesByBank.get(String(bankIdOf(attribute)));
  return attributes;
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
  fillBankOptions,
  renameOptionInProducts,
  cleanItemData,
};
