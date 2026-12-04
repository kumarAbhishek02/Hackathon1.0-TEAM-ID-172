import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { createReadStream, statSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { isIP } from 'node:net';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { defaultDatabasePath, serverConfig } from './config.mjs';
import { openStore } from './store.mjs';

const scryptAsync = promisify(scrypt);
const passwordOptions = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const dummySalt = randomBytes(16);
const sessionAge = 60 * 60 * 24 * 14;
const maxBodyBytes = 32 * 1024;
const authWindow = 15 * 60 * 1000;
const defaultStaticDirectory = fileURLToPath(new URL('../dist/leafline/browser/', import.meta.url));
const productionCsp = [
  "default-src 'self'", "base-uri 'self'", "object-src 'none'", "frame-ancestors 'none'",
  "script-src 'self'", "style-src 'self' 'unsafe-inline'", "form-action 'self'",
].join('; ');

const mediaTypes = {
  '.css': 'text/css; charset=utf-8',
  '.gif': 'image/gif',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
};

class HttpError extends Error {
  constructor(status, message, retryAfter = undefined) {
    super(message);
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

function json(response, status, value) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  response.end(JSON.stringify(value));
}

async function body(request, optional = false) {
  const length = Number(request.headers['content-length'] ?? 0);
  if (length > maxBodyBytes) {
    request.resume();
    throw new HttpError(413, 'The request is too large.');
  }
  if (optional && length === 0 && !request.headers['transfer-encoding']) {
    return {};
  }
  if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    request.resume();
    throw new HttpError(415, 'Send the request as JSON.');
  }

  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBodyBytes) {
      request.resume();
      throw new HttpError(413, 'The request is too large.');
    }
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return value;
    }
  } catch {
    throw new HttpError(400, 'The request contains invalid JSON.');
  }
  throw new HttpError(400, 'Send a JSON object.');
}

function checkOrigin(request, production, origins) {
  const origin = request.headers.origin;
  const allowed = production
    ? origins.has(origin)
    : !origin || origin === `http://${request.headers.host}` || origin === `https://${request.headers.host}`;
  if (!allowed || request.headers['sec-fetch-site'] === 'cross-site') {
    throw new HttpError(403, 'This request must come from Leafline.');
  }
}

function sessionHash(request, cookieName) {
  const cookie = request.headers.cookie?.split(';').map((part) => part.trim())
    .find((part) => part.startsWith(`${cookieName}=`));
  const token = cookie?.slice(cookieName.length + 1);
  return /^[A-Za-z0-9_-]{43}$/.test(token ?? '') ? tokenHash(token) : null;
}

function tokenHash(token) {
  return createHash('sha256').update(token).digest('hex');
}

