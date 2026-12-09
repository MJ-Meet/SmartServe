import { useCallback, useEffect, useState } from 'react';
import { fetchHealthStatus } from '../services/healthService';

export const useHealthCheck = () => {
  const [health, setHealth] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [lastCheckedAt, setLastCheckedAt] = useState(null);

  const checkHealth = useCallback(async (signal) => {
    setLoading(true);
    setError(null);

    try {
      const response = await fetchHealthStatus(signal);
      setHealth(response.data);
      setLastCheckedAt(new Date().toISOString());
    } catch (err) {
      if (err.name === 'CanceledError' || err.code === 'ERR_CANCELED') {
        return;
      }
      setHealth(null);
      setError(err.message || 'Backend API unreachable');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    checkHealth(controller.signal);
    return () => controller.abort();
  }, [checkHealth]);

  return {
    health,
    loading,
    error,
    lastCheckedAt,
    refresh: () => checkHealth(),
  };
};
