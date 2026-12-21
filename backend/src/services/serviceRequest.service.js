import { emitServiceRequestUpdated } from '../sockets/index.js';

export const listRestaurantServiceRequests = async (
  supabase,
  restaurantId,
  includeClosed = false
) => {
  const { data, error } = await supabase.rpc('list_restaurant_service_requests', {
    p_restaurant_id: restaurantId,
    p_include_closed: Boolean(includeClosed),
  });
  if (error) throw error;
  return data;
};

export const updateServiceRequestStatus = async (supabase, restaurantId, requestId, payload) => {
  const { data, error } = await supabase.rpc('update_service_request_status', {
    p_restaurant_id: restaurantId,
    p_request_id: requestId,
    p_expected_version: payload.version,
    p_new_status: payload.status,
    p_assign_to_user_id: payload.assignToUserId,
    p_note: payload.note,
  });
  if (error) throw error;

  if (data?.serviceRequest) {
    emitServiceRequestUpdated(restaurantId, data.serviceRequest);
  }
  return data;
};
