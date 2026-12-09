import axios from 'axios';
import { getAccessToken } from './supabaseClient';

const baseURL = import.meta.env.VITE_API_BASE_URL || '/api';

let activeRestaurantIdProvider = () => null;

/**
 * Registers a synchronous getter supplying the latest selected restaurant ID.
 * Keeps module dependencies strictly acyclic (AppContext -> apiClient -> supabaseClient)
 * and prevents stale restaurant IDs across concurrent requests.
 */
export const registerRestaurantIdProvider = (getter) => {
  const registeredGetter = typeof getter === 'function' ? getter : () => null;
  activeRestaurantIdProvider = registeredGetter;

  return () => {
    if (activeRestaurantIdProvider === registeredGetter) {
      activeRestaurantIdProvider = () => null;
    }
  };
};

export const apiClient = axios.create({
  baseURL,
  timeout: 10000,
  headers: {
    'Content-Type': 'application/json',
  },
});

apiClient.interceptors.request.use(async (config) => {
  const headers = config.headers || {};

  if (!headers.Authorization) {
    const token = await getAccessToken();
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
  }

  const hasExplicitRestaurantHeader =
    headers['X-Restaurant-Id'] !== undefined || headers['x-restaurant-id'] !== undefined;

  if (!hasExplicitRestaurantHeader) {
    const restaurantId = activeRestaurantIdProvider();
    if (typeof restaurantId === 'string' && restaurantId.trim()) {
      headers['X-Restaurant-Id'] = restaurantId.trim();
    } else {
      delete headers['X-Restaurant-Id'];
      delete headers['x-restaurant-id'];
    }
  }

  config.headers = headers;
  return config;
});

apiClient.interceptors.response.use(
  (response) => response,
  (error) => {
    const serverMessage = error.response?.data?.error?.message;
    const normalizedError = new Error(
      serverMessage || error.message || 'Unable to reach SmartServe API'
    );
    normalizedError.status = error.response?.status || null;
    normalizedError.code = error.response?.data?.error?.code || error.code || 'NETWORK_ERROR';
    return Promise.reject(normalizedError);
  }
);
