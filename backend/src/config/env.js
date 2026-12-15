import dotenv from 'dotenv';

dotenv.config();

const parseOrigins = (rawOrigins) => {
  if (!rawOrigins) {
    return ['http://localhost:5173'];
  }

  return rawOrigins
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
};

const parsePort = (rawPort) => {
  const port = Number.parseInt(rawPort, 10);
  return Number.isNaN(port) || port <= 0 ? 5000 : port;
};

export const env = Object.freeze({
  nodeEnv: process.env.NODE_ENV || 'development',
  isProduction: process.env.NODE_ENV === 'production',
  isDevelopment: (process.env.NODE_ENV || 'development') === 'development',
  port: parsePort(process.env.PORT || '5000'),
  supabaseUrl: process.env.SUPABASE_URL?.trim() || '',
  supabasePublishableKey: process.env.SUPABASE_PUBLISHABLE_KEY?.trim() || '',
  supabaseSecretKey: process.env.SUPABASE_SECRET_KEY?.trim() || '',
  corsOrigins: parseOrigins(process.env.CORS_ORIGINS),
  appName: process.env.APP_NAME || 'SmartServe API',
  appVersion: process.env.APP_VERSION || '0.1.0',
});
