const mongoose = require('mongoose');

const sellerSchema = new mongoose.Schema(
  {
    phone: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      index: true,
    },
    password: {
      type: String,
      default: null, // set later via reset-password
    },
    code: {
      type: String,
      unique: true,
      required: true,
      sparse: true,
      index: true,
    },
    type: {
      type: String,
      default: 'unknown',
      enum: ['real', 'legal', 'unknown'],
    },
    nationalId: {
      type: String,
      unique: true,
      sparse: true,
      index: true,
    },
    title: {
      type: String,
      default: '',
    },
    slug: {
      type: String,
      unique: true,
      sparse: true,
    },
    description: {
      type: String,
      default: '',
    },
    logo: {
      type: String,
      default: '',
    },
    email: {
      type: String,
      default: '',
      trim: true,
      lowercase: true,
    },
    address: {
      province: { type: String, default: '', trim: true },
      city: { type: String, default: '', trim: true },
      street: { type: String, default: '', trim: true },
      postalCode: { type: String, default: '', trim: true },
    },
    rating: {
      score: { type: Number, default: 0, min: 0, max: 5 },
      count: { type: Number, default: 0 },
    },
    status: {
      type: String,
      enum: ['pending', 'active', 'suspended', 'rejected'],
      default: 'pending',
    },
    isVerified: {
      type: Boolean,
      default: false,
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

// Everything a seller has to fill in before they can use the panel
sellerSchema.methods.isRegistrationComplete = function () {
  const { province, city, street, postalCode } = this.address ?? {};
  return Boolean(
    this.type !== 'unknown' &&
      this.nationalId &&
      this.title &&
      this.email &&
      province &&
      city &&
      street &&
      postalCode,
  );
};

// The logged-in seller's own data, as sent to the seller panel
sellerSchema.methods.toProfile = function () {
  const { password, ...profile } = this.toObject();
  return { ...profile, isRegistrationComplete: this.isRegistrationComplete() };
};

const Seller = mongoose.model('Seller', sellerSchema);

// Seller fields that anyone may see, e.g. buyers looking at a variant
Seller.PUBLIC_FIELDS = 'title slug rating logo address.city address.province';
// Seller fields for admin views
Seller.ADMIN_FIELDS = 'title phone code nationalId type logo email address';

module.exports = Seller;
