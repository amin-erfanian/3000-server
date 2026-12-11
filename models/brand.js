const mongoose = require('mongoose');

const brandSchema = new mongoose.Schema(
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
    categories: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Category',
        index: true,
      },
    ],
    sellers: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Seller',
        index: true,
      },
    ],
    logo: {
      type: String,
      default: '',
    },
    isActive: {
      type: Boolean,
      default: true,
    },

    // Approval/Rejection fields
    rejectionReason: {
      propertyKeys: {
        type: [String],
        default: [],
      },
      message: {
        type: String,
        default: '',
      },
      rejectedAt: {
        type: Date,
      },
      rejectedBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Admin',
      },
    },

    rejectionIssues: {
      type: [
        {
          field: String,
          message: String,
        },
      ],
      default: [],
    },

    status: {
      type: String,
      enum: ['draft', 'pending', 'approved', 'rejected'],
      default: 'pending',
    },

    // Seller requests to list an approved brand under another (final) category.
    // The category joins `categories` only after an admin approves the request.
    categoryRequests: [
      new mongoose.Schema(
        {
          category: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Category',
            required: true,
          },
          // Every seller who asked for this category while the request was pending
          sellers: [
            {
              type: mongoose.Schema.Types.ObjectId,
              ref: 'Seller',
            },
          ],
          status: {
            type: String,
            enum: ['pending', 'approved', 'rejected'],
            default: 'pending',
          },
          rejectionReason: {
            type: String,
            default: '',
          },
          reviewedAt: {
            type: Date,
          },
          reviewedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'Admin',
          },
        },
        { timestamps: true },
      ),
    ],
  },
  {
    versionKey: false,
    timestamps: true,
  },
);

brandSchema.index({ categories: 1, isActive: 1 });
brandSchema.index({ 'categoryRequests.status': 1 });

const Brand = mongoose.model('Brand', brandSchema);
module.exports = Brand;
