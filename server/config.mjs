import { isAbsolute, resolve } from 'node:path';

export const defaultDatabasePath = resolve('data/leafline.sqlite');

function postgresUrl(value) {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if ((url.protocol === 'postgres:' || url.protocol === 'postgresql:') && url.hostname) return url.toString();
  } catch {
    // The connection URL can contain credentials. Keep it out of error messages.
  }
  throw new Error('DATABASE_URL must be a valid PostgreSQL connection URL.');
}

function publicOrigin(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('Use a valid HTTPS origin for APP_ORIGIN and RENDER_EXTERNAL_URL.');
  }
  if (url.protocol !== 'https:' || url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
    throw new Error('Use an HTTPS origin without a path for APP_ORIGIN and RENDER_EXTERNAL_URL.');
  }
  return url.origin;
}

export function serverConfig(env = process.env) {
  const production = env.NODE_ENV === 'production';
  const databasePath = env.DB_PATH || defaultDatabasePath;
  const databaseUrl = postgresUrl(env.DATABASE_URL);
  const origins = [...new Set([env.APP_ORIGIN, env.RENDER_EXTERNAL_URL].filter(Boolean).map(publicOrigin))];
  const port = Number(env.PORT || 3000);

  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error('PORT must be an integer between 0 and 65535.');
  }
  if (production && !databaseUrl && (!env.DB_PATH || !isAbsolute(databasePath))) {
    throw new Error('Set DATABASE_URL or an absolute DB_PATH on persistent storage in production.');
  }
  if (production && !origins.length) {
    throw new Error('Set APP_ORIGIN to the public HTTPS URL when RENDER_EXTERNAL_URL is unavailable.');
  }

  return {
    host: env.HOST || (production ? '0.0.0.0' : '127.0.0.1'),
    port,
    production,
    databasePath,
    databaseUrl,
    origins,
    secureCookies: production || env.SECURE_COOKIES === '1',
    trustRenderProxy: env.RENDER === 'true',
  };
}
