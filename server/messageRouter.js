/**
 * Message Router, Deduplication & Offline Synchronization Engine
 * Owner: Member 1 (Core Server, Connections & Reliability Lead)
 *
 * Rubric items handled here:
 * - Instant synchronization when clients reconnect from offline mode (1 pt)
 * - No message loss (online & airplane mode) (1 pt)
 * - No message duplication (online & airplane mode) (1 pt)
 * - Bi-directional message exchange with strict recipient isolation (1 pt)
 * - Persistent storage integration (survives server restarts with zero loss)
 *
 * Design notes (for Oral Defense):
 * - Every accepted message is written to SQLite first, which assigns a strictly monotonic
 *   INTEGER PRIMARY KEY (`seq`) and enforces UNIQUE(`msg_id`) to block duplicates even across restarts.
 * - Direct messages are routed ONLY to `from` and `to` (never broadcast to uninvolved clients).
 * - Group messages are fanned out ONLY to members stored in `group_members` for that `groupId`.
 * - When an offline client reconnects, `getMissedMessages(username, lastSeenSeq)` returns
 *   every direct + group message with `seq > lastSeenSeq` in exact `seq ASC` order.
 */

const {
  MESSAGE_TYPES,
  validateChatMessage,
  encodeMessage,
  createEnvelope,
} = require('../protocols/schema');

