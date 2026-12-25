import { env } from './env.js';
import { AppError } from '../utils/AppError.js';

export const corsOptions = {
  origin(origin, callback) {
    // Allow non-browser requests (curl, server health probes, Postman)
    if (!origin) {
      return callback(null, true);
    }

    if (env.corsOrigins.includes(origin)) {
      return callback(null, true);
    }

    return callback(
      new AppError(`Origin "${origin}" is not allowed by CORS policy`, 403, 'CORS_ORIGIN_DENIED')
    );
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: [
    'Content-Type',
    'Authorization',
    'X-Restaurant-Id',
    'Idempotency-Key',
    'X-Guest-Session-Token',
  ],
  exposedHeaders: ['Retry-After'],
};
