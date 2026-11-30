const mongoose = require('mongoose');

// A buyer's basket row. It is also the stock lock: while `expiresAt` is in the future,
// `quantity` units of the variant are held for this user and other buyers can't take them.
// Expired rows stay (so the basket can show them as expired and offer to renew) until
// MongoDB's TTL monitor removes them a day later.
const LOCK_MINUTES = 15;
const KEEP_EXPIRED_SECONDS = 24 * 60 * 60;

const cartItemSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    variant: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Variant',
      required: true,
      index: true,
    },
    quantity: {
      type: Number,
      required: true,
      min: 1,
    },
    expiresAt: {
      type: Date,
      required: true,
    },
  },
  {
    versionKey: false,
    timestamps: true,
  },
);

cartItemSchema.index({ user: 1, variant: 1 }, { unique: true });
cartItemSchema.index({ variant: 1, expiresAt: 1 });
cartItemSchema.index({ expiresAt: 1 }, { expireAfterSeconds: KEEP_EXPIRED_SECONDS });

const CartItem = mongoose.models.CartItem || mongoose.model('CartItem', cartItemSchema);

CartItem.LOCK_MINUTES = LOCK_MINUTES;
CartItem.newExpiry = () => new Date(Date.now() + LOCK_MINUTES * 60 * 1000);

module.exports = CartItem;