class MessageRouter {
  constructor({ db, connectionManager, metrics }) {
    this.db = db;
    this.connectionManager = connectionManager;
    this.metrics = metrics;

    // Prepared statements for fast, SQL-injection-safe persistence and queries
    this.stmtFindByMsgId = this.db.prepare(
      'SELECT seq, msg_id, chat_type, sender, target, body, client_ts, server_ts FROM messages WHERE msg_id = ?'
    );

    this.stmtInsertMessage = this.db.prepare(`
      INSERT INTO messages (msg_id, chat_type, sender, target, body, client_ts, server_ts)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    this.stmtFindUser = this.db.prepare(
      'SELECT username FROM users WHERE username = ? COLLATE NOCASE'
    );

    this.stmtGetGroupMembers = this.db.prepare(
      'SELECT username FROM group_members WHERE group_id = ?'
    );

    this.stmtGetGroupName = this.db.prepare(
      'SELECT name FROM groups WHERE id = ?'
    );

    this.stmtGetMissedMessages = this.db.prepare(`
      SELECT seq, msg_id, chat_type, sender, target, body, client_ts, server_ts
      FROM messages
      WHERE seq > ?
        AND (
          (chat_type = 'direct' AND (sender = ? COLLATE NOCASE OR target = ? COLLATE NOCASE))
          OR
          (chat_type = 'group' AND target IN (
            SELECT group_id FROM group_members WHERE username = ? COLLATE NOCASE
          ))
        )
      ORDER BY seq ASC
    `);
  }

  /**
   * Convert a SQLite row back into the standard shared JSON message envelope.
   */
  _rowToEnvelope(row) {
    const groupName =
      row.chat_type === 'group' ? this.stmtGetGroupName.get(row.target)?.name : undefined;
    return createEnvelope({
      type: row.chat_type === 'group' ? MESSAGE_TYPES.GROUP_MSG : MESSAGE_TYPES.MSG,
      msgId: row.msg_id,
      seq: Number(row.seq),
      chatType: row.chat_type,
      from: row.sender,
      to: row.target,
      body: row.body,
      clientTs: Number(row.client_ts),
      serverTs: Number(row.server_ts),
      extra: groupName ? { groupName } : {},
    });
  }

  /**
   * Validate, deduplicate, persist, and deliver an incoming direct or group message.
   */
  handleIncomingMessage(msg, byteLength = 0) {
    const validationError = validateChatMessage(msg);
    if (validationError) {
      return { ok: false, error: validationError };
    }

    // 1. Idempotent deduplication check against SQLite (survives server restarts too!)
    const existing = this.stmtFindByMsgId.get(msg.msgId);
    if (existing) {
      return {
        ok: true,
        duplicate: true,
        message: this._rowToEnvelope(existing),
      };
    }

    // 1b. Resolve canonical username casing so direct chats and SQLite foreign keys stay consistent
    const senderRow = this.stmtFindUser.get(msg.from.trim());
    if (!senderRow) {
      return { ok: false, error: `Unknown sender "${msg.from}"` };
    }
    const sender = senderRow.username;

    let target = msg.to.trim();
    let groupRecipients = null;

    // 2. Verify recipient or group membership before persisting
    if (msg.chatType === 'direct') {
      const targetRow = this.stmtFindUser.get(target);
      if (targetRow) {
        target = targetRow.username;
      }
    } else {
      const rows = this.stmtGetGroupMembers.all(target);
      if (rows.length === 0) {
        return { ok: false, error: `Group "${target}" does not exist or has no members` };
      }
      groupRecipients = rows.map((r) => r.username);
      if (!groupRecipients.some((u) => u.toLowerCase() === sender.toLowerCase())) {
        return { ok: false, error: `User "${sender}" is not a member of group "${target}"` };
      }
    }

    // 3. Persist message to SQLite (guarantees durability + atomic monotonic seq number)
    const serverTs = Date.now();
    const clientTs = Number(msg.clientTs) || serverTs;
    let insertResult;
    try {
      insertResult = this.stmtInsertMessage.run(
        msg.msgId,
        msg.chatType,
        sender,
        target,
        msg.body,
        clientTs,
        serverTs
      );
    } catch (err) {
      // Handle race-condition duplicate msgId or DB constraint error without crashing the server
      if (/UNIQUE constraint failed/i.test(String(err.message))) {
        const raceRow = this.stmtFindByMsgId.get(msg.msgId);
        if (raceRow) {
          return { ok: true, duplicate: true, message: this._rowToEnvelope(raceRow) };
        }
      }
      return { ok: false, error: `Could not persist message: ${err.message}` };
    }

    const groupName =
      msg.chatType === 'group' ? this.stmtGetGroupName.get(target)?.name : undefined;

    const accepted = createEnvelope({
      type: msg.chatType === 'group' ? MESSAGE_TYPES.GROUP_MSG : MESSAGE_TYPES.MSG,
      msgId: msg.msgId,
      seq: Number(insertResult.lastInsertRowid),
      chatType: msg.chatType,
      from: sender,
      to: target,
      body: msg.body,
      clientTs,
      serverTs,
      extra: groupName ? { groupName } : {},
    });

    // 4. Update live server metrics (throughput + latency)
    const payloadBytes = byteLength || Buffer.byteLength(encodeMessage(accepted), 'utf8');
    const latencyMs = Math.max(0, serverTs - clientTs);
    if (this.metrics) {
      this.metrics.recordMessage({ bytes: payloadBytes, latencyMs });
    }

    // 5. Deliver immediately to online target(s); offline targets catch up via getMissedMessages()
    const serialized = encodeMessage(accepted);
    if (accepted.chatType === 'direct') {
      this.connectionManager.sendToUser(accepted.to, serialized, accepted);
      if (accepted.from !== accepted.to) {
        this.connectionManager.sendToUser(accepted.from, serialized, accepted);
      }
    } else {
      // Group fan-out: deliver once to every group member
      for (const memberUsername of groupRecipients) {
        this.connectionManager.sendToUser(memberUsername, serialized, accepted);
      }
    }

    return { ok: true, duplicate: false, message: accepted };
  }

  /**
   * Fetch all direct and group messages missed by `username` after `lastSeenSeq`.
   * Used automatically upon WebSocket reconnect (SYNC_REQ) and HTTP Long-Polling (?since=seq).
   */
  getMissedMessages(username, lastSeenSeq = 0) {
    const safeSeq = Number.isFinite(Number(lastSeenSeq)) ? Number(lastSeenSeq) : 0;
    const rows = this.stmtGetMissedMessages.all(safeSeq, username, username, username);
    return rows.map((row) => this._rowToEnvelope(row));
  }

  /**
   * Build a standard ACK envelope confirming server persistence & assigned seq.
   */
  buildAck(msgId, seq) {
    return createEnvelope({
      type: MESSAGE_TYPES.ACK,
      msgId,
      seq,
    });
  }
}

module.exports = MessageRouter;
