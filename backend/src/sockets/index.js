import { Server } from 'socket.io';
import { env } from '../config/env.js';
import {
  createGuestGatewayClient,
  createUserScopedClient,
  isSupabaseConfigured,
  supabasePublic,
} from '../config/supabase.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEFAULT_REVALIDATE_INTERVAL_MS = 60_000;

let ioInstance = null;

/**
 * Multi-restaurant Socket.IO room naming helpers.
 * Staff rooms are strictly isolated from guest session rooms.
 */
export const socketRooms = {
  restaurant: (restaurantId) => `restaurant:${restaurantId}`,
  kitchen: (restaurantId) => `restaurant:${restaurantId}:kitchen`,
  waiter: (restaurantId) => `restaurant:${restaurantId}:waiter`,
  session: (sessionId) => `session:${sessionId}`,
  table: (restaurantId, tableId) => `restaurant:${restaurantId}:table:${tableId}`,
};

const extractSocketToken = (socket) => {
  const authToken = socket.handshake.auth?.token;
  if (typeof authToken === 'string' && authToken.trim()) {
    return authToken.trim();
  }

  const authHeader = socket.handshake.headers?.authorization;
  if (typeof authHeader === 'string') {
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (match?.[1]?.trim()) {
      return match[1].trim();
    }
  }

  return null;
};

const extractGuestSessionToken = (socket) => {
  const guestToken = socket.handshake.auth?.guestSessionToken;
  if (typeof guestToken === 'string' && guestToken.trim()) {
    return guestToken.trim();
  }
  return null;
};

export const resolveAuthorizedRooms = (restaurantId, role) => {
  const rooms = [socketRooms.restaurant(restaurantId)];

  if (['owner', 'manager', 'kitchen'].includes(role)) {
    rooms.push(socketRooms.kitchen(restaurantId));
  }
  if (['owner', 'manager', 'waiter'].includes(role)) {
    rooms.push(socketRooms.waiter(restaurantId));
  }

  return rooms;
};

const verifyStaffMembership = async (token, requestedRestaurantId) => {
  const { data: authData, error: authError } = await supabasePublic.auth.getUser(token);
  if (authError || !authData?.user) {
    return { ok: false, errorCode: 'AUTH_TOKEN_INVALID' };
  }

  const userSupabase = createUserScopedClient(token);

  const { data: profile, error: profileError } = await userSupabase
    .from('profiles')
    .select('id, is_active')
    .eq('id', authData.user.id)
    .maybeSingle();

  if (profileError) {
    return { ok: false, errorCode: 'AUTHENTICATION_UNAVAILABLE' };
  }
  if (!profile || profile.is_active !== true) {
    return { ok: false, errorCode: 'ACTIVE_PROFILE_REQUIRED' };
  }

  const { data: membership, error: membershipError } = await userSupabase
    .from('restaurant_members')
    .select('id, restaurant_id, role, is_active')
    .eq('restaurant_id', requestedRestaurantId)
    .eq('user_id', authData.user.id)
    .eq('is_active', true)
    .maybeSingle();

  if (membershipError) {
    return { ok: false, errorCode: 'AUTHENTICATION_UNAVAILABLE' };
  }
  if (!membership) {
    return { ok: false, errorCode: 'RESTAURANT_ACCESS_DENIED' };
  }

  const { data: restaurant, error: restaurantError } = await userSupabase
    .from('restaurants')
    .select('id, is_active')
    .eq('id', requestedRestaurantId)
    .maybeSingle();

  if (restaurantError) {
    return { ok: false, errorCode: 'AUTHENTICATION_UNAVAILABLE' };
  }
  if (!restaurant || restaurant.is_active !== true) {
    return { ok: false, errorCode: 'RESTAURANT_INACTIVE' };
  }

  return {
    ok: true,
    userId: authData.user.id,
    restaurantId: membership.restaurant_id,
    role: membership.role,
  };
};

const verifyGuestSession = async (guestSessionToken) => {
  try {
    const gateway = createGuestGatewayClient();
    const { data, error } = await gateway.rpc('guest_validate_session', {
      p_session_token: guestSessionToken,
    });
    if (error || !data?.sessionId) {
      return { ok: false, errorCode: 'INVALID_GUEST_SESSION' };
    }
    return {
      ok: true,
      sessionId: data.sessionId,
      restaurantId: data.restaurantId,
      tableId: data.tableId,
    };
  } catch {
    return { ok: false, errorCode: 'AUTHENTICATION_UNAVAILABLE' };
  }
};

