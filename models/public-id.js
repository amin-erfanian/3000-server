// A public ID (شناسه عمومی) is official tax data with its own fields (VAT, taxable, type),
// not a property of a category. It must be looked up directly by its ID (products, invoices,
// checkout), updated in one place when tax rules change, and it can belong to more than one
// category. Embedding it in categories would duplicate it, make lookups slow, and bloat
// category documents (some categories have ~200 IDs).

const mongoose = require('mongoose');

const TYPES = ['domestic', 'imported']; // same values as Product.origin

const publicIdSchema = new mongoose.Schema(
  {
    // ID: the 13-digit شناسه عمومی, kept as a string
    id: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    // DescriptionOfID
    description: {
      type: String,
      default: '',
    },
    // Vat: percent, e.g. 10 or 0
    vat: {
      type: Number,
      default: 0,
      min: 0,
    },
    // Taxable: مشمول → true, معاف → false
    taxable: {
      type: Boolean,
      default: true,
    },
    // Type: شناسه عمومی تولید داخل → domestic, شناسه عمومی وارداتی → imported
    type: {
      type: String,
      enum: TYPES,
      required: true,
    },
    // Categories that may use this ID (many-to-many, kept on this side like Brand.categories)
    categories: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Category',
      },
    ],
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

// Seller form: IDs of a category, filtered by the product's origin
publicIdSchema.index({ categories: 1, type: 1, isActive: 1 });

const PublicId = mongoose.model('PublicId', publicIdSchema);

PublicId.TYPES = TYPES;

module.exports = PublicId;
