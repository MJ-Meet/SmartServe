/**
 * Wraps async Express route handlers and forwards rejected promises
 * to the centralized error-handling middleware.
 */
export const asyncHandler = (handler) => (req, res, next) => {
  Promise.resolve(handler(req, res, next)).catch(next);
};
