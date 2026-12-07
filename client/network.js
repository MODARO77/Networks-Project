/**
 * Dual-Protocol Client Network Adapter (Protocol A: WS-JSON & Protocol B: HTTP Long-Poll)
 * Owner: Member 3 (Client UI & Live Dashboard Lead)
 *
 * TODO (Member 3):
 * 1. Implement automatic exponential-backoff reconnect after airplane mode (no manual refresh).
 * 2. Track `lastSeenSeq` and send SYNC_REQ on WebSocket reconnect / ?since=<seq> on HTTP poll.
 * 3. Deduplicate incoming messages by `msgId` before passing them to app.js.
 */

class ChatNetworkClient {
  constructor({ onMessage, onStatusChange }) {
    this.onMessage = onMessage;
    this.onStatusChange = onStatusChange;
    this.protocol = 'ws';
    this.username = null;
    this.ws = null;
    this.lastSeenSeq = 0;
    this.seenMsgIds = new Set();
  }

  connect({ username, protocol = 'ws' }) {
    this.username = username;
    this.protocol = protocol;
    if (protocol === 'ws') {
      this._connectWebSocket();
    } else {
      this._startHttpLongPoll();
    }
  }

  _connectWebSocket() {
    const wsProto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    this.ws = new WebSocket(`${wsProto}//${location.host}/ws`);

    this.ws.onopen = () => {
      this.onStatusChange('online');
      this.ws.send(JSON.stringify({ type: 'AUTH', from: this.username }));
      // TODO (Member 3): Send SYNC_REQ with this.lastSeenSeq on reconnect
    };

    this.ws.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      if (msg.msgId && this.seenMsgIds.has(msg.msgId)) return;
      if (msg.msgId) this.seenMsgIds.add(msg.msgId);
      if (typeof msg.seq === 'number' && msg.seq > this.lastSeenSeq) {
        this.lastSeenSeq = msg.seq;
      }
      this.onMessage(msg);
    };

    this.ws.onclose = () => {
      this.onStatusChange('offline');
      // TODO (Member 3): Auto-reconnect timer after airplane mode
    };
  }

  _startHttpLongPoll() {
    // TODO (Member 3 & Member 2): Implement recursive fetch(`/api/poll?user=...&since=...`) loop
    this.onStatusChange('online');
  }

  sendMessage({ chatType, to, body }) {
    const envelope = {
      type: chatType === 'group' ? 'GROUP_MSG' : 'MSG',
      msgId: `${this.username}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      chatType,
      from: this.username,
      to,
      body,
      clientTs: Date.now(),
    };

    if (this.protocol === 'ws' && this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(envelope));
    } else {
      fetch('/api/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(envelope),
      });
    }
  }
}

window.ChatNetworkClient = ChatNetworkClient;