/**
 * Authenticates Socket.IO handshakes in two strictly isolated modes:
 *  1. Staff mode: Supabase Bearer JWT + active profile + active membership + active restaurant.
 *  2. Guest mode: Opaque guestSessionToken verified server-side against dining_sessions.
 */
const authenticateSocketHandshake = async (socket, next) => {
  try {
    if (!isSupabaseConfigured || !supabasePublic) {
      return next(new Error('AUTHENTICATION_UNAVAILABLE'));
    }

    const staffToken = extractSocketToken(socket);
    const guestSessionToken = extractGuestSessionToken(socket);

    if (staffToken && guestSessionToken) {
      return next(new Error('AMBIGUOUS_SOCKET_CREDENTIALS'));
    }

    if (guestSessionToken) {
      const guestCheck = await verifyGuestSession(guestSessionToken);
      if (!guestCheck.ok) {
        return next(new Error(guestCheck.errorCode));
      }

      socket.data = {
        mode: 'guest',
        guestSessionToken,
        sessionId: guestCheck.sessionId,
        restaurantId: guestCheck.restaurantId,
        tableId: guestCheck.tableId,
      };
      return next();
    }

    if (!staffToken) {
      return next(new Error('AUTH_TOKEN_MISSING'));
    }

    const requestedRestaurantId =
      typeof socket.handshake.auth?.restaurantId === 'string'
        ? socket.handshake.auth.restaurantId.trim()
        : '';

    if (!UUID_REGEX.test(requestedRestaurantId)) {
      return next(new Error('INVALID_RESTAURANT_ID'));
    }

    const staffCheck = await verifyStaffMembership(staffToken, requestedRestaurantId);
    if (!staffCheck.ok) {
      return next(new Error(staffCheck.errorCode));
    }

    socket.data = {
      mode: 'staff',
      staffToken,
      userId: staffCheck.userId,
      restaurantId: staffCheck.restaurantId,
      role: staffCheck.role,
    };

    return next();
  } catch {
    return next(new Error('AUTHENTICATION_FAILED'));
  }
};

const reconcileStaffRooms = (socket, restaurantId, nextRole) => {
  const desired = new Set(resolveAuthorizedRooms(restaurantId, nextRole));
  const managed = [
    socketRooms.restaurant(restaurantId),
    socketRooms.kitchen(restaurantId),
    socketRooms.waiter(restaurantId),
  ];

  for (const room of managed) {
    if (desired.has(room)) {
      if (!socket.rooms.has(room)) {
        socket.join(room);
      }
    } else if (socket.rooms.has(room)) {
      socket.leave(room);
    }
  }
  socket.data.role = nextRole;
};

/**
 * Initializes the Socket.IO server attached to the HTTP server.
 */
export const initSocketServer = (httpServer, options = {}) => {
  const revalidateIntervalMs =
    typeof options.revalidateIntervalMs === 'number' && options.revalidateIntervalMs > 0
      ? options.revalidateIntervalMs
      : DEFAULT_REVALIDATE_INTERVAL_MS;

  ioInstance = new Server(httpServer, {
    cors: {
      origin: env.corsOrigins,
      methods: ['GET', 'POST'],
      credentials: true,
    },
  });

  ioInstance.use(authenticateSocketHandshake);

  ioInstance.on('connection', (socket) => {
    if (socket.data.mode === 'guest') {
      socket.join(socketRooms.session(socket.data.sessionId));
      if (env.isDevelopment) {
        console.log(
          `[Socket.IO] Guest session connected: ${socket.id} (session=${socket.data.sessionId})`
        );
      }
    } else {
      const { restaurantId, role } = socket.data;
      for (const room of resolveAuthorizedRooms(restaurantId, role)) {
        socket.join(room);
      }
      if (env.isDevelopment) {
        console.log(
          `[Socket.IO] Staff client connected: ${socket.id} (restaurant=${restaurantId}, role=${role})`
        );
      }
    }

    // Periodic post-handshake revalidation for both staff and guest connections
    const timer = setInterval(async () => {
      if (!socket.connected) {
        clearInterval(timer);
        return;
      }
      try {
        if (socket.data.mode === 'guest') {
          const check = await verifyGuestSession(socket.data.guestSessionToken);
          if (!check.ok) {
            socket.emit('session:revoked', { reason: check.errorCode });
            socket.disconnect(true);
          }
          return;
        }

        const check = await verifyStaffMembership(
          socket.data.staffToken,
          socket.data.restaurantId
        );
        if (!check.ok) {
          socket.emit('auth:revoked', { reason: check.errorCode });
          socket.disconnect(true);
          return;
        }
        if (check.role !== socket.data.role) {
          reconcileStaffRooms(socket, socket.data.restaurantId, check.role);
        }
      } catch {
        // Transient network error: wait for next cycle instead of mass-disconnecting
      }
    }, revalidateIntervalMs);
    timer.unref?.();

    socket.on('disconnect', (reason) => {
      clearInterval(timer);
      if (env.isDevelopment) {
        console.log(`[Socket.IO] Client disconnected: ${socket.id} (${reason})`);
      }
    });
  });

  return ioInstance;
};

