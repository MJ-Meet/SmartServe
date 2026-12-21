import { emitOrderUpdated } from '../sockets/index.js';

export const listRestaurantOrders = async (supabase, restaurantId, statusFilter = null) => {
  const { data, error } = await supabase.rpc('list_restaurant_orders', {
    p_restaurant_id: restaurantId,
    p_status_filter: Array.isArray(statusFilter) && statusFilter.length > 0 ? statusFilter : null,
  });
  if (error) throw error;
  return data;
};

export const transitionOrderStatus = async (supabase, restaurantId, orderId, payload) => {
  const { data, error } = await supabase.rpc('transition_order_status', {
    p_restaurant_id: restaurantId,
    p_order_id: orderId,
    p_expected_version: payload.version,
    p_new_status: payload.status,
    p_note: payload.note,
  });
  if (error) throw error;

  if (data?.order) {
    emitOrderUpdated(restaurantId, data.order);
  }
  return data;
};