function cookie(name, token, age, secure) {
  return `${name}=${token}; Max-Age=${age}; Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
}

function emailAddress(input) {
  const email = typeof input === 'string' ? input.trim().toLowerCase() : '';
  if (email.length > 254 || email.includes('\0') || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    throw new HttpError(400, 'Enter a valid email address.');
  }
  return email;
}

function passwordText(input) {
  if (typeof input !== 'string' || input.length < 8 || input.length > 128) {
    throw new HttpError(400, 'Use a password between 8 and 128 characters.');
  }
  return input;
}

function nameText(input) {
  const name = typeof input === 'string' ? input.trim() : '';
  if (name.length < 2 || name.length > 60 || /[\p{Cc}]/u.test(name)) {
    throw new HttpError(400, 'Enter a display name between 2 and 60 characters.');
  }
  return name;
}

function makeHandle(name, id) {
  const letters = name.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 24);
  return `${letters || 'user'}-${id.slice(0, 8)}`;
}

function clientAddress(request, trustRenderProxy) {
  // Render's public edge overwrites this header. Use the socket on other hosts.
  const forwarded = request.headers['cf-connecting-ip'];
  if (trustRenderProxy && typeof forwarded === 'string' && isIP(forwarded)) return forwarded;
  return request.socket.remoteAddress ?? 'unknown';
}

async function requestLimit(store, key, limit, windowMs = authWindow) {
  const retryAfter = await store.consumeRateLimit(tokenHash(key), Date.now(), windowMs, limit);
  if (retryAfter) throw new HttpError(429, 'Too many requests. Try again shortly.', retryAfter);
}

function messageId(input) {
  if ((typeof input !== 'number' && typeof input !== 'string') || !/^\d+$/.test(String(input))) {
    throw new HttpError(400, 'Enter a valid message ID.');
  }
  const id = Number(input);
  if (!Number.isSafeInteger(id) || id < 1) {
    throw new HttpError(400, 'Enter a valid message ID.');
  }
  return id;
}

function messageText(input) {
  const text = typeof input === 'string' ? input.trim() : '';
  if (text.length < 1 || text.length > 4000 || text.includes('\0')) {
    throw new HttpError(400, 'Enter a message between 1 and 4000 characters.');
  }
  return text;
}

function optionalClientId(input) {
  if (input === undefined) return null;
  if (typeof input !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(input)) {
    throw new HttpError(400, 'Enter a valid client message ID.');
  }
  return input.toLowerCase();
}

function api(store, { production, origins, secureCookies, trustRenderProxy }) {
  const cookieName = production ? '__Host-leafline_session' : 'leafline_session';
  let activePasswordChecks = 0;

  async function derivePassword(password, salt) {
    if (activePasswordChecks >= 4) {
      throw new HttpError(503, 'Account service is busy. Try again shortly.', 2);
    }
    activePasswordChecks += 1;
    try {
      return await scryptAsync(password, salt, 64, passwordOptions);
    } finally {
      activePasswordChecks -= 1;
    }
  }

  async function newSession(save) {
    const token = randomBytes(32).toString('base64url');
    const now = Date.now();
    const saved = await save(tokenHash(token), now + sessionAge * 1000, now);
    return saved === false ? null : cookie(cookieName, token, sessionAge, secureCookies);
  }

  return async (request, response, url) => {
    const { pathname } = url;
    const { method } = request;
    const currentSession = sessionHash(request, cookieName);
    if (method === 'POST') checkOrigin(request, production, origins);

    if (method === 'GET' && pathname === '/api/session') {
      const user = currentSession ? await store.session(currentSession, Date.now()) : null;
      return json(response, 200, { user });
    }

    if (method === 'POST' && pathname === '/api/register') {
      await requestLimit(store, `register:${clientAddress(request, trustRenderProxy)}`, 12);
      const input = await body(request);
      const name = nameText(input.name);
      const email = emailAddress(input.email);
      const password = passwordText(input.password);
      const id = randomUUID();
      const user = { id, name, email, handle: makeHandle(name, id) };
      const salt = randomBytes(16);
      const passwordHash = await derivePassword(password, salt);
      const sessionCookie = await newSession((hash, expiresAt, now) =>
        store.registerAccount(user, salt, passwordHash, hash, expiresAt, now, currentSession));
      if (!sessionCookie) {
        throw new HttpError(409, 'An account already uses this email address.');
      }
      response.setHeader('Set-Cookie', sessionCookie);
      return json(response, 201, { user });
    }

    if (method === 'POST' && pathname === '/api/login') {
      const address = clientAddress(request, trustRenderProxy);
      await requestLimit(store, `login:${address}`, 40);
      const input = await body(request);
      const email = emailAddress(input.email);
      const password = passwordText(input.password);
      await requestLimit(store, `login:${address}:${email}`, 12);
      const match = await store.credentials(email);
      const passwordHash = await derivePassword(password, match?.salt ?? dummySalt);
      if (!match || !timingSafeEqual(passwordHash, match.password_hash)) {
        throw new HttpError(401, 'The email or password is incorrect.');
      }
      const user = { id: match.person_id, name: match.name, handle: match.handle, email: match.email };
      response.setHeader('Set-Cookie', await newSession((hash, expiresAt, now) =>
        store.startSession(hash, user.id, expiresAt, now, currentSession)));
      return json(response, 200, { user });
    }

    const user = currentSession ? await store.session(currentSession, Date.now()) : null;
    const expectedUser = request.headers['x-leafline-user'];
    if (expectedUser !== undefined && user?.id !== expectedUser) {
      throw new HttpError(401, 'Sign in to continue.');
    }

    if (method === 'POST' && pathname === '/api/logout') {
      if (currentSession) await store.removeSession(currentSession);
      response.setHeader('Set-Cookie', cookie(cookieName, '', 0, secureCookies));
      return json(response, 200, { ok: true });
    }

    if (!user) throw new HttpError(401, 'Sign in to continue.');

    if (method === 'GET' && pathname === '/api/people') {
      const query = url.searchParams.get('q')?.trim().replace(/^@/, '') ?? '';
      if (query.length > 80) throw new HttpError(400, 'Use at most 80 characters to search for people.');
      if (query.includes('\0')) throw new HttpError(400, 'Enter a valid directory search.');
      const after = url.searchParams.get('after');
      if (after !== null && !/^[a-f0-9-]{36}$/.test(after)) {
        throw new HttpError(400, 'This directory page is unavailable.');
      }
      return json(response, 200, await store.people(user.id, query, after));
    }
    if (method === 'GET' && pathname === '/api/conversations') {
      return json(response, 200, { conversations: await store.conversations(user.id) });
    }

    const route = /^\/api\/messages\/([a-f0-9-]{36})(\/read)?$/.exec(pathname);
    if (!route) throw new HttpError(404, 'This page does not exist.');
    const [, peerId, readPath] = route;
    if (peerId === user.id || !(await store.hasPeer(peerId))) {
      throw new HttpError(404, 'This person is unavailable.');
    }

    if (method === 'POST' && readPath) {
      const { through } = await body(request, true);
      await store.markRead(user.id, peerId, through === undefined ? Number.MAX_SAFE_INTEGER : messageId(through));
      return json(response, 200, { ok: true });
    }
    if (method === 'GET' && !readPath) {
      const before = url.searchParams.get('before');
      return json(response, 200, await store.history(
        user.id, peerId, before === null ? Number.MAX_SAFE_INTEGER : messageId(before),
      ));
    }
    if (method === 'POST' && !readPath) {
      const { text, clientId } = await body(request);
      await requestLimit(store, `send:${user.id}`, 60, 60_000);
      return json(response, 201, {
        message: await store.send(user.id, peerId, messageText(text), optionalClientId(clientId)),
      });
    }
    throw new HttpError(405, 'This request method is unavailable.');
  };
}

async function asset(request, response, url, directory, production) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    throw new HttpError(405, 'This request method is unavailable.');
  }
  if (!directory) throw new HttpError(404, 'This page does not exist.');

  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    throw new HttpError(400, 'This address is invalid.');
  }
  const file = resolve(directory, `.${pathname}`);
  const assetPath = relative(directory, file);
  if (assetPath === '..' || assetPath.startsWith(`..${sep}`) || isAbsolute(assetPath)) {
    throw new HttpError(404, 'This page does not exist.');
  }

  let contentPath = file;
  let content = await stat(contentPath).catch(() => null);
  if (!content?.isFile() && !extname(pathname)) {
    contentPath = resolve(directory, 'index.html');
    content = await stat(contentPath).catch(() => null);
  }
  if (!content?.isFile()) throw new HttpError(404, 'This page does not exist.');

  const immutable = production && /-[A-Z0-9]{8}\.(js|css)$/i.test(contentPath);
  response.writeHead(200, {
    'Content-Type': mediaTypes[extname(contentPath)] ?? 'application/octet-stream',
    'Content-Length': content.size,
    'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  if (request.method === 'HEAD') return response.end();
  const stream = createReadStream(contentPath);
  stream.on('error', (error) => response.destroy(error));
  stream.pipe(response);
}

export function createChatServer({
  databasePath = process.env.DB_PATH || defaultDatabasePath,
  store: suppliedStore,
  staticDirectory = defaultStaticDirectory,
  secureCookies = process.env.SECURE_COOKIES === '1',
  production = false,
  origins = [],
  trustRenderProxy = false,
} = {}) {
  const directory = staticDirectory ? resolve(staticDirectory) : null;
  if (production && (!directory || !statSync(resolve(directory, 'index.html'), { throwIfNoEntry: false })?.isFile())) {
    throw new Error('Angular build output is missing. Run npm run build before starting production.');
  }
  const store = suppliedStore ?? openStore(databasePath);
  const handleApi = api(store, { production, origins: new Set(origins), secureCookies: production || secureCookies, trustRenderProxy });
  const server = createServer({ requestTimeout: 20_000 }, async (request, response) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('X-Frame-Options', 'DENY');
    if (production) {
      response.setHeader('Content-Security-Policy', productionCsp);
      response.setHeader('Strict-Transport-Security', 'max-age=31536000');
      response.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    }
    try {
      if (!request.url?.startsWith('/')) throw new HttpError(400, 'This address is invalid.');
      const url = new URL(`http://localhost${request.url}`);
      if (url.pathname === '/healthz' && (request.method === 'GET' || request.method === 'HEAD')) {
        const healthy = await store.isHealthy();
        return json(response, healthy ? 200 : 503, { ok: healthy });
      }
      if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
        return await handleApi(request, response, url);
      }
      return await asset(request, response, url, directory, production);
    } catch (error) {
      if (response.destroyed) return;
      if (error instanceof HttpError) {
        if (error.retryAfter) response.setHeader('Retry-After', error.retryAfter);
        return json(response, error.status, { error: error.message });
      }
      console.error('Leafline request failed', production ? error?.code ?? error?.name : error);
      return json(response, 500, { error: 'Something went wrong. Try again.' });
    }
  });
  server.once('close', async () => {
    try {
      await store.close();
    } catch (error) {
      console.error('Leafline could not close its database', error?.code ?? error?.name);
    }
  });
  return server;
}

if (import.meta.main) {
  const { host, port, databaseUrl, ...options } = serverConfig();
  let store;
  if (databaseUrl) {
    const { openPostgresStore } = await import('./postgres-store.mjs');
    store = await openPostgresStore(databaseUrl);
  }
  let server;
  try {
    server = createChatServer({ ...options, store });
  } catch (error) {
    await store?.close();
    throw error;
  }
  server.listen(port, host, () => {
    const address = server.address();
    console.log(`Leafline is listening on http://${host}:${address.port}`);
  });

  function shutdown() {
    if (!server.listening) return;
    const deadline = setTimeout(() => server.closeAllConnections(), 25_000).unref();
    server.close(() => clearTimeout(deadline));
  }

  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}