/**
 * Forcefully disconnects all staff sockets for a specific user (and optionally restaurant),
 * e.g. immediately after membership revocation or role change.
 */
export const evictRestaurantMemberSockets = (restaurantId, userId, reason = 'MEMBERSHIP_REVOKED') => {
  if (!ioInstance) return 0;
  let evicted = 0;
  for (const socket of ioInstance.sockets.sockets.values()) {
    if (
      socket.data?.mode === 'staff' &&
      socket.data.userId === userId &&
      (!restaurantId || socket.data.restaurantId === restaurantId)
    ) {
      socket.emit('auth:revoked', { reason });
      socket.disconnect(true);
      evicted += 1;
    }
  }
  return evicted;
};

/**
 * Forcefully disconnects guest sockets for a table when its QR is regenerated or deactivated.
 */
export const evictTableGuestSockets = (restaurantId, tableId, reason = 'TABLE_QR_ROTATED') => {
  if (!ioInstance) return 0;
  let evicted = 0;
  for (const socket of ioInstance.sockets.sockets.values()) {
    if (
      socket.data?.mode === 'guest' &&
      socket.data.restaurantId === restaurantId &&
      socket.data.tableId === tableId
    ) {
      socket.emit('session:revoked', { reason });
      socket.disconnect(true);
      evicted += 1;
    }
  }
  return evicted;
};

const toSanitizedGuestOrder = (order) => ({
  id: order.id,
  orderNumber: order.orderNumber,
  status: order.status,
  rejectionReason: order.rejectionReason || null,
  placedAt: order.placedAt,
  acceptedAt: order.acceptedAt || null,
  preparingAt: order.preparingAt || null,
  readyAt: order.readyAt || null,
  servedAt: order.servedAt || null,
});

const toSanitizedGuestServiceRequest = (request) => ({
  id: request.id,
  requestType: request.requestType,
  customMessage: request.customMessage || null,
  status: request.status,
  acknowledgedAt: request.acknowledgedAt || null,
  inProgressAt: request.inProgressAt || null,
  completedAt: request.completedAt || null,
  createdAt: request.createdAt,
});

export const emitOrderCreated = (restaurantId, order) => {
  if (!ioInstance || !restaurantId || !order) return;
  ioInstance.to(socketRooms.kitchen(restaurantId)).emit('order:created', { order });
  ioInstance.to(socketRooms.waiter(restaurantId)).emit('order:created', { order });
  if (order.sessionId) {
    ioInstance
      .to(socketRooms.session(order.sessionId))
      .emit('order:status_updated', { order: toSanitizedGuestOrder(order) });
  }
};

export const emitOrderUpdated = (restaurantId, order) => {
  if (!ioInstance || !restaurantId || !order) return;
  ioInstance.to(socketRooms.kitchen(restaurantId)).emit('order:updated', { order });
  ioInstance.to(socketRooms.waiter(restaurantId)).emit('order:updated', { order });
  if (order.sessionId) {
    ioInstance
      .to(socketRooms.session(order.sessionId))
      .emit('order:status_updated', { order: toSanitizedGuestOrder(order) });
  }
};

