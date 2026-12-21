import {
  assertUuidParam,
  extractGuestSessionTokenHeader,
  ORDER_STATUS_VALUES,
  validateCreateTablePayload,
  validateGuestPlaceOrderPayload,
  validateGuestServiceRequestPayload,
  validateOrderStatusTransitionPayload,
  validateQrHandshakePayload,
  validateTableStatusPayload,
  validateUpdateServiceRequestPayload,
  validateUpdateTablePayload,
  validateVersionOnlyPayload,
} from '../validators/operations.validator.js';
import {
  createRestaurantTable,
  listRestaurantTables,
  regenerateTableQrToken,
  setRestaurantTableActive,
  updateRestaurantTable,
} from '../services/table.service.js';
import {
  createGuestServiceRequest,
  getGuestSessionMenu,
  listGuestSessionOrders,
  listGuestSessionServiceRequests,
  placeGuestOrder,
  resolveQrAndOpenSession,
} from '../services/guestQr.service.js';
import { listRestaurantOrders, transitionOrderStatus } from '../services/kds.service.js';
import {
  listRestaurantServiceRequests,
  updateServiceRequestStatus,
} from '../services/serviceRequest.service.js';

// ---- Staff: Tables & QR ----

export const listTablesHandler = async (req, res, next) => {
  try {
    const data = await listRestaurantTables(req.supabase, req.restaurantId);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const createTableHandler = async (req, res, next) => {
  try {
    const payload = validateCreateTablePayload(req.body);
    const data = await createRestaurantTable(req.supabase, req.restaurantId, payload);
    res.status(201).json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const updateTableHandler = async (req, res, next) => {
  try {
    const tableId = assertUuidParam(req.params.tableId, 'Table ID');
    const payload = validateUpdateTablePayload(req.body);
    const data = await updateRestaurantTable(req.supabase, req.restaurantId, tableId, payload);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const setTableStatusHandler = async (req, res, next) => {
  try {
    const tableId = assertUuidParam(req.params.tableId, 'Table ID');
    const payload = validateTableStatusPayload(req.body);
    const data = await setRestaurantTableActive(req.supabase, req.restaurantId, tableId, payload);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const regenerateTableQrHandler = async (req, res, next) => {
  try {
    const tableId = assertUuidParam(req.params.tableId, 'Table ID');
    const payload = validateVersionOnlyPayload(req.body);
    const data = await regenerateTableQrToken(req.supabase, req.restaurantId, tableId, payload);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

// ---- Staff: Orders & Kitchen Display System ----

export const listOrdersHandler = async (req, res, next) => {
  try {
    let statusFilter = null;
    if (typeof req.query.status === 'string' && req.query.status.trim()) {
      const requested = req.query.status
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter((s) => ORDER_STATUS_VALUES.includes(s));
      if (requested.length > 0) {
        statusFilter = requested;
      }
    }
    const data = await listRestaurantOrders(req.supabase, req.restaurantId, statusFilter);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const transitionOrderStatusHandler = async (req, res, next) => {
  try {
    const orderId = assertUuidParam(req.params.orderId, 'Order ID');
    const payload = validateOrderStatusTransitionPayload(req.body);
    const data = await transitionOrderStatus(req.supabase, req.restaurantId, orderId, payload);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

// ---- Staff: Waiter & Service Requests (Owner, Manager, Waiter ONLY) ----

export const listServiceRequestsHandler = async (req, res, next) => {
  try {
    const includeClosed = String(req.query.includeClosed || '').toLowerCase() === 'true';
    const data = await listRestaurantServiceRequests(req.supabase, req.restaurantId, includeClosed);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const updateServiceRequestStatusHandler = async (req, res, next) => {
  try {
    const requestId = assertUuidParam(req.params.requestId, 'Service Request ID');
    const payload = validateUpdateServiceRequestPayload(req.body);
    const data = await updateServiceRequestStatus(
      req.supabase,
      req.restaurantId,
      requestId,
      payload
    );
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

// ---- Public Guest QR Ordering & Service Request Gateway ----

export const guestOpenSessionHandler = async (req, res, next) => {
  try {
    const { qrToken } = validateQrHandshakePayload(req.body);
    const data = await resolveQrAndOpenSession(qrToken);
    res.status(201).json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const guestGetMenuHandler = async (req, res, next) => {
  try {
    const sessionToken = extractGuestSessionTokenHeader(req);
    const data = await getGuestSessionMenu(sessionToken);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const guestPlaceOrderHandler = async (req, res, next) => {
  try {
    const sessionToken = extractGuestSessionTokenHeader(req);
    const payload = validateGuestPlaceOrderPayload(req);
    const data = await placeGuestOrder(sessionToken, payload);
    res.status(data?.replayed ? 200 : 201).json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const guestListOrdersHandler = async (req, res, next) => {
  try {
    const sessionToken = extractGuestSessionTokenHeader(req);
    const data = await listGuestSessionOrders(sessionToken);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const guestCreateServiceRequestHandler = async (req, res, next) => {
  try {
    const sessionToken = extractGuestSessionTokenHeader(req);
    const payload = validateGuestServiceRequestPayload(req.body);
    const data = await createGuestServiceRequest(sessionToken, payload);
    res.status(201).json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

export const guestListServiceRequestsHandler = async (req, res, next) => {
  try {
    const sessionToken = extractGuestSessionTokenHeader(req);
    const data = await listGuestSessionServiceRequests(sessionToken);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
};
