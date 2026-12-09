import { apiClient } from './apiClient';

/**
 * Calls GET /api/health to verify backend reachability and database status.
 */
export const fetchHealthStatus = async (signal) => {
  const response = await apiClient.get('/health', { signal });
  return response.data;
};
