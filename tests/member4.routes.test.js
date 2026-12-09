'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { randomBytes } = require('node:crypto');
const bcrypt = require('bcryptjs');
const express = require('express');

const { initDatabase } = require('../features/database');
const createAuthRouter = require('../features/auth');
const createGroupsRouter = require('../features/groups');
const MessageRouter = require('../server/messageRouter');
const { getSessionUser } = require('../features/auth');

async function createApiContext(t) {
  const db = initDatabase(':memory:');
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use('/api', createAuthRouter({ db }));
  app.use('/api', createGroupsRouter({ db }));

  const server = http.createServer(app);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  t.after(async () => {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    db.close();
  });

  return { db, baseUrl };
}

async function request(baseUrl, route, { method = 'GET', token, body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  const response = await fetch(`${baseUrl}${route}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json();
  return { status: response.status, data };
}

async function register(baseUrl, username, password = 'Member4-Test-123!') {
  return request(baseUrl, '/api/register', {
    method: 'POST',
    body: { username, password },
  });
}

test('Member 4 authentication and group REST API integration', async (t) => {
  const { db, baseUrl } = await createApiContext(t);
  // Keep generated usernames within auth.js's 24-character limit.
  // The old timestamp + random suffix made names too long, so registration
  // correctly returned HTTP 400 and caused the later auth/FK failures to cascade.
  const suffix = randomBytes(4).toString('hex');
  const users = {
    alice: `alice_${suffix}`,
    bob: `bob_${suffix}`,
    carol: `carol_${suffix}`,
    dave: `dave_${suffix}`,
  };
  const password = 'Member4-Test-123!';
  const tokens = {};

  await t.test('registration stores bcrypt hashes and rejects invalid or duplicate usernames', async () => {
    for (const username of Object.values(users)) {
      const result = await register(baseUrl, username, password);
      assert.equal(result.status, 201);
      assert.equal(result.data.ok, true);
      assert.equal(result.data.username, username);
      assert.ok(result.data.token);
    }

    const stored = db.prepare(
      'SELECT password_hash FROM users WHERE username = ? COLLATE NOCASE'
    ).get(users.alice);
    assert.ok(stored);
    assert.notEqual(stored.password_hash, password);
    assert.match(stored.password_hash, /^\$2[aby]\$/);
    assert.equal(await bcrypt.compare(password, stored.password_hash), true);

    const duplicate = await register(baseUrl, users.alice.toUpperCase(), password);
    assert.equal(duplicate.status, 409);

    const invalidUsername = await register(baseUrl, 'bad username', password);
    assert.equal(invalidUsername.status, 400);

    const invalidPassword = await request(baseUrl, '/api/register', {
      method: 'POST',
      body: { username: `valid_${suffix}`, password: '' },
    });
    assert.equal(invalidPassword.status, 400);
  });

  await t.test('login accepts the correct password and rejects an incorrect password', async () => {
    const correct = await request(baseUrl, '/api/login', {
      method: 'POST',
      body: { username: users.alice, password },
    });
    assert.equal(correct.status, 200);
    assert.equal(correct.data.ok, true);
    assert.equal(correct.data.username, users.alice);
    assert.ok(correct.data.token);
    tokens.alice = correct.data.token;

    const incorrect = await request(baseUrl, '/api/login', {
      method: 'POST',
      body: { username: users.alice, password: 'Definitely-Wrong-Password!' },
    });
    assert.equal(incorrect.status, 401);
  });

  await t.test('history and group routes require a valid session', async () => {
    const noHistoryToken = await request(baseUrl, '/api/history');
    assert.equal(noHistoryToken.status, 401);
    const noGroupToken = await request(baseUrl, '/api/groups');
    assert.equal(noGroupToken.status, 401);

    const validHistory = await request(baseUrl, '/api/history', { token: tokens.alice });
    assert.equal(validHistory.status, 200);
    assert.equal(validHistory.data.ok, true);
    assert.deepEqual(validHistory.data.messages, []);

    const spoofedHistory = await request(
      baseUrl,
      `/api/history?user=${encodeURIComponent(users.bob)}`,
      { token: tokens.alice }
    );
    assert.equal(spoofedHistory.status, 403);
  });

  await t.test('group creation includes the creator and returns the client-compatible response shape', async () => {
    const created = await request(baseUrl, '/api/groups', {
      method: 'POST',
      token: tokens.alice,
      body: { name: 'Member 4 Test Group', members: [users.bob, users.carol] },
    });

    assert.equal(created.status, 201);
    assert.equal(created.data.ok, true);
    assert.ok(created.data.id);
    assert.equal(created.data.name, 'Member 4 Test Group');
    assert.equal(created.data.group.id, created.data.id);
    assert.deepEqual(created.data.members.slice().sort(), Object.values(users).slice(0, 3).sort());

    const rows = db.prepare(
      'SELECT username FROM group_members WHERE group_id = ? ORDER BY username'
    ).all(created.data.id).map((row) => row.username);
    assert.deepEqual(rows, created.data.members.slice().sort());

    tokens.groupId = created.data.id;
  });

  await t.test('history API returns persisted messages for the authenticated owner', async () => {
    const router = new MessageRouter({
      db,
      connectionManager: { sendToUser: () => true },
      metrics: null,
    });
    const accepted = router.handleIncomingMessage({
      type: 'MSG',
      msgId: `history_${suffix}`,
      chatType: 'direct',
      from: users.alice,
      to: users.bob,
      body: 'history API integration test',
      clientTs: Date.now(),
    });
    assert.equal(accepted.ok, true);

    const aliceHistory = await request(baseUrl, '/api/history', { token: tokens.alice });
    assert.equal(aliceHistory.status, 200);
    assert.ok(aliceHistory.data.messages.some((message) => message.msgId === accepted.message.msgId));

    const bobLogin = await request(baseUrl, '/api/login', {
      method: 'POST',
      body: { username: users.bob, password },
    });
    assert.equal(bobLogin.status, 200);
    tokens.bob = bobLogin.data.token;
    const bobHistory = await request(baseUrl, '/api/history', { token: tokens.bob });
    assert.ok(bobHistory.data.messages.some((message) => message.msgId === accepted.message.msgId));

    const carolLogin = await request(baseUrl, '/api/login', {
      method: 'POST',
      body: { username: users.carol, password },
    });
    assert.equal(carolLogin.status, 200);
    const carolHistory = await request(baseUrl, '/api/history', { token: carolLogin.data.token });
    assert.equal(carolHistory.data.messages.some((message) => message.msgId === accepted.message.msgId), false);
  });

  await t.test('group creation rejects fewer than three distinct users and unknown users', async () => {
    const tooSmall = await request(baseUrl, '/api/groups', {
      method: 'POST',
      token: tokens.alice,
      body: { name: 'Too Small', members: [users.bob] },
    });
    assert.equal(tooSmall.status, 400);

    const duplicatesOnly = await request(baseUrl, '/api/groups', {
      method: 'POST',
      token: tokens.alice,
      body: { name: 'Duplicates', members: [users.bob, users.bob.toUpperCase()] },
    });
    assert.equal(duplicatesOnly.status, 400);

    const unknown = await request(baseUrl, '/api/groups', {
      method: 'POST',
      token: tokens.alice,
      body: { name: 'Unknown Member', members: [users.bob, `missing_${suffix}`] },
    });
    assert.equal(unknown.status, 400);
  });

  await t.test('group listing returns only memberships for the authenticated user', async () => {
    const aliceGroups = await request(baseUrl, '/api/groups', { token: tokens.alice });
    assert.equal(aliceGroups.status, 200);
    assert.ok(aliceGroups.data.groups.some((group) => group.id === tokens.groupId));

    if (!tokens.bob) {
      const bobLogin = await request(baseUrl, '/api/login', {
        method: 'POST',
        body: { username: users.bob, password },
      });
      assert.equal(bobLogin.status, 200);
      tokens.bob = bobLogin.data.token;
    }

    const bobGroups = await request(baseUrl, '/api/groups', { token: tokens.bob });
    assert.equal(bobGroups.status, 200);
    assert.ok(bobGroups.data.groups.some((group) => group.id === tokens.groupId));

    const daveLogin = await request(baseUrl, '/api/login', {
      method: 'POST',
      body: { username: users.dave, password },
    });
    assert.equal(daveLogin.status, 200);
    tokens.dave = daveLogin.data.token;

    const daveGroups = await request(baseUrl, '/api/groups', { token: tokens.dave });
    assert.equal(daveGroups.status, 200);
    assert.equal(daveGroups.data.groups.length, 0);

    const spoofedGroups = await request(
      baseUrl,
      `/api/groups?user=${encodeURIComponent(users.dave)}`,
      { token: tokens.alice }
    );
    assert.equal(spoofedGroups.status, 403);
  });

  await t.test('expired sessions are rejected and removed', () => {
    const expiredToken = `expired_${suffix}`;
    const now = Date.now();
    db.prepare(
      'INSERT INTO sessions (token, username, created_at, expires_at) VALUES (?, ?, ?, ?)'
    ).run(expiredToken, users.alice, now - 10000, now - 1);

    assert.equal(getSessionUser(db, expiredToken), null);
    assert.equal(db.prepare('SELECT token FROM sessions WHERE token = ?').get(expiredToken), undefined);
  });

  await t.test('logout revokes the session token', async () => {
    const logout = await request(baseUrl, '/api/logout', {
      method: 'POST',
      token: tokens.alice,
    });
    assert.equal(logout.status, 200);
    assert.equal(logout.data.ok, true);

    const afterLogout = await request(baseUrl, '/api/history', { token: tokens.alice });
    assert.equal(afterLogout.status, 401);
  });
});
