/**
 * Member 4: durable SQLite schema and message-history queries.
 *
 * This module deliberately preserves the tables and column names consumed by
 * Member 1's existing MessageRouter. Member 1 remains responsible for message
 * acceptance, sequence allocation, live fan-out, deduplication and reconnect
 * synchronization in server/messageRouter.js.
 */

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

function initDatabase(dbFilePath = path.join(__dirname, '..', 'data', 'chat.db')) {
  if (dbFilePath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbFilePath), { recursive: true });
  }

  const db = new DatabaseSync(dbFilePath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA synchronous = FULL;');
  db.exec('PRAGMA busy_timeout = 5000;');

  // Keep the core messages schema compatible with server/messageRouter.js.
  // CREATE TABLE IF NOT EXISTS also leaves an existing starter DB untouched.
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL COLLATE NOCASE UNIQUE,
      password_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      username TEXT NOT NULL COLLATE NOCASE,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      FOREIGN KEY (username) REFERENCES users(username) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_sessions_username
      ON sessions(username);

    CREATE TABLE IF NOT EXISTS groups (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      created_by TEXT NOT NULL COLLATE NOCASE,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (created_by) REFERENCES users(username)
    );

    CREATE TABLE IF NOT EXISTS group_members (
      group_id TEXT NOT NULL,
      username TEXT NOT NULL COLLATE NOCASE,
      joined_at INTEGER NOT NULL,
      PRIMARY KEY (group_id, username),
      FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE,
      FOREIGN KEY (username) REFERENCES users(username) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_group_members_username
      ON group_members(username, group_id);

    CREATE TABLE IF NOT EXISTS messages (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      msg_id TEXT NOT NULL UNIQUE,
      chat_type TEXT NOT NULL CHECK (chat_type IN ('direct', 'group')),
      sender TEXT NOT NULL COLLATE NOCASE,
      target TEXT NOT NULL,
      body TEXT NOT NULL,
      client_ts INTEGER NOT NULL,
      server_ts INTEGER NOT NULL,
      FOREIGN KEY (sender) REFERENCES users(username)
    );

    CREATE INDEX IF NOT EXISTS idx_messages_sender_seq
      ON messages(sender, seq);
    CREATE INDEX IF NOT EXISTS idx_messages_target_seq
      ON messages(target, seq);
  `);

  return db;
}

function mapMessageRow(row) {
  return {
    type: row.chat_type === 'group' ? 'GROUP_MSG' : 'MSG',
    msgId: row.msg_id,
    seq: Number(row.seq),
    chatType: row.chat_type,
    from: row.sender,
    to: row.target,
    body: row.body,
    clientTs: Number(row.client_ts),
    serverTs: Number(row.server_ts),
  };
}

/**
 * Returns persisted messages visible to this user. The query mirrors the
 * visibility rules in Member 1's MessageRouter: direct messages involving the
 * user, plus group messages for groups they belong to. It intentionally does
 * not depend on a message_recipients table because the current router does not
 * write to one.
 */
function getMessageHistory(db, username, afterSeq = 0) {
  const since = Number(afterSeq);
  if (!Number.isSafeInteger(since) || since < 0) {
    throw new Error('afterSeq must be a non-negative integer');
  }
  if (typeof username !== 'string' || !username.trim()) {
    throw new Error('username is required');
  }

  const rows = db.prepare(`
    SELECT m.seq, m.msg_id, m.chat_type, m.sender, m.target,
           m.body, m.client_ts, m.server_ts
    FROM messages AS m
    WHERE m.seq > ?
      AND (
        (m.chat_type = 'direct' AND
          (m.sender = ? COLLATE NOCASE OR m.target = ? COLLATE NOCASE))
        OR
        (m.chat_type = 'group' AND m.target IN (
          SELECT gm.group_id
          FROM group_members AS gm
          WHERE gm.username = ? COLLATE NOCASE
        ))
      )
    ORDER BY m.seq ASC
  `).all(since, username, username, username);

  return rows.map(mapMessageRow);
}

module.exports = { initDatabase, getMessageHistory, mapMessageRow };
