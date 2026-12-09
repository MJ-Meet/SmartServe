import { Server } from 'socket.io';
import { env } from '../config/env.js';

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

  ioInstance.on('connection', (socket) => {
    if (env.isDevelopment) {
      console.log(`[Socket.IO] Client connected: ${socket.id}`);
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
