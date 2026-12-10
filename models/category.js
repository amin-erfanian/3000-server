const mongoose = require('mongoose');

const TYPES = ['parent', 'final', 'display', 'collection'];

const categorySchema = new mongoose.Schema(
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
    parent: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Category',
      default: null,
    },
    // parent: groups children; final: products are listed here;
    // display: menu shortcut to another category; collection: products picked by a rule, not listed here
    type: {
      type: String,
      enum: TYPES,
      default: 'final',
    },
    // Position among siblings, ascending
    order: {
      type: Number,
      default: 0,
    },
    image: {
      type: String,
      default: '',
    },
    returnReasonAlert: {
      type: String,
      default: '',
    },
    commission: {
      type: Number,
      default: 0,
    },
    publicIds: {
      type: [
        {
          _id: false,
          id: {
            type: String,
            required: true,
          },
          description: {
            type: String,
            default: '',
          },
        },
      ],
      default: [],
    },
    attributes: {
      type: [
        {
          type: mongoose.Schema.Types.ObjectId,
          ref: 'Attribute',
        },
      ],
      default: [],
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

// Index for faster parent lookups, in display order
categorySchema.index({ parent: 1, order: 1 });

// Virtual for children
categorySchema.virtual('children', {
  ref: 'Category',
  localField: '_id',
  foreignField: 'parent',
});

// Method to get full breadcrumb path (root → ... → current)
categorySchema.methods.getBreadcrumb = async function () {
  const breadcrumb = [this];
  let current = this;

  while (current.parent) {
    current = await mongoose.model('Category').findById(current.parent);
    if (current) {
      breadcrumb.unshift(current);
    } else {
      break;
    }
  }

  return breadcrumb;
};

const Category = mongoose.model('Category', categorySchema);

Category.TYPES = TYPES;

module.exports = Category;
