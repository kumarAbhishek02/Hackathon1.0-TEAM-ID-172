import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { serverConfig } from '../server/config.mjs';
import { createChatServer } from '../server/index.mjs';
import { createPostgresStore } from '../server/postgres-store.mjs';

const publicOrigin = 'https://leafline.example.com';
const bundle = 'main-HX2DR9PV.js';

function postgresPool(directory) {
  const database = new PGlite(directory);
  let closing;
  let queries = 0;

  async function query(sql, parameters) {
    queries += 1;
    const result = parameters?.length
      ? await database.query(sql, parameters)
      : (await database.exec(sql)).at(-1);
    const { rows = [], affectedRows } = result ?? {};
    return { rows, rowCount: result?.rowCount ?? affectedRows ?? rows.length };
  }

  return {
    query,
    connect: async () => ({ query, release() {} }),
    end: () => (closing ??= database.close()),
    get queries() { return queries; },
  };
}

async function fixture(t, { production = true, postgres = false } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'leafline-test-'));
  const staticDirectory = join(directory, 'public');
  const options = {
    databasePath: join(directory, 'leafline.sqlite'),
    staticDirectory,
    production,
    origins: production ? [publicOrigin] : [],
    secureCookies: false,
    trustRenderProxy: false,
  };
  let server;
  let address;
  let pool;

  async function stop() {
    if (server?.listening) {
      await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    }
    if (pool) await pool.end();
  }

  async function start() {
    pool = postgres ? postgresPool(join(directory, 'postgres')) : undefined;
    const store = pool ? await createPostgresStore(pool) : undefined;
    server = createChatServer({ ...options, store });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    address = `http://127.0.0.1:${server.address().port}`;
  }

  t.after(async () => {
    await stop();
    await rm(directory, { recursive: true, force: true });
  });

  await mkdir(staticDirectory);
  await writeFile(join(staticDirectory, 'index.html'), '<!doctype html><title>Leafline</title><app-root></app-root>');
  await writeFile(join(staticDirectory, bundle), 'export {};');
  await start();

  return {
    get queries() { return pool?.queries ?? 0; },
    async restart() {
      await stop();
      await start();
    },
    request(path, { body, cookie, accountId } = {}) {
      const headers = new Headers();
      if (body !== undefined) {
        headers.set('Content-Type', 'application/json');
        headers.set('Origin', production ? publicOrigin : address);
      }
      if (cookie) headers.set('Cookie', cookie);
      if (accountId) headers.set('X-Leafline-User', accountId);

      return fetch(`${address}${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(5000),
      });
    },
  };
}

function account(name, address = name.toLowerCase()) {
  return { name, email: `${address}@example.test`, password: 'test-password-from-a-password-manager' };
}

async function register(app, details) {
  const response = await app.request('/api/register', { body: details });
  const result = await response.json();
  assert.equal(response.status, 201, result.error);
  const setCookie = response.headers.get('Set-Cookie');
  assert.ok(setCookie);
  return { user: result.user, cookie: setCookie.split(';')[0], setCookie };
}

test('Render startup requires durable storage and a public HTTPS origin', () => {
  const env = {
    NODE_ENV: 'production',
    RENDER: 'true',
    RENDER_EXTERNAL_URL: 'https://leafline.onrender.com',
    APP_ORIGIN: publicOrigin,
    PORT: '10000',
    DB_PATH: join(tmpdir(), 'leafline.sqlite'),
  };
  const config = serverConfig(env);
  assert.equal(config.host, '0.0.0.0');
  assert.equal(config.port, 10000);
  assert.equal(config.secureCookies, true);
  assert.equal(config.trustRenderProxy, true);
  assert.deepEqual(config.origins, [publicOrigin, env.RENDER_EXTERNAL_URL]);
  assert.throws(() => serverConfig({ ...env, DB_PATH: ':memory:' }), /persistent storage/);
  assert.throws(() => serverConfig({ ...env, APP_ORIGIN: 'http://leafline.example.com' }), /HTTPS origin/);

  const hosted = { ...env, DB_PATH: undefined, DATABASE_URL: 'postgresql://leafline@database.example.test/leafline' };
  assert.equal(serverConfig(hosted).databaseUrl, hosted.DATABASE_URL);
  assert.throws(() => serverConfig({ ...hosted, DATABASE_URL: 'https://database.example.test' }), /PostgreSQL connection URL/);
});

test('production serves the app and reports its health before sign-in', async (t) => {
  const app = await fixture(t);
  const health = await app.request('/healthz');
  assert.equal(health.status, 200);
  assert.equal(health.headers.get('Set-Cookie'), null);
  assert.deepEqual(await health.json(), { ok: true });

  const page = await app.request('/');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /<title>Leafline<\/title>/);
  assert.match(page.headers.get('Content-Security-Policy'), /frame-ancestors 'none'/);
  assert.equal(page.headers.get('Cache-Control'), 'no-cache');

  const asset = await app.request(`/${bundle}`);
  assert.equal(asset.status, 200);
  assert.match(asset.headers.get('Cache-Control'), /\bimmutable\b/);
  assert.equal(await asset.text(), 'export {};');

  const session = await app.request('/api/session');
  assert.equal(session.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(await session.json(), { user: null });
});

async function checkPrivateChat(t, postgres = false) {
  const app = await fixture(t, { postgres });
  const queriesBeforeHealthCheck = app.queries;
  const health = await app.request('/healthz');
  assert.deepEqual(await health.json(), { ok: true });
  assert.equal(app.queries, queriesBeforeHealthCheck, 'Hosting health probes must not wake the hosted database');

  const alice = await register(app, account('Alice'));
  const bob = await register(app, account('Bob'));
  const carol = await register(app, account('Carol'));
  assert.match(alice.setCookie, /^__Host-leafline_session=/);
  assert.match(alice.setCookie, /(?:^|;\s*)HttpOnly(?:;|$)/i);
  assert.match(alice.setCookie, /(?:^|;\s*)Secure(?:;|$)/i);
  assert.match(alice.setCookie, /(?:^|;\s*)SameSite=Lax(?:;|$)/i);

  const directory = await app.request('/api/people', alice);
  assert.equal(directory.status, 200);
  const { people } = await directory.json();
  assert.deepEqual(people.map(({ id }) => id).sort(), [bob.user.id, carol.user.id].sort());
  assert.ok(people.every((person) => !Object.hasOwn(person, 'email')));

  const search = await app.request(`/api/people?q=${encodeURIComponent(`@${bob.user.handle.toUpperCase()}`)}`, alice);
  const { email: ignoredEmail, ...bobProfile } = bob.user;
  assert.deepEqual(await search.json(), { people: [bobProfile], hasMore: false });

  const body = { text: 'See you at six!', clientId: randomUUID() };
  const sent = await app.request(`/api/messages/${bob.user.id}`, { cookie: alice.cookie, body });
  assert.equal(sent.status, 201);
  const { message } = await sent.json();
  const retry = await app.request(`/api/messages/${bob.user.id}`, { cookie: alice.cookie, body });
  assert.deepEqual(await retry.json(), { message });

  await app.restart();

  const restored = await app.request('/api/session', bob);
  assert.deepEqual(await restored.json(), { user: bob.user });
  const bobHistory = await app.request(`/api/messages/${alice.user.id}`, bob);
  assert.deepEqual(await bobHistory.json(), { messages: [message], hasMore: false });
  const bobConversations = await app.request('/api/conversations', bob);
  const { conversations } = await bobConversations.json();
  assert.equal(conversations.length, 1);
  assert.equal(conversations[0].unread, 1);

  const carolHistory = await app.request(`/api/messages/${alice.user.id}`, carol);
  assert.deepEqual(await carolHistory.json(), { messages: [], hasMore: false });
  const carolConversations = await app.request('/api/conversations', carol);
  assert.deepEqual(await carolConversations.json(), { conversations: [] });

  const markedRead = await app.request(`/api/messages/${alice.user.id}/read`, { cookie: bob.cookie, body: { through: message.id } });
  assert.deepEqual(await markedRead.json(), { ok: true });
  const refreshed = await app.request('/api/conversations', bob);
  assert.equal((await refreshed.json()).conversations[0].unread, 0);
}

test('production SQLite keeps sessions and private messages across a restart', (t) => checkPrivateChat(t));
test('production Postgres keeps sessions and private messages across a restart', (t) => checkPrivateChat(t, true));

test('Postgres rolls back an account when its session cannot be saved', async (t) => {
  const pool = postgresPool();
  t.after(() => pool.end());
  const store = await createPostgresStore(pool);
  const now = Date.now();
  const salt = Buffer.alloc(16);
  const passwordHash = Buffer.alloc(64);
  const tokenHash = 'a'.repeat(64);
  const alice = { id: randomUUID(), name: 'Alice', handle: 'alice', email: 'alice@example.test' };
  const bob = { id: randomUUID(), name: 'Bob', handle: 'bob', email: 'bob@example.test' };

  assert.equal(await store.registerAccount(alice, salt, passwordHash, tokenHash, now + 60_000, now), true);
  await assert.rejects(store.registerAccount(bob, salt, passwordHash, tokenHash, now + 60_000, now), { code: '23505' });
  assert.equal(await store.hasPeer(bob.id), false);
  assert.deepEqual(await store.session(tokenHash, now), alice);
});

async function checkRateLimit(t, postgres = false) {
  const app = await fixture(t, { postgres });
  const incomplete = { ...account('Pending account', 'pending'), name: '' };
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const response = await app.request('/api/register', { body: incomplete });
    assert.equal(response.status, 400);
    await response.json();
  }

  await app.restart();

  const blocked = await app.request('/api/register', { body: account('Pending account', 'pending') });
  assert.equal(blocked.status, 429);
  const retryTime = Number(blocked.headers.get('Retry-After'));
  assert.ok(Number.isInteger(retryTime) && retryTime > 0 && retryTime <= 900);
  await blocked.json();

  const health = await app.request('/healthz');
  assert.equal(health.status, 200);
  await health.json();
}

test('production SQLite sign-up rate limits survive a restart', (t) => checkRateLimit(t));
test('production Postgres sign-up rate limits survive a restart', (t) => checkRateLimit(t, true));

test('local HTTP keeps its existing account flow', async (t) => {
  const app = await fixture(t, { production: false });
  const details = account('Local user', 'local');
  const { cookie, setCookie, user } = await register(app, details);
  assert.doesNotMatch(setCookie, /(?:^|;\s*)Secure(?:;|$)/i);

  const logout = await app.request('/api/logout', { cookie, accountId: user.id, body: {} });
  assert.equal(logout.status, 200);
  await logout.json();
  const session = await app.request('/api/session', { cookie });
  assert.deepEqual(await session.json(), { user: null });
  const login = await app.request('/api/login', { body: { email: details.email, password: details.password } });
  assert.equal(login.status, 200);
  assert.deepEqual(await login.json(), { user });
});
