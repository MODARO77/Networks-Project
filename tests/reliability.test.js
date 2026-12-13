/**
 * Automated Core Reliability & Persistence Test Suite
 * Owner: Member 1 (Core Server, Connections & Reliability Lead)
 *
 * Run with: npm test
 * Verifies core messaging reliability guarantees in isolation using a temporary SQLite DB:
 *  1. Simultaneous multiple client connections & non-blocking silent clients
 *  2. Special-character UTF-8 JSON encapsulation (Arabic, quotes, {}, |, \, \n, \t, multiline)
 *  3. Bi-directional 1-to-1 privacy isolation
 *  4. Idempotent deduplication by msgId (zero duplicates)
 *  5. Offline airplane-mode synchronization (zero gaps, exact ordering)
 *  6. Group chat fan-out, non-member isolation & offline group catch-up
 *  7. Graceful handling of broken/closed sockets without disrupting other clients
 *  8. Server restart persistence (accepted messages survive DB reopen)
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { initDatabase } = require('../features/database');
const ConnectionManager = require('../server/connectionManager');
const MessageRouter = require('../server/messageRouter');
const MetricsTracker = require('../server/metrics');

function createMockSocket(shouldFail = false) {
  return {
    readyState: 1,
    isAlive: true,
    received: [],
    terminated: false,
    send(payload) {
      if (shouldFail) throw new Error('ECONNRESET');
      this.received.push(JSON.parse(payload));
    },
    ping() {},
    terminate() {
      this.terminated = true;
      this.readyState = 3;
    },
  };
}

function cleanupDbFiles(dbPath) {
  for (const suffix of ['', '-wal', '-shm']) {
    const file = dbPath + suffix;
    if (fs.existsSync(file)) fs.unlinkSync(file);
  }
}

function runTests() {
  const dbPath = path.join(os.tmpdir(), `csen503-reliability-${Date.now()}.db`);
  cleanupDbFiles(dbPath);

  let db = initDatabase(dbPath);
  const metrics = new MetricsTracker();
  const cm = new ConnectionManager({ metrics });
  let router = new MessageRouter({ db, connectionManager: cm, metrics });

  // Seed 4 registered users (matching Member 4's foreign-key schema)
  const insertUser = db.prepare(
    'INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?)'
  );
  for (const u of ['alice', 'bob', 'carol', 'dave']) {
    insertUser.run(u, 'hashed_pw_placeholder', Date.now());
  }

  try {
    // Test 1: Simultaneous multiple connections (4 clients online, Alice silent)
    const wsAlice = createMockSocket();
    const wsBob = createMockSocket();
    const wsCarol = createMockSocket();
    const wsDave = createMockSocket();
    cm.addClient('alice', wsAlice);
    cm.addClient('bob', wsBob);
    cm.addClient('carol', wsCarol);
    cm.addClient('dave', wsDave);
    assert.strictEqual(cm.getActiveCount(), 4, 'All 4 clients should be active');

    // Test 2 & 3: Special-character encapsulation + 1-to-1 privacy isolation
    const specialBody = 'مرحبا "quotes" {braces} | pipe \\ slash literal \\n \\t\nsecond line';
    const res1 = router.handleIncomingMessage({
      type: 'MSG',
      msgId: 'msg-special-1',
      chatType: 'direct',
      from: 'bob',
      to: 'carol',
      body: specialBody,
      clientTs: Date.now(),
    });
    assert.strictEqual(res1.ok, true);
    assert.strictEqual(wsCarol.received.length, 1);
    assert.strictEqual(wsCarol.received[0].body, specialBody, 'Special chars must arrive verbatim');
    assert.strictEqual(wsAlice.received.length, 0, 'Silent client Alice must not receive Bob->Carol');
    assert.strictEqual(wsDave.received.length, 0, 'Uninvolved Dave must not receive Bob->Carol');

    // Test 4: Idempotent deduplication by msgId
    const dupRes = router.handleIncomingMessage({
      type: 'MSG',
      msgId: 'msg-special-1',
      chatType: 'direct',
      from: 'bob',
      to: 'carol',
      body: specialBody,
      clientTs: Date.now(),
    });
    assert.strictEqual(dupRes.ok, true);
    assert.strictEqual(dupRes.duplicate, true, 'Retried msgId must be flagged as duplicate');
    assert.strictEqual(wsCarol.received.length, 1, 'Duplicate must never be delivered twice');

    // Test 5: Offline airplane-mode sync (Bob disconnects; Alice sends 1..5; Bob reconnects)
    const bobLastSeq = res1.message.seq;
    cm.removeClient('bob', wsBob, 'airplane mode');
    assert.strictEqual(cm.getActiveCount(), 3);

    for (let i = 1; i <= 5; i++) {
      const r = router.handleIncomingMessage({
        type: 'MSG',
        msgId: `offline-num-${i}`,
        chatType: 'direct',
        from: 'alice',
        to: 'bob',
        body: String(i),
        clientTs: Date.now(),
      });
      assert.strictEqual(r.ok, true);
    }
    const missedDirect = router.getMissedMessages('bob', bobLastSeq);
    assert.deepStrictEqual(
      missedDirect.map((m) => m.body),
      ['1', '2', '3', '4', '5'],
      'Offline client must receive all missed messages in exact order with no gaps or repeats'
    );

    // Test 6: Group chat fan-out, non-member isolation & offline group catch-up
    db.prepare('INSERT INTO groups (id, name, created_by, created_at) VALUES (?, ?, ?, ?)').run(
      'grp-1',
      'CSEN503-Team',
      'alice',
      Date.now()
    );
    const addMember = db.prepare(
      'INSERT INTO group_members (group_id, username, joined_at) VALUES (?, ?, ?)'
    );
    for (const member of ['alice', 'bob', 'carol']) {
      addMember.run('grp-1', member, Date.now());
    }

    const grpRes = router.handleIncomingMessage({
      type: 'GROUP_MSG',
      msgId: 'grp-msg-1',
      chatType: 'group',
      from: 'alice',
      to: 'grp-1',
      body: 'Group announcement',
      clientTs: Date.now(),
    });
    assert.strictEqual(grpRes.ok, true);
    assert.strictEqual(
      wsCarol.received.some((m) => m.chatType === 'group' && m.body === 'Group announcement'),
      true,
      'Online group member Carol must receive group message'
    );
    assert.strictEqual(wsDave.received.length, 0, 'Non-member Dave must not receive group message');

    const bobMissedAll = router.getMissedMessages('bob', bobLastSeq);
    assert.strictEqual(bobMissedAll.length, 6, 'Offline Bob must catch up on 5 direct + 1 group msg');
    assert.strictEqual(bobMissedAll[5].chatType, 'group');

    // Test 7: Graceful handling of broken socket without disrupting other sockets
    const brokenSocket = createMockSocket(true);
    cm.addClient('carol', brokenSocket);
    const afterBroken = router.handleIncomingMessage({
      type: 'MSG',
      msgId: 'after-broken-1',
      chatType: 'direct',
      from: 'alice',
      to: 'carol',
      body: 'Still online!',
      clientTs: Date.now(),
    });
    assert.strictEqual(afterBroken.ok, true);
    assert.strictEqual(brokenSocket.terminated, true, 'Broken socket should be terminated cleanly');
    assert.strictEqual(
      wsCarol.received.some((m) => m.body === 'Still online!'),
      true,
      'Healthy sockets must continue receiving messages normally'
    );

    // Test 8: Server restart persistence (reopen SQLite file and verify durability + dedup)
    db.close();
    db = initDatabase(dbPath);
    router = new MessageRouter({ db, connectionManager: cm, metrics });

    const persisted = router.getMissedMessages('bob', 0);
    assert.strictEqual(persisted.length >= 7, true, 'Accepted messages must survive server restart');

    const postRestartDup = router.handleIncomingMessage({
      type: 'MSG',
      msgId: 'msg-special-1',
      chatType: 'direct',
      from: 'bob',
      to: 'carol',
      body: specialBody,
      clientTs: Date.now(),
    });
    assert.strictEqual(
      postRestartDup.duplicate,
      true,
      'Deduplication by msgId must still work after server restart'
    );

    console.log('✅ ALL 8 CORE RELIABILITY & PERSISTENCE TESTS PASSED!');
  } finally {
    cm.shutdown();
    try {
      db.close();
    } catch (_err) {
      // Ignore
    }
    cleanupDbFiles(dbPath);
  }
}

runTests();
