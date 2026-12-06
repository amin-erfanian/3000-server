const mongoose = require('mongoose');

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
      // refunded: the seller cancelled after payment
      status: { type: String, enum: ['pending', 'paid', 'failed', 'refunded'], default: 'pending' },
      // SEP's trace number (شماره پیگیری)
      reference: { type: String, default: '' },
      paidAt: { type: Date },
    },

    status: {
      type: String,
      enum: ['pending-payment', 'paid', 'processing', 'shipped', 'delivered', 'cancelled'],
      default: 'pending-payment',
      index: true,
    },
    statusHistory: {
      type: [
        {
          status: { type: String, required: true },
          at: { type: Date, default: Date.now },
          by: { type: String, enum: ['buyer', 'seller', 'system'], required: true },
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

Order.STATUSES = ['pending-payment', 'paid', 'processing', 'shipped', 'delivered', 'cancelled'];

// Status changes a seller may make: paid → processing → shipped → delivered,
// and cancel before the parcel is shipped
Order.SELLER_TRANSITIONS = {
  paid: ['processing', 'cancelled'],
  processing: ['shipped', 'cancelled'],
  shipped: ['delivered'],
};

module.exports = Order;
