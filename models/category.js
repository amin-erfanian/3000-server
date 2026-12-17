const mongoose = require('mongoose');

const TYPES = ['parent', 'final', 'display', 'collection'];

// An attribute as used in one category: the Excel sets these per category
const categoryAttributeSchema = new mongoose.Schema(
  {
    attribute: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Attribute',
      required: true,
    },
    // «اجباری بودن»: a product can't be saved without a value
    required: {
      type: Boolean,
      default: false,
    },
    // «قابل فیلتر»: offered as a filter on the category's product list.
    // Only for Attribute.FILTERABLE_TYPES (checked by the admin routes)
    filterable: {
      type: Boolean,
      default: false,
    },
    // «مشخصات اصلی»: shown in the key-specs summary on the product page
    isMain: {
      type: Boolean,
      default: false,
    },
    // «ترتیب»: position inside its header group, ascending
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
    // The attributes products of this category have, with how each behaves here.
    // Only final categories have attributes (products are only listed in final categories).
    // Duplicates are not checked here: the admin panel keeps each attribute once.
    attributes: {
      type: [categoryAttributeSchema],
      default: [],
    },
    // Display order of attribute groups (Attribute.header). Attributes are sorted by this list
    // first, then by their own `order` inside a group; headers missing here come last.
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
