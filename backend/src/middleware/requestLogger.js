import { env } from '../config/env.js';

/**
 * Lightweight HTTP request logger for development diagnostics.
 */
export const requestLogger = (req, res, next) => {
  if (!env.isDevelopment) {
    return next();
  }

  const startTime = Date.now();
  res.on('finish', () => {
    const durationMs = Date.now() - startTime;
    console.log(`[HTTP] ${req.method} ${req.originalUrl} -> ${res.statusCode} (${durationMs}ms)`);
  });

  return next();
};
