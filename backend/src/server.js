import http from 'node:http';
import { createApp } from './app.js';
import { env } from './config/env.js';
import { verifySupabaseAvailability } from './config/supabase.js';
import { initSocketServer, closeSocketServer } from './sockets/index.js';

const startServer = async () => {
  const app = createApp();
  const httpServer = http.createServer(app);

  initSocketServer(httpServer);
  await verifySupabaseAvailability();

  httpServer.listen(env.port, () => {
    console.log(
      `[Server] ${env.appName} v${env.appVersion} running in ${env.nodeEnv} mode on http://localhost:${env.port}`
    );
  });

  const shutdown = async (signal) => {
    console.log(`[Server] Received ${signal}. Shutting down gracefully...`);
    await closeSocketServer();
    httpServer.close(() => {
      console.log('[Server] HTTP server closed');
      process.exit(0);
    });
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
};

startServer().catch((error) => {
  console.error('[Server] Fatal startup error:', error);
  process.exit(1);
});
