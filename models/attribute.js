const mongoose = require('mongoose');

// Mapped from the attributes Excel: متنی، عددی، انتخابی، چندانتخابی، بله/خیر، تاریخ
const TYPES = ['text', 'number', 'select', 'multiselect', 'boolean', 'date'];
// Types a category may mark as filterable; free text and dates make poor filters
const FILTERABLE_TYPES = ['number', 'select', 'multiselect', 'boolean'];
// Types whose values must be one of `options`
const OPTION_TYPES = ['select', 'multiselect'];

// What an attribute is. How it behaves in a category (required, filterable, main spec,
// order) is set on the category's link to it: see Category.attributes.
const attributeSchema = new mongoose.Schema(
  {
    key: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    // «شناسه ویژگی» in the Excel, e.g. AT0004. Free text, may be empty, not checked for duplicates
    code: {
      type: String,
      trim: true,
      default: '',
    },
    // Groups attributes in the seller form and on the product page; groups are ordered per
    // category by Category.headers
    header: {
      type: String,
      index: true,
      required: false,
      default: '',
    },
    label: {
      type: String,
      required: true,
    },
    type: {
      type: String,
      enum: TYPES,
      required: true,
    },
    options: {
      type: [String],
      default: [],
    },
    bank: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'InfoBank',
      default: null,
      index: true,
    },
    unit: {
      type: String,
      trim: true,
      default: '',
    },
    placeholder: {
      type: String,
      default: '',
    },
    showToBuyer: {
      type: Boolean,
      default: true,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
  },
  {
    versionKey: false,
    timestamps: true,
  },
);

const Attribute = mongoose.model('Attribute', attributeSchema);

Attribute.TYPES = TYPES;
Attribute.FILTERABLE_TYPES = FILTERABLE_TYPES;
Attribute.OPTION_TYPES = OPTION_TYPES;

module.exports = Attribute;
