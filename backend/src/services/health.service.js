import { env } from '../config/env.js';
import { getDatabaseStatus } from '../config/db.js';
import { getSocketStatus } from '../sockets/index.js';

/**
 * Aggregates API, database, and real-time gateway status for health checks.
 */
export const getHealthSnapshot = () => {
  const database = getDatabaseStatus();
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
