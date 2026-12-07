// client/network.js  [Member 3]
// Dual-protocol client adapter. Same interface for both protocols:
//   Protocol A: WebSocket + JSON frames   (mode 'ws')
//   Protocol B: HTTP POST + long-polling  (mode 'http')
//
// Reliability design (oral-defense summary):
//  - Every message has a client-generated msgId. It stays in `outbox` until the
//    server ACKs it, and the whole outbox is resent after every reconnect.
//    The server dedups on msgId, so retries never create duplicates.
//  - `lastSeq` is the highest server seq RECEIVED as a message for this user.
//    On reconnect we ask for everything newer (SYNC_REQ / ?since=), so messages
//    missed while offline arrive by themselves. ACK seqs are deliberately NOT
//    used to advance lastSeq, otherwise offline messages with a lower seq
//    could be skipped.
//  - Zombie sockets (airplane mode): the server pings every 3 s; if nothing is
//    received for 8 s we drop the socket and reconnect. The browser's `online`
//    event and returning to the tab force an immediate reconnect.
class Network {
  constructor({ user, token, mode, onMessage, onAck, onStatus }) {
    Object.assign(this, { user, token, mode, onMessage, onAck, onStatus });
    this.lastSeq = Number(localStorage.getItem(this._seqKey()) || 0);
    this.outbox = new Map();    // msgId -> message awaiting ACK
    this.inflight = new Set();  // msgIds currently being POSTed (http mode)
    this.running = false;
    this.attempt = 0;
    this.status = '';
    this.kicked = false;
    this._kick = () => this.kick();
    this._vis = () => { if (document.visibilityState === 'visible') this.kick(); };
  }

  _seqKey() { return `lastSeq:${this.user}`; }
  _headers() { return { 'Content-Type': 'application/json', Authorization: `Bearer ${this.token}` }; }
  _status(s) { if (s !== this.status) { this.status = s; this.onStatus(s); } }
  _delay() { return Math.min(3000, 500 * 2 ** this.attempt++); }

  start() {
    this.running = true;
    addEventListener('online', this._kick);
    document.addEventListener('visibilitychange', this._vis);
    if (this.mode === 'ws') {
      this.watchdog = setInterval(() => {
        if (this.ws && this.ws.readyState === 1 && Date.now() - this.lastRx > 8000) this.kick();
      }, 1000);
      this._wsConnect();
    } else {
      this._pollLoop();
    }
  }

  stop() {
    this.running = false;
    removeEventListener('online', this._kick);
    document.removeEventListener('visibilitychange', this._vis);
    clearInterval(this.watchdog);
    clearTimeout(this.timer);
    if (this.abort) this.abort.abort();
    const ws = this.ws; this.ws = null; if (ws) ws.close();
  }

  // Force an immediate reconnect attempt (network came back, tab visible, dead socket).
  kick() {
    if (!this.running) return;
    this.attempt = 0;
    if (this.mode === 'ws') {
      const old = this.ws; this.ws = null; if (old) old.close();
      clearTimeout(this.timer);
      this._wsConnect();
    } else {
      this.kicked = true;
      if (this.abort) this.abort.abort();
    }
  }

  send(msg) {
    this.outbox.set(msg.msgId, msg);
    this._transmit(msg);
  }

  _flush() { for (const m of this.outbox.values()) this._transmit(m); }

  _transmit(m) {
    if (this.mode === 'ws') {
      if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(m));
    } else if (this.status === 'live' && !this.inflight.has(m.msgId)) {
      this._post(m);
    }
  }

  // ---------------- Protocol A: WebSocket + JSON ----------------
  _wsConnect() {
    if (!this.running) return;
    this._status(this.attempt ? 'offline' : 'connecting');
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/ws`);
    this.ws = ws;
    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.attempt = 0;
      this.lastRx = Date.now();
      ws.send(JSON.stringify({ type: 'AUTH', token: this.token, from: this.user }));
      ws.send(JSON.stringify({ type: 'SYNC_REQ', from: this.user, lastSeenSeq: this.lastSeq }));
      this._status('live');
      this._flush();
    };
    ws.onmessage = (e) => {
      if (this.ws !== ws) return;
      this.lastRx = Date.now();
      let m; try { m = JSON.parse(e.data); } catch { return; }
      if (m.type === 'PING') { ws.send(JSON.stringify({ type: 'PONG' })); return; }
      this._handle(m);
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this._status('offline');
      this.timer = setTimeout(() => this._wsConnect(), this._delay());
    };
    ws.onerror = () => {};  // onclose follows and handles retry
  }

  // ---------------- Protocol B: HTTP POST + long-poll ----------------
  async _pollLoop() {
    this._status('connecting');
    while (this.running) {
      this.abort = new AbortController();
      const cut = setTimeout(() => this.abort.abort(), 32000);  // server holds up to 25 s
      try {
        const url = `/api/poll?since=${this.lastSeq}&token=${encodeURIComponent(this.token)}`;
        const r = await fetch(url, { headers: this._headers(), signal: this.abort.signal });
        clearTimeout(cut);
        if (!r.ok) throw new Error(`poll ${r.status}`);
        const d = await r.json();
        const wasLive = this.status === 'live';
        this._status('live');
        this.attempt = 0;
        (d.messages || []).forEach(m => this._handle(m));
        if (!wasLive) this._flush();
      } catch (e) {
        clearTimeout(cut);
        if (!this.running) break;
        if (this.kicked) { this.kicked = false; continue; }   // abort caused by kick(): retry now
        this._status('offline');
        await new Promise(res => setTimeout(res, this._delay()));
      }
    }
  }

  async _post(m) {
    this.inflight.add(m.msgId);
    try {
      const r = await fetch('/api/messages', { method: 'POST', headers: this._headers(), body: JSON.stringify(m) });
      if (!r.ok) throw new Error(`post ${r.status}`);
      const a = await r.json();
      this._handle(a.type ? a : { type: 'ACK', msgId: m.msgId, ...a });
    } catch (e) { /* stays in outbox, resent when polling recovers */ }
    this.inflight.delete(m.msgId);
  }

  // ---------------- shared ----------------
  _handle(m) {
    switch (m.type) {
      case 'ACK':
        this.outbox.delete(m.msgId);
        this.onAck(m);
        break;
      case 'SYNC_RES':
        (m.messages || []).forEach(x => this._deliver(x));
        break;
      case 'MSG':
      case 'GROUP_MSG':
        this._deliver(m);
        break;
    }
  }

  _deliver(m) {
    if (typeof m.seq === 'number' && m.seq > this.lastSeq) {
      this.lastSeq = m.seq;
      try { localStorage.setItem(this._seqKey(), String(m.seq)); } catch {}
    }
    this.onMessage(m);   // app.js dedups by msgId
  }
}
