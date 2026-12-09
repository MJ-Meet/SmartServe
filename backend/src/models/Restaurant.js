import mongoose from 'mongoose';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const normalizeSlug = (value) => {
  if (typeof value !== 'string') {
    return value;
  }

  return value
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-');
};

const restaurantSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, 'Restaurant name is required'],
      trim: true,
    },
    slug: {
      type: String,
      required: [true, 'Restaurant slug is required'],
      unique: true,
      lowercase: true,
      trim: true,
      set: normalizeSlug,
      match: [
        SLUG_REGEX,
        'Restaurant slug may only contain lowercase letters, numbers, and hyphens',
      ],
    },
    description: {
      type: String,
      trim: true,
    },
    contact: {
      email: {
        type: String,
        lowercase: true,
        trim: true,
        validate: {
          validator: (value) => !value || EMAIL_REGEX.test(value),
          message: 'Please provide a valid contact email address',
        },
      },
      phone: {
        type: String,
        trim: true,
      },
    },
    address: {
      line1: {
        type: String,
        trim: true,
      },
      city: {
        type: String,
        trim: true,
      },
      state: {
        type: String,
        trim: true,
      },
      postalCode: {
        type: String,
        trim: true,
      },
      country: {
        type: String,
        trim: true,
      },
    },
    currency: {
      type: String,
      default: 'INR',
      uppercase: true,
      trim: true,
    },
    timezone: {
      type: String,
      default: 'Asia/Kolkata',
      trim: true,
    },
    taxRatePercent: {
      type: Number,
      default: 0,
      min: [0, 'Tax rate cannot be negative'],
    },
    isActive: {
      type: Boolean,
      default: true,
    },
  },
  {
    timestamps: true,
  }
);

export const Restaurant =
  mongoose.models.Restaurant || mongoose.model('Restaurant', restaurantSchema);

export default Restaurant;
