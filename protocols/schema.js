/**
 * Shared Day-1 Message Schema & Safe JSON Encapsulation
 * Owner: Member 2 (Protocols Lead) — Agreed by all 4 members
 *
 * Guarantees exact character preservation (Arabic, quotes, {}, |, \,
 * literal \n and \t, multiline text) via standard UTF-8 JSON framing.
 */

const MESSAGE_TYPES = Object.freeze({
  AUTH: 'AUTH',
  MSG: 'MSG',
  GROUP_MSG: 'GROUP_MSG',
  ACK: 'ACK',
  SYNC_REQ: 'SYNC_REQ',
  SYNC_RES: 'SYNC_RES',
  PING: 'PING',
  PONG: 'PONG',
  ERROR: 'ERROR',
});

const MAX_BODY_LENGTH = 4000;

/**
 * Create a standardized message envelope.
 */
function createEnvelope({
  type,
  msgId = null,
  seq = null,
  chatType = 'direct',
  from = null,
  to = null,
  body = '',
  clientTs = Date.now(),
  serverTs = Date.now(),
  extra = {},
}) {
  return {
    type,
    msgId,
    seq,
    chatType,
    from,
    to,
    body,
    clientTs,
    serverTs,
    ...extra,
  };
}

/**
 * Safely serialize an envelope to a UTF-8 JSON string.
 */
function encodeMessage(envelope) {
  return JSON.stringify(envelope);
}

/**
 * Safely parse a raw JSON payload without crashing the server on malformed input.
 */
function decodeMessage(raw) {
  try {
    const text = Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw);
    const parsed = JSON.parse(text);
    if (!parsed || !Object.values(MESSAGE_TYPES).includes(parsed.type)) {
      return { ok: false, error: 'Missing or unknown "type" field' };
    }
    return { ok: true, data: parsed, bytes: Buffer.byteLength(text, 'utf8') };
  } catch (err) {
    return { ok: false, error: `Invalid JSON: ${err.message}` };
  }
}

/**
 * Validate a chat message (direct or group) before routing.
 */
function validateChatMessage(msg) {
  if (!msg.msgId || typeof msg.msgId !== 'string') {
    return 'Missing or invalid msgId';
  }
  if (!msg.from || typeof msg.from !== 'string') {
    return 'Missing or invalid sender (from)';
  }
  if (!msg.to || typeof msg.to !== 'string') {
    return 'Missing or invalid recipient/group (to)';
  }
  if (typeof msg.body !== 'string' || msg.body.length === 0) {
    return 'Message body must be a non-empty string';
  }
  if (msg.body.length > MAX_BODY_LENGTH) {
    return `Message body is longer than ${MAX_BODY_LENGTH} characters`;
  }
  if (msg.chatType !== 'direct' && msg.chatType !== 'group') {
    return 'chatType must be "direct" or "group"';
  }
  return null;
}

module.exports = {
  MESSAGE_TYPES,
  MAX_BODY_LENGTH,
  createEnvelope,
  encodeMessage,
  decodeMessage,
  validateChatMessage,
};
