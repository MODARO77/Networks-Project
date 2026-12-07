/**
 * Persistent SQLite Database Layer (Feature 1 & Feature 2 Foundation)
 * Owner: Member 4 (Additional Features & QA Lead)
 *
 * Uses Node.js built-in `node:sqlite` (Node v22.5+ / v24+) with WAL mode so
 * restarting the server never loses accepted messages and zero C++ build tools are needed.
 */

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

function initDatabase(dbFilePath = path.join(__dirname, '..', 'data', 'chat.db')) {
  fs.mkdirSync(path.dirname(dbFilePath), { recursive: true });
  const db = new DatabaseSync(dbFilePath);

  // Enable WAL mode for safe, durable concurrent reads & writes across server restarts
  db.exec('PRAGMA journal_mode = WAL;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS groups (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS group_members (
      group_id TEXT NOT NULL,
      username TEXT NOT NULL,
      joined_at INTEGER NOT NULL,
      PRIMARY KEY (group_id, username)
    );

    CREATE TABLE IF NOT EXISTS messages (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      msg_id TEXT UNIQUE NOT NULL,
      chat_type TEXT NOT NULL CHECK (chat_type IN ('direct', 'group')),
      sender TEXT NOT NULL,
      target TEXT NOT NULL,
      body TEXT NOT NULL,
      client_ts INTEGER NOT NULL,
      server_ts INTEGER NOT NULL
    );
  `);

  return db;
}

module.exports = { initDatabase };
