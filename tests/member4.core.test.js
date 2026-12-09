'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const { initDatabase, getMessageHistory } = require('../features/database');
const MessageRouter = require('../server/messageRouter');

function makeDeliveryRecorder() {
  const deliveries = [];
  return {
    deliveries,
    sendToUser(username, serializedJson, rawEnvelope) {
      deliveries.push({ username, serializedJson, rawEnvelope });
      return true;
    },
  };
}

function insertUser(db, username) {
  db.prepare(
    'INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?)'
  ).run(username, 'test-hash-not-used-for-auth', Date.now());
}

test('Member 4 core storage and MessageRouter integration', async (t) => {
  const db = initDatabase(':memory:');
  t.after(() => db.close());

  await t.test('creates the required tables and enables foreign keys', () => {
    const tables = db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table'"
    ).all().map((row) => row.name);

    for (const table of ['users', 'sessions', 'groups', 'group_members', 'messages']) {
      assert.ok(tables.includes(table), `missing table: ${table}`);
    }
    assert.equal(Number(db.prepare('PRAGMA foreign_keys').get().foreign_keys), 1);
  });

  await t.test('stores and retrieves direct messages only for sender and recipient', () => {
    insertUser(db, 'alice_core');
    insertUser(db, 'bob_core');
    insertUser(db, 'carol_core');

    const connectionManager = makeDeliveryRecorder();
    const metricsEvents = [];
    const router = new MessageRouter({
      db,
      connectionManager,
      metrics: { recordMessage: (event) => metricsEvents.push(event) },
    });

    const body = 'Arabic مرحباً | braces {} | quote " | backslash \\ | literal \\n and line\nnext';
    const message = {
      type: 'MSG',
      msgId: 'core-direct-001',
      chatType: 'direct',
      from: 'alice_core',
      to: 'bob_core',
      body,
      clientTs: Date.now(),
    };

    const accepted = router.handleIncomingMessage(message);
    assert.equal(accepted.ok, true);
    assert.equal(accepted.duplicate, false);
    assert.equal(accepted.message.body, body);
    assert.ok(accepted.message.seq > 0);

    const recipients = connectionManager.deliveries.map((item) => item.username).sort();
    assert.deepEqual(recipients, ['alice_core', 'bob_core']);
    assert.equal(metricsEvents.length, 1);

    assert.equal(getMessageHistory(db, 'alice_core').length, 1);
    assert.equal(getMessageHistory(db, 'bob_core').length, 1);
    assert.equal(getMessageHistory(db, 'carol_core').length, 0);

    const duplicate = router.handleIncomingMessage(message);
    assert.equal(duplicate.ok, true);
    assert.equal(duplicate.duplicate, true);
    assert.equal(duplicate.message.seq, accepted.message.seq);
    assert.equal(connectionManager.deliveries.length, 2, 'duplicate must not be delivered again');
    assert.equal(metricsEvents.length, 1, 'duplicate must not increment metrics');
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM messages').get().count, 1);
  });

  await t.test('fans group messages out only to members and protects group history', () => {
    insertUser(db, 'dave_core');
    const groupId = randomUUID();
    const now = Date.now();
    db.prepare(
      'INSERT INTO groups (id, name, created_by, created_at) VALUES (?, ?, ?, ?)'
    ).run(groupId, 'Core Test Group', 'alice_core', now);

    const insertMember = db.prepare(
      'INSERT INTO group_members (group_id, username, joined_at) VALUES (?, ?, ?)'
    );
    for (const username of ['alice_core', 'bob_core', 'carol_core']) {
      insertMember.run(groupId, username, now);
    }

    const connectionManager = makeDeliveryRecorder();
    const router = new MessageRouter({ db, connectionManager, metrics: null });
    const groupMessage = {
      type: 'GROUP_MSG',
      msgId: 'core-group-001',
      chatType: 'group',
      from: 'alice_core',
      to: groupId,
      body: 'group-only message',
      clientTs: Date.now(),
    };

    const accepted = router.handleIncomingMessage(groupMessage);
    assert.equal(accepted.ok, true);
    assert.equal(accepted.message.chatType, 'group');
    assert.deepEqual(
      connectionManager.deliveries.map((item) => item.username).sort(),
      ['alice_core', 'bob_core', 'carol_core']
    );
    assert.equal(getMessageHistory(db, 'bob_core').some((item) => item.msgId === groupMessage.msgId), true);
    assert.equal(getMessageHistory(db, 'dave_core').some((item) => item.msgId === groupMessage.msgId), false);

    const outsiderMessage = {
      ...groupMessage,
      msgId: 'core-group-outsider-001',
      from: 'dave_core',
    };
    const rejected = router.handleIncomingMessage(outsiderMessage);
    assert.equal(rejected.ok, false);
    assert.match(rejected.error, /not a member/i);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM messages WHERE msg_id = ?')
      .get(outsiderMessage.msgId).count, 0);
  });

  await t.test('history pagination returns only messages with a higher sequence', () => {
    const history = getMessageHistory(db, 'alice_core');
    assert.ok(history.length >= 2);
    const firstSeq = history[0].seq;
    const later = getMessageHistory(db, 'alice_core', firstSeq);
    assert.ok(later.every((message) => message.seq > firstSeq));
    assert.ok(later.length < history.length);
  });

  await t.test('rejects invalid history cursor and blank username', () => {
    assert.throws(() => getMessageHistory(db, 'alice_core', -1), /non-negative integer/i);
    assert.throws(() => getMessageHistory(db, 'alice_core', 1.5), /non-negative integer/i);
    assert.throws(() => getMessageHistory(db, '', 0), /username is required/i);
  });
});

test('Member 4 persistence survives closing and reopening the SQLite database', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'csen503-member4-'));
  const dbPath = path.join(tempDir, 'chat.db');
  let db;

  try {
    db = initDatabase(dbPath);
    insertUser(db, 'persist_alice');
    insertUser(db, 'persist_bob');
    const groupId = randomUUID();
    const now = Date.now();
    db.prepare(
      'INSERT INTO groups (id, name, created_by, created_at) VALUES (?, ?, ?, ?)'
    ).run(groupId, 'Persistent Group', 'persist_alice', now);
    const insertMember = db.prepare(
      'INSERT INTO group_members (group_id, username, joined_at) VALUES (?, ?, ?)'
    );
    insertMember.run(groupId, 'persist_alice', now);
    insertMember.run(groupId, 'persist_bob', now);

    const router = new MessageRouter({
      db,
      connectionManager: makeDeliveryRecorder(),
      metrics: null,
    });
    const persistedMessage = {
      type: 'GROUP_MSG',
      msgId: 'persist-group-001',
      chatType: 'group',
      from: 'persist_alice',
      to: groupId,
      body: 'must survive database restart',
      clientTs: Date.now(),
    };
    const accepted = router.handleIncomingMessage(persistedMessage);
    assert.equal(accepted.ok, true);
    db.close();
    db = null;

    db = initDatabase(dbPath);
    const bobHistory = getMessageHistory(db, 'persist_bob');
    assert.equal(bobHistory.length, 1);
    assert.equal(bobHistory[0].msgId, 'persist-group-001');
    assert.equal(bobHistory[0].body, 'must survive database restart');

    const restartedRouter = new MessageRouter({
      db,
      connectionManager: makeDeliveryRecorder(),
      metrics: null,
    });
    const duplicateAfterRestart = restartedRouter.handleIncomingMessage(persistedMessage);
    assert.equal(duplicateAfterRestart.ok, true);
    assert.equal(duplicateAfterRestart.duplicate, true);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM messages').get().count, 1);
  } finally {
    if (db) db.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
