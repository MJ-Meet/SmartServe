import mongoose from 'mongoose';
import { env } from './env.js';

const READY_STATE_LABELS = {
  0: 'disconnected',
  1: 'connected',
  2: 'connecting',
  3: 'disconnecting',
};

let lastConnectionError = null;

mongoose.set('strictQuery', true);

/**
 * Establishes the Mongoose connection to MongoDB Atlas using MONGODB_URI.
 * Keeps credentials strictly in environment variables and fails gracefully
 * in development if MONGODB_URI is not yet configured.
 */
export const connectDatabase = async () => {
  if (!env.mongodbUri) {
    const message = 'MONGODB_URI is not configured. Running without an active database connection.';
    if (env.isProduction) {
      throw new Error(message);
    }
    console.warn(`[DB] ${message}`);
    return false;
  }

  try {
    lastConnectionError = null;
    await mongoose.connect(env.mongodbUri, {
      serverSelectionTimeoutMS: 5000,
    });
    console.log(`[DB] Connected to MongoDB (${mongoose.connection.host})`);
    return true;
  } catch (error) {
    lastConnectionError = error.message;
    console.error(`[DB] Connection failed: ${error.message}`);

    if (env.isProduction) {
      throw error;
    }

    return false;
  }
};

export const disconnectDatabase = async () => {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
    console.log('[DB] Disconnected from MongoDB');
  }
};

export const getDatabaseStatus = () => {
  const readyState = mongoose.connection.readyState;

  return {
    configured: Boolean(env.mongodbUri),
    status: READY_STATE_LABELS[readyState] || 'unknown',
    readyState,
    ...(lastConnectionError && readyState !== 1 ? { lastError: lastConnectionError } : {}),
  };
};
