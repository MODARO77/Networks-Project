/**
 * Member 4, Feature 1: registration, password hashing, sessions, and history.
 *
 * REST authentication uses: Authorization: Bearer <session-token>.
 * Session tokens are random, stored in SQLite, and expire after seven days.
 */

const express = require('express');
const bcrypt = require('bcryptjs');
const { randomBytes } = require('node:crypto');
const { getMessageHistory } = require('./database');

const SESSION_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;
const USERNAME_PATTERN = /^[a-zA-Z0-9_.-]{1,24}$/;

function issueSession(db, username) {
  const token = randomBytes(32).toString('base64url');
  const createdAt = Date.now();
  const expiresAt = createdAt + SESSION_LIFETIME_MS;
  db.prepare(
    'INSERT INTO sessions (token, username, created_at, expires_at) VALUES (?, ?, ?, ?)'
  ).run(token, username, createdAt, expiresAt);
  return { token, expiresAt };
}

function extractToken(req) {
  const authorization = req.get('authorization') || '';
  const match = authorization.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

function getSessionUser(db, token) {
  if (!token || typeof token !== 'string') return null;

  const session = db.prepare(
    'SELECT username, expires_at FROM sessions WHERE token = ?'
  ).get(token);
  if (!session) return null;

  if (Number(session.expires_at) <= Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    return null;
  }

  return session.username;
}

function requireAuth(db) {
  return (req, res, next) => {
    const username = getSessionUser(db, extractToken(req));
    if (!username) {
      return res.status(401).json({ ok: false, error: 'Authentication required or session expired' });
    }
    req.authUser = username;
    return next();
  };
}

function createAuthRouter({ db }) {
  const router = express.Router();
  const authenticated = requireAuth(db);

  router.post('/register', async (req, res) => {
    const { username: rawUsername, password } = req.body || {};
    const username = typeof rawUsername === 'string' ? rawUsername.trim() : '';

    if (!USERNAME_PATTERN.test(username)) {
      return res.status(400).json({
        ok: false,
        error: 'Username must be 1-24 characters and use only letters, numbers, dot, underscore, or hyphen',
      });
    }
    if (typeof password !== 'string' || password.length < 1 || password.length > 128) {
      return res.status(400).json({ ok: false, error: 'Password must be 1-128 characters' });
    }

    try {
      const existing = db.prepare(
        'SELECT username FROM users WHERE username = ? COLLATE NOCASE'
      ).get(username);
      if (existing) {
        return res.status(409).json({ ok: false, error: 'Username already exists' });
      }

      const passwordHash = await bcrypt.hash(password, 10);
      db.prepare(
        'INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?)'
      ).run(username, passwordHash, Date.now());

      const session = issueSession(db, username);
      return res.status(201).json({
        ok: true,
        username,
        token: session.token,
        expiresAt: session.expiresAt,
      });
    } catch (error) {
      if (/UNIQUE constraint failed/i.test(String(error.message))) {
        return res.status(409).json({ ok: false, error: 'Username already exists' });
      }
      console.error('Registration failed:', error);
      return res.status(500).json({ ok: false, error: 'Could not register user' });
    }
  });

  router.post('/login', async (req, res) => {
    const { username: rawUsername, password } = req.body || {};
    const username = typeof rawUsername === 'string' ? rawUsername.trim() : '';
    if (!username || typeof password !== 'string') {
      return res.status(400).json({ ok: false, error: 'username and password required' });
    }

    try {
      const row = db.prepare(
        'SELECT username, password_hash FROM users WHERE username = ? COLLATE NOCASE'
      ).get(username);
      if (!row || !(await bcrypt.compare(password, row.password_hash))) {
        return res.status(401).json({ ok: false, error: 'Invalid credentials' });
      }

      const session = issueSession(db, row.username);
      return res.json({
        ok: true,
        username: row.username,
        token: session.token,
        expiresAt: session.expiresAt,
      });
    } catch (error) {
      console.error('Login failed:', error);
      return res.status(500).json({ ok: false, error: 'Could not log in' });
    }
  });

  router.post('/logout', authenticated, (req, res) => {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(extractToken(req));
    return res.json({ ok: true });
  });

  router.get('/history', authenticated, (req, res) => {
    const requestedUser = typeof req.query.user === 'string' ? req.query.user : req.authUser;
    if (requestedUser.toLowerCase() !== req.authUser.toLowerCase()) {
      return res.status(403).json({ ok: false, error: 'You can only access your own history' });
    }

    const since = Number(req.query.since || 0);
    if (!Number.isSafeInteger(since) || since < 0) {
      return res.status(400).json({ ok: false, error: 'since must be a non-negative integer' });
    }

    return res.json({
      ok: true,
      username: req.authUser,
      messages: getMessageHistory(db, req.authUser, since),
    });
  });

  return router;
}

module.exports = createAuthRouter;
module.exports.issueSession = issueSession;
module.exports.extractToken = extractToken;
module.exports.getSessionUser = getSessionUser;
module.exports.requireAuth = requireAuth;
