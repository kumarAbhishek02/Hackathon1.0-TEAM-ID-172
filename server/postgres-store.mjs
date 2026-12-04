import { Pool } from 'pg';

const historySize = 50;
const directorySize = 50;
const cleanupBatchSize = 1000;

const schema = [
  `CREATE TABLE IF NOT EXISTS people (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    name_search TEXT COLLATE "C" NOT NULL,
    email TEXT NOT NULL UNIQUE,
    handle TEXT NOT NULL UNIQUE,
    salt BYTEA NOT NULL,
    password_hash BYTEA NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS people_name_order ON people(name_search, id)',
  `CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    expires_at BIGINT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS sessions_expiration ON sessions(expires_at)',
  `CREATE TABLE IF NOT EXISTS messages (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY CHECK (id BETWEEN 1 AND 9007199254740991),
    sender_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    recipient_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    text TEXT NOT NULL CHECK (length(text) BETWEEN 1 AND 4000),
    created_at TEXT NOT NULL,
    read_at TEXT,
    client_id TEXT,
    CHECK (sender_id <> recipient_id),
    UNIQUE (sender_id, recipient_id, client_id)
  )`,
  'CREATE INDEX IF NOT EXISTS messages_from_to ON messages(sender_id, recipient_id, id)',
  'CREATE INDEX IF NOT EXISTS messages_to_from ON messages(recipient_id, sender_id, id)',
  `CREATE TABLE IF NOT EXISTS rate_limits (
    key TEXT PRIMARY KEY,
    attempts INTEGER NOT NULL,
    expires_at BIGINT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS rate_limits_expiration ON rate_limits(expires_at)',
];

const statements = {
  credentials: `
    SELECT id AS person_id, name, email, handle, salt, password_hash
    FROM people WHERE email = $1
  `,
  insertPerson: `
    INSERT INTO people (id, name, name_search, email, handle, salt, password_hash)
    VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (email) DO NOTHING
  `,
  peer: 'SELECT id FROM people WHERE id = $1',
  people: `
    WITH after_person AS (
      SELECT name_search, id FROM people WHERE id = $3
    )
    SELECT p.id AS person_id, p.name, p.handle FROM people AS p
    WHERE p.id <> $1 AND (p.name_search, p.id) > (
      COALESCE((SELECT name_search FROM after_person), ''),
      COALESCE((SELECT id FROM after_person), '')
    )
      AND ($2 = '' OR strpos(p.name_search, $2) > 0 OR strpos(p.handle, $2) > 0)
    ORDER BY p.name_search, p.id LIMIT $4
  `,
  session: `
    SELECT p.id AS person_id, p.name, p.email, p.handle
    FROM sessions AS s JOIN people AS p ON p.id = s.person_id
    WHERE s.token_hash = $1 AND s.expires_at > $2
  `,
  insertSession: `
    INSERT INTO sessions (token_hash, person_id, expires_at) VALUES ($1, $2, $3)
  `,
  removeSession: 'DELETE FROM sessions WHERE token_hash = $1',
  pruneSessions: `
    DELETE FROM sessions WHERE token_hash IN (
      SELECT token_hash FROM sessions WHERE expires_at <= $1 ORDER BY expires_at
      LIMIT $2 FOR UPDATE SKIP LOCKED
    )
  `,
  consumeRateLimit: `
    INSERT INTO rate_limits (key, attempts, expires_at) VALUES ($1, 1, $2)
    ON CONFLICT (key) DO UPDATE SET
      attempts = CASE WHEN rate_limits.expires_at <= $3 THEN 1 ELSE rate_limits.attempts + 1 END,
      expires_at = CASE WHEN rate_limits.expires_at <= $3 THEN excluded.expires_at ELSE rate_limits.expires_at END
    WHERE rate_limits.expires_at <= $3 OR rate_limits.attempts < $4
    RETURNING 1 AS permitted
  `,
  rateLimitExpiration: 'SELECT expires_at FROM rate_limits WHERE key = $1',
  pruneRateLimits: `
    DELETE FROM rate_limits WHERE key IN (
      SELECT key FROM rate_limits WHERE expires_at <= $1 ORDER BY expires_at
      LIMIT $2 FOR UPDATE SKIP LOCKED
    )
  `,
  conversations: `
    WITH activity AS (
      SELECT id, recipient_id AS peer_id, 0 AS unread FROM messages WHERE sender_id = $1
      UNION ALL
      SELECT id, sender_id AS peer_id, (read_at IS NULL)::integer AS unread
      FROM messages WHERE recipient_id = $1
    ), summaries AS (
      SELECT peer_id, max(id) AS latest_id, sum(unread) AS unread
      FROM activity GROUP BY peer_id
    )
    SELECT p.id AS person_id, p.name, p.handle,
      m.id, m.sender_id, m.recipient_id, m.text, m.created_at, s.unread
    FROM summaries AS s
    JOIN people AS p ON p.id = s.peer_id
    JOIN messages AS m ON m.id = s.latest_id
    ORDER BY m.id DESC
  `,
  history: `
    SELECT id, sender_id, recipient_id, text, created_at FROM messages
    WHERE ((sender_id = $1 AND recipient_id = $2) OR (sender_id = $2 AND recipient_id = $1))
      AND id < $3
    ORDER BY id DESC LIMIT $4
  `,
  insertMessage: `
    INSERT INTO messages (sender_id, recipient_id, text, created_at, client_id) VALUES ($1, $2, $3, $4, $5)
    ON CONFLICT (sender_id, recipient_id, client_id) DO NOTHING
    RETURNING id, sender_id, recipient_id, text, created_at
  `,
  messageByClientId: `
    SELECT id, sender_id, recipient_id, text, created_at FROM messages
    WHERE sender_id = $1 AND recipient_id = $2 AND client_id = $3
  `,
  markRead: `
    UPDATE messages SET read_at = $3
    WHERE sender_id = $2 AND recipient_id = $1 AND read_at IS NULL AND id <= $4
  `,
};

function foldSearchText(text) {
  return text.normalize('NFKC').toLowerCase().replaceAll('ß', 'ss').replaceAll('ς', 'σ');
}

function person(row) {
  return { id: row.person_id, name: row.name, handle: row.handle };
}

function message(row) {
  return {
    id: Number(row.id),
    senderId: row.sender_id,
    recipientId: row.recipient_id,
    text: row.text,
    createdAt: row.created_at,
  };
}

async function transaction(pool, operation) {
  const client = await pool.connect();
  let discardClient = false;
  try {
    await client.query('BEGIN');
    const result = await operation(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      discardClient = true;
    }
    throw error;
  } finally {
    client.release(discardClient);
  }
}

async function rotateSession(client, tokenHash, userId, expiresAt, now, previousHash) {
  await client.query(statements.pruneSessions, [now, cleanupBatchSize]);
  await client.query(statements.insertSession, [tokenHash, userId, expiresAt]);
  if (previousHash) await client.query(statements.removeSession, [previousHash]);
}

export async function createPostgresStore(pool) {
  await transaction(pool, async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(824031, 1)');
    for (const statement of schema) await client.query(statement);
  });

  let closing = false;
  let nextRateLimitCleanup = 0;
  return {
    async close() {
      closing = true;
      await pool.end();
    },
    // Render checks frequently. Keep idle database compute asleep between app requests.
    isHealthy: () => !closing,
    async credentials(email) {
      const { rows } = await pool.query(statements.credentials, [email]);
      return rows[0];
    },
    registerAccount(account, salt, passwordHash, tokenHash, expiresAt, now, previousHash = null) {
      return transaction(pool, async (client) => {
        const result = await client.query(statements.insertPerson, [
          account.id, account.name, foldSearchText(account.name), account.email,
          account.handle, salt, passwordHash,
        ]);
        if (!result.rowCount) return false;
        await rotateSession(client, tokenHash, account.id, expiresAt, now, previousHash);
        return true;
      });
    },
    async hasPeer(id) {
      const { rowCount } = await pool.query(statements.peer, [id]);
      return rowCount > 0;
    },
    async people(userId, query = '', afterId = null) {
      const { rows } = await pool.query(statements.people, [
        userId, foldSearchText(query), afterId, directorySize + 1,
      ]);
      return { people: rows.slice(0, directorySize).map(person), hasMore: rows.length > directorySize };
    },
    async session(tokenHash, now) {
      const { rows: [row] } = await pool.query(statements.session, [tokenHash, now]);
      return row ? { ...person(row), email: row.email } : null;
    },
    startSession(tokenHash, userId, expiresAt, now, previousHash = null) {
      return transaction(pool, (client) => rotateSession(client, tokenHash, userId, expiresAt, now, previousHash));
    },
    removeSession: (tokenHash) => pool.query(statements.removeSession, [tokenHash]),
    async consumeRateLimit(key, now, windowMs, limit) {
      if (now >= nextRateLimitCleanup) {
        nextRateLimitCleanup = now + 60_000;
        const { rowCount } = await pool.query(statements.pruneRateLimits, [now, cleanupBatchSize]);
        if (rowCount === cleanupBatchSize) nextRateLimitCleanup = now + 1000;
      }
      const result = await pool.query(statements.consumeRateLimit, [key, now + windowMs, now, limit]);
      if (result.rowCount > 0) return 0;
      const { rows: [row] } = await pool.query(statements.rateLimitExpiration, [key]);
      const remaining = Number(row?.expires_at ?? now) - now;
      return Math.max(1, Math.ceil(remaining / 1000));
    },
    async conversations(userId) {
      const { rows } = await pool.query(statements.conversations, [userId]);
      return rows.map((row) => ({
        person: person(row), lastMessage: message(row), unread: Number(row.unread),
      }));
    },
    async history(userId, peerId, before) {
      const { rows } = await pool.query(statements.history, [userId, peerId, before, historySize + 1]);
      return { messages: rows.slice(0, historySize).reverse().map(message), hasMore: rows.length > historySize };
    },
    async send(userId, peerId, text, clientId) {
      const { rows: [inserted] } = await pool.query(statements.insertMessage, [
        userId, peerId, text, new Date().toISOString(), clientId,
      ]);
      if (inserted) return message(inserted);
      const { rows: [existing] } = await pool.query(statements.messageByClientId, [userId, peerId, clientId]);
      return message(existing);
    },
    markRead: (userId, peerId, through) => pool.query(statements.markRead, [
      userId, peerId, new Date().toISOString(), through,
    ]),
  };
}

function postgresConnection(databaseUrl) {
  try {
    const url = new URL(databaseUrl);
    if (!['postgresql:', 'postgres:'].includes(url.protocol) || !url.hostname || !url.username || url.pathname.length < 2) {
      throw new Error('Missing PostgreSQL connection details.');
    }
    return {
      host: url.hostname.replace(/^\[|\]$/g, ''),
      port: Number(url.port || 5432),
      database: decodeURIComponent(url.pathname.slice(1)),
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
    };
  } catch {
    throw new Error('DATABASE_URL must be a valid PostgreSQL connection URL.');
  }
}

export async function openPostgresStore(databaseUrl) {
  const pool = new Pool({
    ...postgresConnection(databaseUrl),
    ssl: { rejectUnauthorized: true },
    enableChannelBinding: true,
    max: 4,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 10_000,
    query_timeout: 10_000,
    application_name: 'leafline',
  });
  pool.on('error', () => console.warn('An idle PostgreSQL connection closed unexpectedly.'));
  try {
    return await createPostgresStore(pool);
  } catch {
    await pool.end();
    throw new Error('Could not connect to or initialize the PostgreSQL database.');
  }
}
