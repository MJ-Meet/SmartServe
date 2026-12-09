import mongoose from 'mongoose';

/**
 * Shared Mongoose plugin enforcing multi-restaurant tenancy fields and indexing.
 * Apply to tenant-scoped models (menus, tables, orders, staff, inventory, etc.)
 * in upcoming phases so every query can be safely isolated by restaurantId.
 */
export const multiTenantPlugin = (schema) => {
  schema.add({
    restaurantId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Restaurant',
      required: true,
      index: true,
    },
  });

  schema.set('timestamps', true);
  schema.set('toJSON', {
    virtuals: true,
    versionKey: false,
    transform(_doc, ret) {
      ret.id = ret._id;
      delete ret._id;
      return ret;
    },
  });
};
