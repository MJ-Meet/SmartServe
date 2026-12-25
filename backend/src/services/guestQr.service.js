import { createGuestGatewayClient } from '../config/supabase.js';
import { createGuestMenuImageUrls } from './menuMedia.service.js';
import {
  emitOrderCreated,
  emitPaymentUpdated,
  emitReviewSubmitted,
  emitServiceRequestCreated,
} from '../sockets/index.js';

const hydrateGuestMenuImages = async (menuPayload) => {
  const restaurantId = menuPayload?.restaurant?.id;
  const categories = Array.isArray(menuPayload?.categories) ? menuPayload.categories : [];
  if (!restaurantId || categories.length === 0) return menuPayload;

  const paths = [];
  for (const cat of categories) {
    for (const item of cat.items || []) {
      if (item.imageStoragePath) paths.push(item.imageStoragePath);
    }
  }

  const signedMap =
    paths.length > 0 ? await createGuestMenuImageUrls(paths, { restaurantId }) : new Map();

  return {
    ...menuPayload,
    categories: categories.map((cat) => ({
      ...cat,
      items: (cat.items || []).map(({ imageStoragePath, ...rest }) => ({
        ...rest,
        imageUrl: imageStoragePath ? signedMap.get(imageStoragePath) || null : null,
      })),
    })),
  };
};

export const resolveQrAndOpenSession = async (qrToken) => {
  const gateway = createGuestGatewayClient();
  const { data, error } = await gateway.rpc('guest_resolve_qr_and_open_session', {
    p_qr_token: qrToken,
  });
  if (error) throw error;
  return hydrateGuestMenuImages(data);
};

export const getGuestSessionMenu = async (sessionToken) => {
  const gateway = createGuestGatewayClient();
  const { data, error } = await gateway.rpc('guest_get_session_menu', {
    p_session_token: sessionToken,
  });
  if (error) throw error;
  return hydrateGuestMenuImages(data);
};

export const placeGuestOrder = async (sessionToken, { idempotencyKey, items, customerNotes }) => {
  const gateway = createGuestGatewayClient();
  const { data, error } = await gateway.rpc('guest_place_order', {
    p_session_token: sessionToken,
    p_idempotency_key: idempotencyKey,
    p_items: items,
    p_customer_notes: customerNotes,
  });
  if (error) throw error;

  if (data?.order && data.replayed !== true) {
    emitOrderCreated(data.order.restaurantId, data.order);
  }
  return data;
};

export const listGuestSessionOrders = async (sessionToken) => {
  const gateway = createGuestGatewayClient();
  const { data, error } = await gateway.rpc('guest_list_session_orders', {
    p_session_token: sessionToken,
  });
  if (error) throw error;
  return data;
};

export const createGuestServiceRequest = async (sessionToken, { requestType, customMessage }) => {
  const gateway = createGuestGatewayClient();
  const { data, error } = await gateway.rpc('guest_create_service_request', {
    p_session_token: sessionToken,
    p_request_type: requestType,
    p_custom_message: customMessage,
  });
  if (error) throw error;

  if (data?.serviceRequest) {
    emitServiceRequestCreated(data.serviceRequest.restaurantId, data.serviceRequest);
  }
  return data;
};

export const listGuestSessionServiceRequests = async (sessionToken) => {
  const gateway = createGuestGatewayClient();
  const { data, error } = await gateway.rpc('guest_list_session_service_requests', {
    p_session_token: sessionToken,
  });
  if (error) throw error;
  return data;
};

export const getGuestSessionBills = async (sessionToken) => {
  const gateway = createGuestGatewayClient();
  const { data, error } = await gateway.rpc('guest_get_session_bills', {
    p_session_token: sessionToken,
  });
  if (error) throw error;
  return data;
};

export const processPaymentWebhookEvent = async ({
  provider,
  providerEventId,
  providerReference,
  status,
  amount,
  currency,
  failureReason,
}) => {
  const gateway = createGuestGatewayClient();
  const { data, error } = await gateway.rpc('process_payment_webhook_event', {
    p_provider: provider,
    p_provider_event_id: providerEventId,
    p_provider_reference: providerReference,
    p_status: status,
    p_amount: amount,
    p_currency: currency,
    p_failure_reason: failureReason,
  });
  if (error) throw error;

  if (data?.bill && data.replayed !== true && data.bill.restaurantId) {
    emitPaymentUpdated(data.bill.restaurantId, {
      bill: data.bill,
      payment: data.payment || null,
    });
  }
  return data;
};

export const getGuestSessionReviews = async (sessionToken) => {
  const gateway = createGuestGatewayClient();
  const { data, error } = await gateway.rpc('guest_get_session_reviews', {
    p_session_token: sessionToken,
  });
  if (error) throw error;
  return data;
};

export const submitGuestOrderReview = async (
  sessionToken,
  {
    orderId,
    idempotencyKey,
    overallRating,
    foodRating,
    serviceRating,
    valueRating,
    reviewTitle,
    reviewText,
  }
) => {
  const gateway = createGuestGatewayClient();
  const { data, error } = await gateway.rpc('guest_submit_order_review', {
    p_session_token: sessionToken,
    p_order_id: orderId,
    p_idempotency_key: idempotencyKey,
    p_overall_rating: overallRating,
    p_food_rating: foodRating,
    p_service_rating: serviceRating,
    p_value_rating: valueRating,
    p_review_title: reviewTitle,
    p_review_text: reviewText,
  });
  if (error) throw error;

  if (data?.review && data.replayed !== true && data.review.restaurantId) {
    emitReviewSubmitted(data.review.restaurantId, data.review);
  }
  return data;
};
