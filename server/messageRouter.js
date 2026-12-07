/**
 * Message Router, Deduplication & Offline Synchronization Engine
 * Owner: Member 1 (Core Server & Reliability Lead)
 *
 * Responsibilities:
 * 1. Assign global monotonic sequence numbers (`seq`) to every accepted message.
 * 2. Deduplicate retries using unique `msgId` (guarantees zero duplicate messages).
 * 3. Persist accepted messages via SQLite (`features/database.js`) so zero messages are lost.
 * 4. Route 1-to-1 messages strictly to sender + recipient (never leaking to 3rd clients).
 * 5. Push missed messages automatically when an offline client reconnects (`seq > lastSeenSeq`).
 */

const { validateChatMessage, encodeMessage, createEnvelope, MESSAGE_TYPES } = require('../protocols/schema');

class MessageRouter {
  constructor({ db, connectionManager, metrics }) {
    this.db = db;
    this.connectionManager = connectionManager;
    this.metrics = metrics;
    this.seenMsgIds = new Set();
    this.nextSeq = 1;
  }

  /**
   * Process an incoming direct or group chat message.
   * TODO (Member 1 & Member 4): Persist to SQLite and fan out group messages to all group members.
   */
  handleIncomingMessage(msg, byteLength = 0) {
    const validationError = validateChatMessage(msg);
    if (validationError) {
      return { ok: false, error: validationError };
    }

    // Idempotent deduplication by msgId
    if (this.seenMsgIds.has(msg.msgId)) {
      return { ok: true, duplicate: true };
    }
    this.seenMsgIds.add(msg.msgId);

    const serverTs = Date.now();
    const accepted = createEnvelope({
      ...msg,
      seq: this.nextSeq++,
      serverTs,
    });

    // Update live metrics (Member 3)
    const latencyMs = msg.clientTs ? Math.max(0, serverTs - msg.clientTs) : 0;
    this.metrics.recordMessage({ bytes: byteLength, latencyMs });

    const serialized = encodeMessage(accepted);

    if (accepted.chatType === 'direct') {
      // Deliver privately to recipient and echo to sender's other devices
      this.connectionManager.sendToUser(accepted.to, serialized);
      this.connectionManager.sendToUser(accepted.from, serialized);
    } else {
      // TODO (Member 4): Look up group members in SQLite and deliver to every group member
    }

    return { ok: true, message: accepted };
  }

  /**
   * Fetch all messages missed by `username` after `lastSeenSeq`.
   * TODO (Member 1 & Member 4): Query SQLite for direct + group messages where seq > lastSeenSeq.
   */
  getMissedMessages(_username, _lastSeenSeq) {
    return [];
  }

  buildAck(msgId, seq) {
    return createEnvelope({
      type: MESSAGE_TYPES.ACK,
      msgId,
      seq,
    });
  }
}

module.exports = MessageRouter;
