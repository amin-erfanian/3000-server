const mongoose = require('mongoose');

// Kinds of extra field an item can have: one text value, or a list of texts
const FIELD_TYPES = ['text', 'list'];

// بانک اطلاعات: a reference list (countries, processors, vehicles, ...) that select and
// multiselect attributes take their options from. The items are InfoBankItem documents;
// an attribute linked to a bank (Attribute.bank) has the titles of its active items as options.
const fieldSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, trim: true },
    label: { type: String, required: true, trim: true },
    type: { type: String, enum: FIELD_TYPES, default: 'text' },
  },
  { _id: false },
);

const infoBankSchema = new mongoose.Schema(
  {
    // Matches the list name in an imported file, e.g. countries
    key: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
    },
    description: {
      type: String,
      trim: true,
      default: '',
    },
    // The item fields besides code and title, in display order
    fields: {
      type: [fieldSchema],
      default: [],
    },
  },
  {
    versionKey: false,
    timestamps: true,
  },
);

const InfoBank = mongoose.model('InfoBank', infoBankSchema);

InfoBank.FIELD_TYPES = FIELD_TYPES;

module.exports = InfoBank;
