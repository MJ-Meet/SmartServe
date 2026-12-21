import { evictTableGuestSockets } from '../sockets/index.js';

export const listRestaurantTables = async (supabase, restaurantId) => {
  const { data, error } = await supabase.rpc('list_restaurant_tables', {
    p_restaurant_id: restaurantId,
  });
  if (error) throw error;
  return data;
};

export const createRestaurantTable = async (supabase, restaurantId, payload) => {
  const { data, error } = await supabase.rpc('create_restaurant_table', {
    p_restaurant_id: restaurantId,
    p_table_number: payload.tableNumber,
    p_display_name: payload.displayName,
    p_seating_capacity: payload.seatingCapacity,
  });
  if (error) throw error;
  return data;
};

export const updateRestaurantTable = async (supabase, restaurantId, tableId, payload) => {
  const { data, error } = await supabase.rpc('update_restaurant_table', {
    p_restaurant_id: restaurantId,
    p_table_id: tableId,
    p_expected_version: payload.version,
    p_table_number: payload.tableNumber,
    p_display_name: payload.displayName,
    p_seating_capacity: payload.seatingCapacity,
  });
  if (error) throw error;
  return data;
};

export const setRestaurantTableActive = async (supabase, restaurantId, tableId, payload) => {
  const { data, error } = await supabase.rpc('set_restaurant_table_active', {
    p_restaurant_id: restaurantId,
    p_table_id: tableId,
    p_expected_version: payload.version,
    p_is_active: payload.isActive,
  });
  if (error) throw error;
  if (payload.isActive === false) {
    evictTableGuestSockets(restaurantId, tableId, 'TABLE_INACTIVE');
  }
  return data;
};

export const regenerateTableQrToken = async (supabase, restaurantId, tableId, payload) => {
  const { data, error } = await supabase.rpc('regenerate_table_qr_token', {
    p_restaurant_id: restaurantId,
    p_table_id: tableId,
    p_expected_version: payload.version,
  });
  if (error) throw error;
  evictTableGuestSockets(restaurantId, tableId, 'TABLE_QR_ROTATED');
  return data;
};