export const emitServiceRequestCreated = (restaurantId, serviceRequest) => {
  if (!ioInstance || !restaurantId || !serviceRequest) return;
  // Waiter, Manager, and Owner ONLY — never kitchen
  ioInstance
    .to(socketRooms.waiter(restaurantId))
    .emit('service_request:created', { serviceRequest });
  if (serviceRequest.sessionId) {
    ioInstance.to(socketRooms.session(serviceRequest.sessionId)).emit('service_request:updated', {
      serviceRequest: toSanitizedGuestServiceRequest(serviceRequest),
    });
  }
};

export const emitServiceRequestUpdated = (restaurantId, serviceRequest) => {
  if (!ioInstance || !restaurantId || !serviceRequest) return;
  // Waiter, Manager, and Owner ONLY — never kitchen
  ioInstance
    .to(socketRooms.waiter(restaurantId))
    .emit('service_request:updated', { serviceRequest });
  if (serviceRequest.sessionId) {
    ioInstance.to(socketRooms.session(serviceRequest.sessionId)).emit('service_request:updated', {
      serviceRequest: toSanitizedGuestServiceRequest(serviceRequest),
    });
  }
};

const toSanitizedGuestBill = (bill) => ({
  id: bill.id,
  billNumber: bill.billNumber,
  status: bill.status,
  currency: bill.currency,
  totalAmount: bill.totalAmount,
  amountPaid: bill.amountPaid,
  balanceDue: bill.balanceDue,
  updatedAt: bill.updatedAt || null,
});

export const emitBillCreated = (restaurantId, bill) => {
  if (!ioInstance || !restaurantId || !bill) return;
  // Waiter, Manager, and Owner ONLY — never kitchen
  ioInstance.to(socketRooms.waiter(restaurantId)).emit('bill:created', { bill });
  if (bill.sessionId) {
    ioInstance
      .to(socketRooms.session(bill.sessionId))
      .emit('bill:created', { bill: toSanitizedGuestBill(bill) });
  }
};

export const emitBillUpdated = (restaurantId, bill) => {
  if (!ioInstance || !restaurantId || !bill) return;
  // Waiter, Manager, and Owner ONLY — never kitchen
  ioInstance.to(socketRooms.waiter(restaurantId)).emit('bill:updated', { bill });
  if (bill.sessionId) {
    ioInstance
      .to(socketRooms.session(bill.sessionId))
      .emit('bill:updated', { bill: toSanitizedGuestBill(bill) });
  }
};

export const emitPaymentUpdated = (restaurantId, { bill, payment = null, refund = null } = {}) => {
  if (!ioInstance || !restaurantId || !bill) return;
  // Waiter, Manager, and Owner ONLY — never kitchen
  ioInstance.to(socketRooms.waiter(restaurantId)).emit('payment:updated', {
    bill,
    payment,
    refund,
  });
  if (bill.sessionId) {
    ioInstance.to(socketRooms.session(bill.sessionId)).emit('payment:updated', {
      bill: toSanitizedGuestBill(bill),
    });
  }
};

const emitToManagementSockets = (restaurantId, eventName, payload) => {
  if (!ioInstance || !restaurantId) return;
  for (const socket of ioInstance.sockets.sockets.values()) {
    if (
      socket.data?.mode === 'staff' &&
      socket.data.restaurantId === restaurantId &&
      ['owner', 'manager'].includes(socket.data.role)
    ) {
      socket.emit(eventName, payload);
    }
  }
};

export const emitReviewSubmitted = (restaurantId, review) => {
  if (!restaurantId || !review) return;
  emitToManagementSockets(restaurantId, 'review:submitted', { review });
};

export const emitReviewPublished = (restaurantId, review) => {
  if (!restaurantId || !review) return;
  emitToManagementSockets(restaurantId, 'review:published', { review });
};

export const emitReviewUpdated = (restaurantId, review) => {
  if (!restaurantId || !review) return;
  emitToManagementSockets(restaurantId, 'review:updated', { review });
};

export const getSocketStatus = () => ({
  initialized: Boolean(ioInstance),
  connectedClients: ioInstance ? ioInstance.engine.clientsCount : 0,
});

export const closeSocketServer = async () => {
  if (ioInstance) {
    await ioInstance.close();
    ioInstance = null;
  }
};
