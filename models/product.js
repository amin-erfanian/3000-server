const mongoose = require('mongoose');

const rejectionReasonSchema = new mongoose.Schema(
  {
    property: { type: String, required: true, trim: true },
    message: { type: String, required: true, trim: true },
  },
  { _id: false },
);

const productSchema = new mongoose.Schema(
  {
    titleFa: {
      type: String,
      required: true,
    },
    titleEn: {
      type: String,
      default: '',
    },
    slug: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    description: {
      type: String,
      default: '',
    },
    code: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    // Relationships
    category: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Category',
      required: true,
      index: true,
    },
    brand: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Brand',
      index: true,
    },
    pid: {
      type: String,
      default: '',
      index: true,
    },
    // مدل کالا, e.g. "Galaxy S24 Ultra". Required for new products (checked in the seller routes)
    model: {
      type: String,
      trim: true,
      default: '',
    },
    // مبدا کالا. Labels live in the frontends: domestic = داخلی, imported = وارداتی.
    // No default, so products created before this field stay unset.
    origin: {
      type: String,
      enum: ['domestic', 'imported'],
    },
    // Values for the category's attributes. Built by the server from the category's attribute
    // definitions (see utilities/product-attributes.js): `key` and `label` come from the Attribute,
    // `value` is checked against its type: string (text, select), number, string[] (multiselect),
    // boolean, or Date. A number's unit is on the Attribute, not in the value.
    attributes: {
      type: [
        {
          key: { type: String, required: true },
          label: { type: String, required: true },
          value: { type: mongoose.Schema.Types.Mixed, required: true },
        },
      ],
      default: [],
    },
    dimensions: {
      length: { type: Number, default: 0 },
      width: { type: Number, default: 0 },
      height: { type: Number, default: 0 },
    },
    weight: {
      type: Number,
      default: 0,
    },
    // In the product's own original packaging (not the shipping box). Same units: cm and grams.
    packagedDimensions: {
      length: { type: Number, default: 0 },
      width: { type: Number, default: 0 },
      height: { type: Number, default: 0 },
    },
    packagedWeight: {
      type: Number,
      default: 0,
    },

    // Pricing. All amounts in the app are rials (no currency field); this includes offeredPrice below
    referencePrice: {
      type: Number,
      min: 0,
      default: 0,
    },

    // Seller requests to change the reference price, reviewed by admin
    referencePriceRequests: {
      type: [
        {
          seller: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Seller',
            required: true,
          },
          offeredPrice: {
            type: Number,
            min: 0,
            required: true,
          },
          createdAt: {
            type: Date,
            default: Date.now,
          },
          isWatched: {
            type: Boolean,
            default: false,
          },
        },
      ],
      default: [],
    },

    // Each entry is an image object built by services/image/processProductImage.js:
    // { id, sm, md, lg, original, width, height, alt, needsReview, order }
    // or, for images uploaded before the WebP pipeline, a plain path string
    // (seeds/migrate-product-images-webp.js converts those).
    images: {
      main: { type: mongoose.Schema.Types.Mixed, default: '' },
      gallery: { type: [mongoose.Schema.Types.Mixed], default: [] },
    },
    videos: {
      type: [
        {
          url: String,
          thumbnailUrl: String,
          title: String,
        },
      ],
      default: [],
    },

    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Seller',
    },

    rating: {
      average: {
        type: Number,
        default: 0,
        min: 0,
        max: 5,
      },
      count: {
        type: Number,
        default: 0,
      },
    },

    properties: {
      isFastShipping: {
        type: Boolean,
        default: false,
      },
      isFake: {
        type: Boolean,
        default: false,
      },
    },

    minBasketQuantity: {
      type: Number,
      default: 1,
      min: 1,
    },

    marketStatus: {
      type: String,
      enum: ['marketable', 'non-marketable', 'limited', 'pre-order'],
      default: 'marketable',
    },

    // Approval/Rejection fields
    // property is a dot path to the rejected field, e.g. titleFa or attributes.model
    rejectionReasons: {
      type: [rejectionReasonSchema],
      default: [],
    },
    rejectedAt: {
      type: Date,
    },
    rejectedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Admin',
    },

    approvalHistory: {
      type: [
        {
          action: {
            type: String,
            enum: ['approved', 'rejected'],
            required: true,
          },
          performedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Admin',
            required: true,
          },
          performedAt: {
            type: Date,
            default: Date.now,
          },
          reason: {
            type: String,
            default: '',
          },
          rejectionReasons: {
            type: [rejectionReasonSchema],
            default: [],
          },
        },
      ],
      default: [],
    },

    approvedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Admin',
    },
    approvedAt: {
      type: Date,
    },

    status: {
      type: String,
      enum: ['draft', 'pending', 'approved', 'rejected'],
      default: 'pending',
    },
  },
  {
    versionKey: false,
    timestamps: true,
  },
);

// Text search index
productSchema.index({ titleFa: 'text', titleEn: 'text', description: 'text' });

// Attribute filters on a category's product list. `attributes.value` is left out: a multiselect
// value is itself an array, and an index over it fails on some documents.
productSchema.index({ category: 1, 'attributes.key': 1 });

// Virtual for variants
productSchema.virtual('variants', {
  ref: 'Variant',
  localField: '_id',
  foreignField: 'product',
});

// Virtual for reviews
productSchema.virtual('reviews', {
  ref: 'Review',
  localField: '_id',
  foreignField: 'product',
});

const Product = mongoose.models.Product || mongoose.model('Product', productSchema);

Product.ORIGINS = ['domestic', 'imported'];
Product.MAX_MODEL_LENGTH = 100;

module.exports = Product;
