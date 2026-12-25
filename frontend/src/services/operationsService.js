import axios from 'axios';
import { apiClient } from './apiClient';

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || '/api').replace(/\/+$/, '');

// Dedicated unauthenticated Axios client for public Guest QR endpoints.
// Never sends staff Authorization or X-Restaurant-Id headers.
const guestApiClient = axios.create({
  baseURL: API_BASE_URL,
  timeout: 15000,
  headers: { 'Content-Type': 'application/json' },
});

const resolveClient = (tenantClientOrId) => {
  if (tenantClientOrId && typeof tenantClientOrId.get === 'function') {
    return tenantClientOrId;
  }
  return apiClient;
};

// ---- Staff: Tables & QR ----
export const createTablesService = (tenantClientOrId) => {
  const client = resolveClient(tenantClientOrId);
  return {
    listTables: async (signal) => {
      const res = await client.get('/restaurants/tables', { signal });
      return res.data?.data?.tables || [];
    },
    createTable: async (payload) => {
      const res = await client.post('/restaurants/tables', payload);
      return res.data?.data;
    },
    updateTable: async (tableId, payload) => {
      const res = await client.patch(`/restaurants/tables/${tableId}`, payload);
      return res.data?.data;
    },
    setTableActive: async (tableId, version, isActive) => {
      const res = await client.post(`/restaurants/tables/${tableId}/status`, { version, isActive });
      return res.data?.data;
    },
    regenerateQr: async (tableId, version) => {
      const res = await client.post(`/restaurants/tables/${tableId}/regenerate-qr`, { version });
      return res.data?.data;
    },
  };
};

// ---- Staff: KDS & Orders ----
export const createOrdersService = (tenantClientOrId) => {
  const client = resolveClient(tenantClientOrId);
  return {
    listOrders: async (statuses = null, signal) => {
      const params = Array.isArray(statuses) && statuses.length > 0
        ? { status: statuses.join(',') }
        : undefined;
      const res = await client.get('/restaurants/orders', { params, signal });
      return res.data?.data?.orders || [];
    },
    transitionOrderStatus: async (orderId, { version, status, note = null }) => {
      const res = await client.post(`/restaurants/orders/${orderId}/status`, {
        version,
        status,
        note,
      });
      return res.data?.data?.order;
    },
  };
};

// ---- Staff: Waiter & Service Requests ----
export const createServiceRequestsService = (tenantClientOrId) => {
  const client = resolveClient(tenantClientOrId);
  return {
    listRequests: async ({ includeClosed = false } = {}, signal) => {
      const res = await client.get('/restaurants/service-requests', {
        params: includeClosed ? { includeClosed: 'true' } : undefined,
        signal,
      });
      return res.data?.data?.serviceRequests || [];
    },
    updateRequestStatus: async (requestId, { version, status, assignToUserId = null, note = null }) => {
      const res = await client.post(`/restaurants/service-requests/${requestId}/status`, {
        version,
        status,
        assignToUserId,
        note,
      });
      return res.data?.data?.serviceRequest;
    },
  };
};

// ---- Public Guest QR Gateway ----
export const guestQrService = {
  openSession: async (qrToken, signal) => {
    const res = await guestApiClient.post('/public/qr/session', { qrToken }, { signal });
    return res.data?.data;
  },
  getMenu: async (sessionToken, signal) => {
    const res = await guestApiClient.get('/public/qr/menu', {
      headers: { 'X-Guest-Session-Token': sessionToken },
      signal,
    });
    return res.data?.data;
  },
  placeOrder: async (sessionToken, { idempotencyKey, items, customerNotes = null }) => {
    const res = await guestApiClient.post(
      '/public/qr/orders',
      { idempotencyKey, items, customerNotes },
      {
        headers: {
          'X-Guest-Session-Token': sessionToken,
          'Idempotency-Key': idempotencyKey,
        },
      }
    );
    return res.data?.data;
  },
  listOrders: async (sessionToken, signal) => {
    const res = await guestApiClient.get('/public/qr/orders', {
      headers: { 'X-Guest-Session-Token': sessionToken },
      signal,
    });
    return res.data?.data?.orders || [];
  },
  createServiceRequest: async (sessionToken, { requestType, customMessage = null }) => {
    const res = await guestApiClient.post(
      '/public/qr/service-requests',
      { requestType, customMessage },
      { headers: { 'X-Guest-Session-Token': sessionToken } }
    );
    return res.data?.data?.serviceRequest;
  },
  listServiceRequests: async (sessionToken, signal) => {
    const res = await guestApiClient.get('/public/qr/service-requests', {
      headers: { 'X-Guest-Session-Token': sessionToken },
      signal,
    });
    return res.data?.data?.serviceRequests || [];
  },
  getBills: async (sessionToken, signal) => {
    const res = await guestApiClient.get('/public/qr/bills', {
      headers: { 'X-Guest-Session-Token': sessionToken },
      signal,
    });
    return res.data?.data?.bills || [];
  },
  getReviews: async (sessionToken, signal) => {
    const res = await guestApiClient.get('/public/qr/reviews', {
      headers: { 'X-Guest-Session-Token': sessionToken },
      signal,
    });
    return res.data?.data;
  },
  submitReview: async (sessionToken, payload) => {
    const res = await guestApiClient.post('/public/qr/reviews', payload, {
      headers: {
        'X-Guest-Session-Token': sessionToken,
        'Idempotency-Key': payload.idempotencyKey,
      },
    });
    return res.data?.data;
  },
};
