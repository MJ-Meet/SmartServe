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

const ABSOLUTE_OR_PROTOCOL_RELATIVE_URL = /^(?:[a-z][a-z\d+\-.]*:|\/\/)/i;

const resolveOrigin = (value) => {
  if (!value || typeof value !== 'string') {
    return null;
  }

  try {
    const fallbackOrigin =
      typeof globalThis !== 'undefined' && globalThis.location?.origin
        ? globalThis.location.origin
        : 'http://localhost';
    return new URL(value, fallbackOrigin).origin;
  } catch {
    return null;
  }
};

/**
 * Ensures Authorization and X-Restaurant-Id headers are attached ONLY to
 * SmartServe's configured API origin and never leaked to external URLs.
 */
export const isTrustedApiTarget = (requestUrl, requestBaseURL = baseURL) => {
  if (!requestUrl || !ABSOLUTE_OR_PROTOCOL_RELATIVE_URL.test(requestUrl)) {
    return true;
  }

  const targetOrigin = resolveOrigin(requestUrl);
  const trustedOrigin = resolveOrigin(requestBaseURL);

  return Boolean(targetOrigin && trustedOrigin && targetOrigin === trustedOrigin);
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

  if (!isTrustedApiTarget(config.url, config.baseURL || baseURL)) {
    delete headers.Authorization;
    delete headers.authorization;
    delete headers['X-Restaurant-Id'];
    delete headers['x-restaurant-id'];
    config.headers = headers;
    return config;
  }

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
    const apiError = error.response?.data?.error || null;
    const serverMessage = apiError?.message || null;
    const normalizedError = new Error(
      serverMessage || error.message || 'Unable to reach SmartServe API'
    );
    normalizedError.status = error.response?.status || null;
    normalizedError.code = apiError?.code || error.code || 'NETWORK_ERROR';
    normalizedError.details = apiError?.details || null;
    normalizedError.serverMessage = serverMessage;

    const retryHeader = Number.parseInt(error.response?.headers?.['retry-after'] || '', 10);
    const retryFromDetails = apiError?.details?.retryAfterSeconds;
    normalizedError.retryAfterSeconds =
      (Number.isFinite(retryFromDetails) && retryFromDetails > 0 ? retryFromDetails : null) ||
      (Number.isFinite(retryHeader) && retryHeader > 0 ? retryHeader : null);

    return Promise.reject(normalizedError);
  }
);
