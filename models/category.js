const mongoose = require('mongoose');

const TYPES = ['parent', 'final', 'display', 'collection'];

const categoryAttributeSchema = new mongoose.Schema(
  {
    attribute: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Attribute',
      required: true,
    },
    required: {
      type: Boolean,
      default: false,
    },
    filterable: {
      type: Boolean,
      default: false,
    },
    isMain: {
      type: Boolean,
      default: false,
    },
    order: {
      type: Number,
      default: 0,
    },
  },
  { _id: false },
);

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
    type: {
      type: String,
      enum: TYPES,
      default: 'final',
    },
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
    // Public IDs (شناسه عمومی) are linked on the other side: PublicId.categories
    attributes: {
      type: [categoryAttributeSchema],
      default: [],
    },
    headers: {
      type: [String],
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

// Which categories use an attribute (checked before editing or deactivating it)
categorySchema.index({ 'attributes.attribute': 1 });

// Categories saved before `type` existed have none; they count as final
categorySchema.pre('validate', function () {
  if (this.attributes.length > 0 && (this.type ?? 'final') !== 'final') {
    this.invalidate('attributes', 'Only final categories can have attributes.');
  }
});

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
