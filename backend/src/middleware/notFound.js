import { AppError } from '../utils/AppError.js';

/**
 * Handles unmatched routes by forwarding a structured 404 AppError.
 */
export const notFoundHandler = (req, _res, next) => {
  next(new AppError(`Route ${req.method} ${req.originalUrl} not found`, 404, 'ROUTE_NOT_FOUND'));
};
