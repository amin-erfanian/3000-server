const mongoose = require('mongoose');

// An order is created once the payment succeeds, then moves through these in order:
// registered (ثبت شده) → ready-to-collect (آماده برای جمع آوری, set by the seller) →
// collected (جمع آوری شده و آماده ارسال) → shipped (ارسال شده) → delivered (تحویل شده)
const STATUSES = ['registered', 'ready-to-collect', 'collected', 'shipped', 'delivered'];

// One order per seller. A checkout with items from several sellers creates several
// orders that share the same `checkoutId`.
// Item fields are copied at purchase time so later edits to the product or variant don't change the order.
const orderItemSchema = new mongoose.Schema(
  {
    variant: { type: mongoose.Schema.Types.ObjectId, ref: 'Variant', required: true },
    product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    variantCode: { type: String, default: '' },
    titleFa: { type: String, default: '' },
    titleEn: { type: String, default: '' },
    slug: { type: String, default: '' },
    image: { type: String, default: '' },
    color: {
      title: { type: String, default: '' },
      hexCode: { type: String, default: '' },
    },
    warranty: { type: String, default: '' },
    // Tax data at purchase time, kept like the price so a later change doesn't alter the order.
    // Stored only; no amount uses it yet. vat and taxable are null when the product's ID is a
    // private one, which has no PublicId
    pid: { type: String, default: '' },
    vat: { type: Number, default: null },
    taxable: { type: Boolean, default: null },
    // Price of one item (not a currency unit); all amounts are in rials
    unitPrice: { type: Number, required: true, min: 0 },
    // Price before the seller's discount, equal to unitPrice when there is none
    unitOriginalPrice: { type: Number, required: true, min: 0 },
    quantity: { type: Number, required: true, min: 1 },
    totalPrice: { type: Number, required: true, min: 0 },
  },
  { _id: false },
);

const orderSchema = new mongoose.Schema(
  {
    code: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    checkoutId: {
      type: String,
      required: true,
      index: true,
    },
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    seller: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Seller',
      required: true,
      index: true,
    },
    items: {
      type: [orderItemSchema],
      validate: (items) => items.length > 0,
    },
    itemsCount: { type: Number, required: true, min: 1 },
    // Sum of original prices; subtotal - discount = totalPrice
    subtotal: { type: Number, required: true, min: 0 },
    discount: { type: Number, default: 0, min: 0 },
    totalPrice: { type: Number, required: true, min: 0 },

    payment: {
      // sep: paid through the Saman gateway; simulated: orders placed before the gateway existed
      method: { type: String, enum: ['sep', 'simulated'], default: 'sep' },
      status: { type: String, enum: ['pending', 'paid', 'failed', 'refunded'], default: 'pending' },
      // SEP's trace number (شماره پیگیری)
      reference: { type: String, default: '' },
      paidAt: { type: Date },
    },

    status: {
      type: String,
      enum: STATUSES,
      default: 'registered',
      index: true,
    },
    statusHistory: {
      type: [
        {
          // No enum: older entries keep the statuses used before the current flow
          status: { type: String, required: true },
          at: { type: Date, default: Date.now },
          by: { type: String, enum: ['buyer', 'seller', 'admin', 'system'], required: true },
        },
      ],
      default: [],
    },

    // When the seller first saw the order in the panel; null = new (counted on the header bell)
    seenBySellerAt: {
      type: Date,
      default: null,
    },
  },
  {
    versionKey: false,
    timestamps: true,
  },
);

orderSchema.index({ user: 1, createdAt: -1 });
orderSchema.index({ seller: 1, createdAt: -1 });
orderSchema.index({ seller: 1, seenBySellerAt: 1 });

const Order = mongoose.models.Order || mongoose.model('Order', orderSchema);

Order.STATUSES = STATUSES;

// The seller only marks a registered order as ready; the parent organization collects it
Order.SELLER_TRANSITIONS = {
  registered: ['ready-to-collect'],
};

// Every later step is recorded in the admin panel
Order.ADMIN_TRANSITIONS = {
  'ready-to-collect': ['collected'],
  collected: ['shipped'],
  shipped: ['delivered'],
};

module.exports = Order;
