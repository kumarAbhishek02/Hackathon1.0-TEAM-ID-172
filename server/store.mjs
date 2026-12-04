import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const historySize = 50;
const directorySize = 50;
const cleanupBatchSize = 1000;

function foldSearchText(text) {
  return text.normalize('NFKC').toLowerCase().replaceAll('ß', 'ss').replaceAll('ς', 'σ');
}

function person(row) {
  return { id: row.person_id, name: row.name, handle: row.handle };
}

function message(row) {
  return {
    id: row.id,
    senderId: row.sender_id,
    recipientId: row.recipient_id,
    text: row.text,
    createdAt: row.created_at,
  };
}

export function openStore(databasePath) {
  if (databasePath !== ':memory:') {
    mkdirSync(dirname(databasePath), { recursive: true });
  }

  const database = new DatabaseSync(databasePath);
  database.function('leafline_search_text', { deterministic: true, directOnly: true }, foldSearchText);
  database.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    CREATE TABLE IF NOT EXISTS people (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      handle TEXT NOT NULL UNIQUE,
      salt BLOB NOT NULL,
      password_hash BLOB NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS people_name_order ON people(name COLLATE NOCASE, id);
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS sessions_expiration ON sessions(expires_at);
    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY,
      sender_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
      recipient_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
      text TEXT NOT NULL CHECK (length(text) BETWEEN 1 AND 4000),
      created_at TEXT NOT NULL,
      read_at TEXT,
      client_id TEXT,
      CHECK (sender_id <> recipient_id),
      UNIQUE (sender_id, recipient_id, client_id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS messages_from_to ON messages(sender_id, recipient_id, id);
    CREATE INDEX IF NOT EXISTS messages_to_from ON messages(recipient_id, sender_id, id);
    CREATE TABLE IF NOT EXISTS rate_limits (
      key TEXT PRIMARY KEY,
      attempts INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS rate_limits_expiration ON rate_limits(expires_at);
  `);

  const statements = {
    health: database.prepare(`
      SELECT count(*) AS tables FROM sqlite_schema
      WHERE type = 'table' AND name IN ('people', 'sessions', 'messages', 'rate_limits')
    `),
    credentials: database.prepare(`
      SELECT id AS person_id, name, email, handle, salt, password_hash
      FROM people WHERE email = ?
    `),
    insertPerson: database.prepare(`
      INSERT INTO people (id, name, email, handle, salt, password_hash)
      VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (email) DO NOTHING
    `),
    peer: database.prepare('SELECT id FROM people WHERE id = ?'),
    directoryCursor: database.prepare('SELECT id, name FROM people WHERE id = ?'),
    people: database.prepare(`
      SELECT id AS person_id, name, handle FROM people
      WHERE name COLLATE NOCASE >= $afterName AND (name COLLATE NOCASE, id) > ($afterName, $afterId)
        AND id <> $userId AND (
        $query = ''
        OR instr(leafline_search_text(name), $query) > 0
        OR instr(handle, $query) > 0
      )
      ORDER BY name COLLATE NOCASE, id LIMIT $limit
    `),
    session: database.prepare(`
      SELECT p.id AS person_id, p.name, p.email, p.handle
      FROM sessions AS s JOIN people AS p ON p.id = s.person_id
      WHERE s.token_hash = ? AND s.expires_at > ?
    `),
    insertSession: database.prepare(`
      INSERT INTO sessions (token_hash, person_id, expires_at) VALUES (?, ?, ?)
    `),
    removeSession: database.prepare('DELETE FROM sessions WHERE token_hash = ?'),
    pruneSessions: database.prepare(`
      DELETE FROM sessions WHERE token_hash IN (
        SELECT token_hash FROM sessions WHERE expires_at <= ? ORDER BY expires_at LIMIT ?
      )
    `),
    consumeRateLimit: database.prepare(`
      INSERT INTO rate_limits (key, attempts, expires_at) VALUES ($key, 1, $expiration)
      ON CONFLICT (key) DO UPDATE SET
        attempts = CASE WHEN rate_limits.expires_at <= $now THEN 1 ELSE rate_limits.attempts + 1 END,
        expires_at = CASE WHEN rate_limits.expires_at <= $now THEN excluded.expires_at ELSE rate_limits.expires_at END
      WHERE rate_limits.expires_at <= $now OR rate_limits.attempts < $limit
      RETURNING 1 AS permitted
    `),
    rateLimitExpiration: database.prepare('SELECT expires_at FROM rate_limits WHERE key = ?'),
    pruneRateLimits: database.prepare(`
      DELETE FROM rate_limits WHERE key IN (
        SELECT key FROM rate_limits WHERE expires_at <= ? ORDER BY expires_at LIMIT ?
      )
    `),
    conversations: database.prepare(`
      WITH activity AS (
        SELECT id, recipient_id AS peer_id, 0 AS unread FROM messages WHERE sender_id = ?
        UNION ALL
        SELECT id, sender_id AS peer_id, read_at IS NULL AS unread
        FROM messages WHERE recipient_id = ?
      ), summaries AS (
        SELECT peer_id, max(id) AS latest_id, sum(unread) AS unread
        FROM activity GROUP BY peer_id
      )
      SELECT p.id AS person_id, p.name, p.handle, m.*, s.unread
      FROM summaries AS s
      JOIN people AS p ON p.id = s.peer_id
      JOIN messages AS m ON m.id = s.latest_id
      ORDER BY m.id DESC
    `),
    history: database.prepare(`
      SELECT id, sender_id, recipient_id, text, created_at FROM messages
      WHERE ((sender_id = ? AND recipient_id = ?) OR (sender_id = ? AND recipient_id = ?))
        AND id < ?
      ORDER BY id DESC LIMIT ?
    `),
    insertMessage: database.prepare(`
      INSERT INTO messages (sender_id, recipient_id, text, created_at, client_id) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (sender_id, recipient_id, client_id) DO NOTHING
      RETURNING id, sender_id, recipient_id, text, created_at
    `),
    messageByClientId: database.prepare(`
      SELECT id, sender_id, recipient_id, text, created_at FROM messages
      WHERE sender_id = ? AND recipient_id = ? AND client_id = ?
    `),
    markRead: database.prepare(`
      UPDATE messages SET read_at = ?
      WHERE sender_id = ? AND recipient_id = ? AND read_at IS NULL AND id <= ?
    `),
  };

  function transaction(operation) {
    database.exec('BEGIN IMMEDIATE');
    try {
      const result = operation();
      database.exec('COMMIT');
      return result;
    } catch (error) {
      if (database.isTransaction) database.exec('ROLLBACK');
      throw error;
    }
  }

  function rotateSession(tokenHash, userId, expiresAt, now, previousHash) {
    statements.pruneSessions.run(now, cleanupBatchSize);
    statements.insertSession.run(tokenHash, userId, expiresAt);
    if (previousHash) statements.removeSession.run(previousHash);
  }

  let nextRateLimitCleanup = 0;

  return {
    close: () => database.close(),
    isHealthy: () => statements.health.get().tables === 4,
    credentials: (email) => statements.credentials.get(email),
    registerAccount(account, salt, passwordHash, tokenHash, expiresAt, now, previousHash = null) {
      return transaction(() => {
        const result = statements.insertPerson.run(
          account.id, account.name, account.email, account.handle, salt, passwordHash,
        );
        if (!result.changes) return false;
        rotateSession(tokenHash, account.id, expiresAt, now, previousHash);
        return true;
      });
    },
    hasPeer: (id) => Boolean(statements.peer.get(id)),
    people(userId, query = '', afterId = undefined) {
      const cursor = afterId ? statements.directoryCursor.get(afterId) : undefined;
      const rows = statements.people.all({
        userId,
        query: foldSearchText(query),
        limit: directorySize + 1,
        afterName: cursor?.name ?? '',
        afterId: cursor?.id ?? '',
      });
      return { people: rows.slice(0, directorySize).map(person), hasMore: rows.length > directorySize };
    },
    session(tokenHash, now) {
      const row = statements.session.get(tokenHash, now);
      return row ? { ...person(row), email: row.email } : null;
    },
    startSession(tokenHash, userId, expiresAt, now, previousHash = null) {
      transaction(() => rotateSession(tokenHash, userId, expiresAt, now, previousHash));
    },
    removeSession: (tokenHash) => statements.removeSession.run(tokenHash),
    consumeRateLimit(key, now, windowMs, limit) {
      if (now >= nextRateLimitCleanup) {
        const { changes } = statements.pruneRateLimits.run(now, cleanupBatchSize);
        nextRateLimitCleanup = now + (changes === cleanupBatchSize ? 1000 : 60_000);
      }

      if (statements.consumeRateLimit.get({ key, now, expiration: now + windowMs, limit })) return 0;

      const remaining = (statements.rateLimitExpiration.get(key)?.expires_at ?? now) - now;
      return Math.max(1, Math.ceil(remaining / 1000));
    },
    conversations(userId) {
      return statements.conversations.all(userId, userId).map((row) => ({
        person: person(row), lastMessage: message(row), unread: row.unread,
      }));
    },
    history(userId, peerId, before) {
      const rows = statements.history.all(userId, peerId, peerId, userId, before, historySize + 1);
      return {
        messages: rows.slice(0, historySize).reverse().map(message),
        hasMore: rows.length > historySize,
      };
    },
    send(userId, peerId, text, clientId) {
      const row = statements.insertMessage.get(userId, peerId, text, new Date().toISOString(), clientId);
      return message(row ?? statements.messageByClientId.get(userId, peerId, clientId));
    },
    markRead(userId, peerId, through) {
      statements.markRead.run(new Date().toISOString(), peerId, userId, through);
    },
  };
}
