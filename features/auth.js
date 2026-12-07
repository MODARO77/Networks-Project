/**
 * Feature 1: User Registration, Salted Password Hashing & Multi-Device History
 * Owner: Member 4 (Additional Features & QA Lead)
 *
 * Rubric checks (3 pts):
 * 1. Register + login work; wrong password rejected; passwords hashed with bcryptjs (never plaintext).
 * 2. Logging in as that user on a 2nd device retrieves full message history.
 * 3. Restarting the server loses zero accepted messages.
 */

const express = require('express');
const bcrypt = require('bcryptjs');

function createAuthRouter({ db }) {
  const router = express.Router();

  // TODO (Member 4): Implement POST /api/register using bcrypt.hash(password, 10)
  router.post('/register', async (req, res) => {
    const { username, password } = req.body || {};
    if (!username || !password) {
      return res.status(400).json({ ok: false, error: 'username and password required' });
    }
    try {
      const passwordHash = await bcrypt.hash(password, 10);
      const stmt = db.prepare(
        'INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?)'
      );
      stmt.run(username.trim(), passwordHash, Date.now());
      return res.status(201).json({ ok: true, username: username.trim() });
    } catch (err) {
      return res.status(409).json({ ok: false, error: 'Username already exists' });
    }
  });

  // TODO (Member 4): Implement POST /api/login using bcrypt.compare & issue session token
  router.post('/login', async (req, res) => {
    const { username, password } = req.body || {};
    if (!username || !password) {
      return res.status(400).json({ ok: false, error: 'username and password required' });
    }
    const row = db.prepare('SELECT * FROM users WHERE username = ?').get(username.trim());
    if (!row) {
      return res.status(401).json({ ok: false, error: 'Invalid credentials' });
    }
    const valid = await bcrypt.compare(password, row.password_hash);
    if (!valid) {
      return res.status(401).json({ ok: false, error: 'Invalid credentials' });
    }
    return res.json({ ok: true, username: row.username, token: `sess-${row.username}` });
  });

  // TODO (Member 4): Implement GET /api/history?user=<username> returning full 1-to-1 + group history
  router.get('/history', (_req, res) => {
    res.json({ ok: true, messages: [] });
  });

  return router;
}

module.exports = createAuthRouter;
