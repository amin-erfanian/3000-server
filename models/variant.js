const mongoose = require('mongoose');

const CONDITIONS = ['new', 'used', 'refurbished'];

const variantSchema = new mongoose.Schema(
  {
    // Relationships
    product: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Product',
      required: true,
      index: true,
    },
    seller: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Seller',
      required: true,
      index: true,
    },
    color: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Color',
    },
    warranty: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Warranty',
    },

    // وضعیت کالا: the state of this seller's item. Labels live in the frontends:
    // new = نو, used = کارکرده, refurbished = بازسازی‌شده
    condition: {
      type: String,
      enum: CONDITIONS,
      default: 'new',
    },
    // تاریخ انقضا of this seller's stock, for goods that expire; null when it doesn't apply
    expiry: {
      type: Date,
      default: null,
    },

    barcode: {
      type: String,
      default: '',
    },

    sellerVariantId: {
      type: String,
      default: '',
    },

    // شناسه تنوع: "stv-" + number, set once on create and never changed.
    // Counts up per product (see utilities/generate-variant-code.js); not unique across products.
    code: {
      type: String,
      default: '',
      index: true,
    },

    // Pricing, in rials like every amount in the app
    price: {
      type: Number,
      required: true,
      min: 0,
    },
    discountPercent: {
      type: Number,
      default: 0,
      min: 0,
      max: 100,
    },
    originalPrice: {
      type: Number,
      default: null,
    },

    // Stock
    stock: {
      type: Number,
      required: true,
      min: 0,
    },
    orderLimit: {
      type: Number,
      required: true,
      min: 1,
    },
    // Bumped on every basket lock change for this variant (see services/cart.service.js),
    // so concurrent buyers can't lock more than `stock` between them
    lockVersion: {
      type: Number,
      default: 0,
    },

    // Shipping
    leadTime: {
      type: Number,
      default: 0,
    },

    shipmentMethods: {
      shipMarket: {
        type: Boolean,
        default: false,
      },
      shipSeller: {
        type: Boolean,
        default: false,
      },
      threeHour: {
        type: Boolean,
        default: false,
      },
      warehouseDelivery: {
        type: String,
        enum: ['1day', '2day', null],
        default: null,
      },
      buyerDelivery: {
        type: String,
        enum: ['sameDay', '1day', '2day', null],
        default: null,
      },
      timeRange: {
        type: String,
        enum: ['2hour', '3hour', '6hour', '9hour', '12hour', null],
        default: null,
      },
    },
  },
  {
    versionKey: false,
    timestamps: true,
  },
);

variantSchema.index({ product: 1, seller: 1 });

variantSchema.virtual('inStock').get(function () {
  return this.stock > 0;
});

const Variant = mongoose.models.Variant || mongoose.model('Variant', variantSchema);

Variant.CONDITIONS = CONDITIONS;

module.exports = Variant;
