import {
  emitBillCreated,
  emitBillUpdated,
  emitPaymentUpdated,
} from '../sockets/index.js';

export const listUnbilledSessions = async (userSupabase, restaurantId) => {
  const { data, error } = await userSupabase.rpc('list_unbilled_sessions', {
    p_restaurant_id: restaurantId,
  });
  if (error) throw error;
  return data;
};

export const generateSessionBill = async (
  userSupabase,
  restaurantId,
  { sessionId, idempotencyKey, discountAmount, discountReason, serviceChargePercent }
) => {
  const { data, error } = await userSupabase.rpc('generate_session_bill', {
    p_restaurant_id: restaurantId,
    p_session_id: sessionId,
    p_idempotency_key: idempotencyKey,
    p_discount_amount: discountAmount,
    p_discount_reason: discountReason,
    p_service_charge_percent: serviceChargePercent,
  });
  if (error) throw error;

  if (data?.bill && data.replayed !== true) {
    emitBillCreated(restaurantId, data.bill);
  }
  return data;
};

export const listRestaurantBills = async (userSupabase, restaurantId, status = null) => {
  const { data, error } = await userSupabase.rpc('list_restaurant_bills', {
    p_restaurant_id: restaurantId,
    p_status: status,
  });
  if (error) throw error;
  return data;
};

export const getRestaurantBillDetail = async (userSupabase, restaurantId, billId) => {
  const { data, error } = await userSupabase.rpc('get_restaurant_bill_detail', {
    p_restaurant_id: restaurantId,
    p_bill_id: billId,
  });
  if (error) throw error;
  return data;
};

export const cancelRestaurantBill = async (
  userSupabase,
  restaurantId,
  billId,
  { expectedVersion, reason }
) => {
  const { data, error } = await userSupabase.rpc('cancel_restaurant_bill', {
    p_restaurant_id: restaurantId,
    p_bill_id: billId,
    p_expected_version: expectedVersion,
    p_reason: reason,
  });
  if (error) throw error;

  if (data?.bill) {
    emitBillUpdated(restaurantId, data.bill);
  }
  return data;
};

export const recordManualPayment = async (
  userSupabase,
  restaurantId,
  billId,
  { idempotencyKey, method, amount, referenceCode, notes, closeSessionIfPaid }
) => {
  const { data, error } = await userSupabase.rpc('record_manual_payment', {
    p_restaurant_id: restaurantId,
    p_bill_id: billId,
    p_idempotency_key: idempotencyKey,
    p_method: method,
    p_amount: amount,
    p_reference_code: referenceCode,
    p_notes: notes,
    p_close_session_if_paid: closeSessionIfPaid,
  });
  if (error) throw error;

  if (data?.bill && data.replayed !== true) {
    emitPaymentUpdated(restaurantId, {
      bill: data.bill,
      payment: data.payment || null,
    });
  }
  return data;
};

export const initiateOnlinePayment = async (
  userSupabase,
  restaurantId,
  billId,
  { idempotencyKey, method, amount }
) => {
  const { data, error } = await userSupabase.rpc('initiate_online_payment', {
    p_restaurant_id: restaurantId,
    p_bill_id: billId,
    p_idempotency_key: idempotencyKey,
    p_method: method,
    p_amount: amount,
  });
  if (error) throw error;

  if (data?.bill && data.replayed !== true) {
    emitPaymentUpdated(restaurantId, {
      bill: data.bill,
      payment: data.payment || null,
    });
  }
  return data;
};

export const createBillRefund = async (
  userSupabase,
  restaurantId,
  { paymentId, idempotencyKey, amount, reason }
) => {
  const { data, error } = await userSupabase.rpc('create_bill_refund', {
    p_restaurant_id: restaurantId,
    p_payment_id: paymentId,
    p_idempotency_key: idempotencyKey,
    p_amount: amount,
    p_reason: reason,
  });
  if (error) throw error;

  if (data?.bill && data.replayed !== true) {
    emitPaymentUpdated(restaurantId, {
      bill: data.bill,
      refund: data.refund || null,
    });
  }
  return data;
};
