// Member 2: tests for the shared message format.
const test = require('node:test');
const assert = require('node:assert');
const {
  MAX_BODY_LENGTH,
  createEnvelope,
  encodeMessage,
  decodeMessage,
  validateChatMessage,
} = require('../protocols/schema');

const sample = createEnvelope({
  type: 'MSG',
  msgId: 'id-1',
  from: 'adam',
  to: 'sara',
  body: 'Hello مرحبا | "ok" {} \\ \\n \\t\nsecond line',
});

test('special characters survive a round trip', () => {
  const decoded = decodeMessage(Buffer.from(encodeMessage(sample)));
  assert.strictEqual(decoded.data.body, sample.body);
});

test('bad input is rejected without crashing', () => {
  for (const raw of ['not json', '[]', 'null', '{"type":"NOPE"}']) {
    assert.strictEqual(decodeMessage(raw).ok, false);
  }
});

test('a complete message is accepted', () => {
  assert.strictEqual(validateChatMessage(sample), null);
});

test('missing, empty or oversized fields are rejected', () => {
  const bad = [{ msgId: '' }, { to: '' }, { body: '' }, { chatType: 'other' },
    { body: 'x'.repeat(MAX_BODY_LENGTH + 1) }];
  for (const change of bad) {
    assert.notStrictEqual(validateChatMessage({ ...sample, ...change }), null);
  }
});
