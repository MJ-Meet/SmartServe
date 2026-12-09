import { env } from '../config/env.js';
import { checkSupabaseHealth } from '../config/supabase.js';
import { getSocketStatus } from '../sockets/index.js';

/**
 * Aggregates API, Supabase availability, and real-time gateway status for health checks.
 */
export const getHealthSnapshot = async () => {
  const database = await checkSupabaseHealth();
  const sockets = getSocketStatus();

  return {
    service: env.appName,
    version: env.appVersion,
    status: 'ok',
    environment: env.nodeEnv,
    timestamp: new Date().toISOString(),
    uptimeSeconds: Math.round(process.uptime()),
    architecture: {
      multiTenantReady: true,
      tenantHeader: 'X-Restaurant-Id',
    },
    database,
    realtime: sockets,
  };
};
