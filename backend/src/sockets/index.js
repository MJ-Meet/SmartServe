import { Server } from 'socket.io';
import { env } from '../config/env.js';
import {
  createUserScopedClient,
  isSupabaseConfigured,
  supabasePublic,
} from '../config/supabase.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let ioInstance = null;

/**
 * Multi-restaurant Socket.IO room naming helpers for upcoming real-time phases
 * (kitchen displays, waiter consoles, owner dashboards, and customer tables).
 */
export const socketRooms = {
  restaurant: (restaurantId) => `restaurant:${restaurantId}`,
  kitchen: (restaurantId) => `restaurant:${restaurantId}:kitchen`,
  waiter: (restaurantId) => `restaurant:${restaurantId}:waiter`,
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

const resolveAuthorizedRooms = (restaurantId, role) => {
  const rooms = [socketRooms.restaurant(restaurantId)];

  if (['owner', 'manager', 'kitchen'].includes(role)) {
    rooms.push(socketRooms.kitchen(restaurantId));
  }
  if (['owner', 'manager', 'waiter'].includes(role)) {
    rooms.push(socketRooms.waiter(restaurantId));
  }

  return rooms;
};

/**
 * Authenticates staff Socket.IO handshakes via Supabase JWT + active profile +
 * active restaurant membership under PostgreSQL RLS.
 */
const authenticateSocketHandshake = async (socket, next) => {
  try {
    if (!isSupabaseConfigured || !supabasePublic) {
      return next(new Error('AUTHENTICATION_UNAVAILABLE'));
    }

    const token = extractSocketToken(socket);
    if (!token) {
      return next(new Error('AUTH_TOKEN_MISSING'));
    }

    const { data: authData, error: authError } = await supabasePublic.auth.getUser(token);
    if (authError || !authData?.user) {
      return next(new Error('AUTH_TOKEN_INVALID'));
    }

    // Per-handshake user-scoped client (never stored globally)
    const userSupabase = createUserScopedClient(token);

    const { data: profile, error: profileError } = await userSupabase
      .from('profiles')
      .select('id, is_active')
      .eq('id', authData.user.id)
      .maybeSingle();

    if (profileError) {
      return next(new Error('AUTHENTICATION_UNAVAILABLE'));
    }

    if (!profile || profile.is_active !== true) {
      return next(new Error('ACTIVE_PROFILE_REQUIRED'));
    }

    const requestedRestaurantId =
      typeof socket.handshake.auth?.restaurantId === 'string'
        ? socket.handshake.auth.restaurantId.trim()
        : '';

    if (!UUID_REGEX.test(requestedRestaurantId)) {
      return next(new Error('INVALID_RESTAURANT_ID'));
    }

    const { data: membership, error: membershipError } = await userSupabase
      .from('restaurant_members')
      .select('id, restaurant_id, role, is_active')
      .eq('restaurant_id', requestedRestaurantId)
      .eq('user_id', authData.user.id)
      .eq('is_active', true)
      .maybeSingle();

    if (membershipError) {
      return next(new Error('AUTHENTICATION_UNAVAILABLE'));
    }

    if (!membership) {
      return next(new Error('RESTAURANT_ACCESS_DENIED'));
    }

    socket.data = {
      userId: authData.user.id,
      restaurantId: membership.restaurant_id,
      role: membership.role,
    };

    return next();
  } catch {
    return next(new Error('AUTHENTICATION_FAILED'));
  }
};

/**
 * Initializes the Socket.IO server attached to the HTTP server.
 */
export const initSocketServer = (httpServer) => {
  ioInstance = new Server(httpServer, {
    cors: {
      origin: env.corsOrigins,
      methods: ['GET', 'POST'],
      credentials: true,
    },
  });

  ioInstance.use(authenticateSocketHandshake);

  ioInstance.on('connection', (socket) => {
    const { restaurantId, role } = socket.data;
    const rooms = resolveAuthorizedRooms(restaurantId, role);

    for (const room of rooms) {
      socket.join(room);
    }

    if (env.isDevelopment) {
      console.log(
        `[Socket.IO] Authenticated client connected: ${socket.id} (restaurant=${restaurantId}, role=${role})`
      );
    }

    socket.on('disconnect', (reason) => {
      if (env.isDevelopment) {
        console.log(`[Socket.IO] Client disconnected: ${socket.id} (${reason})`);
      }
    });
  });

  return ioInstance;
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
