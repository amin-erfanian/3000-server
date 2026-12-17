const mongoose = require('mongoose');

// One entry of an InfoBank. Its title is the option value products store, so it is unique
// within the bank; the other values sit in `data`, keyed by the bank's field keys.
const infoBankItemSchema = new mongoose.Schema(
  {
    bank: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'InfoBank',
      required: true,
    },
    code: {
      type: String,
      required: true,
      trim: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
    },
    // { [field key]: string | string[] | null }
    data: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    // Position in the imported list, for the admin table
    order: {
      type: Number,
      default: 0,
    },
  },
  {
    versionKey: false,
    timestamps: true,
    minimize: false,
  },
);

infoBankItemSchema.index({ bank: 1, code: 1 }, { unique: true });
infoBankItemSchema.index({ bank: 1, title: 1 }, { unique: true });
infoBankItemSchema.index({ bank: 1, order: 1 });

module.exports = mongoose.model('InfoBankItem', infoBankItemSchema);
