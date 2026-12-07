// server/metrics.js  [Member 3]
// Live server metrics: active connections, msgs/s, bytes/s, avg latency.
// Pushes a snapshot to every open dashboard once per second over SSE.
const WINDOW_MS = 5000;        // rate window for msgs/s and bytes/s
const POLL_ALIVE_MS = 10000;   // an HTTP-poll user counts as connected if seen this recently

class Metrics {
  constructor() {
    this.wsIds = new Set();      // users with an open WebSocket
    this.pollSeen = new Map();   // user -> last poll timestamp (Protocol B)
    this.events = [];            // {t, bytes} within the rate window
    this.latencies = [];         // {t, ms}
    this.totalMsgs = 0;
    this.totalBytes = 0;
    this.sse = new Set();
    this.timer = setInterval(() => this.broadcast(), 1000);
    if (this.timer.unref) this.timer.unref();
  }

  // --- hooks called by connectionManager / protocols -----------------------
  wsConnected(id)    { this.wsIds.add(id); }
  wsDisconnected(id) { this.wsIds.delete(id); }
  pollSeenNow(id)    { this.pollSeen.set(id, Date.now()); }   // call on every GET /api/poll

  // call once per accepted message (not for duplicates). bytes = raw frame/body size.
  record({ bytes = 0, clientTs, serverTs = Date.now() } = {}) {
    const now = Date.now();
    this.events.push({ t: now, bytes });
    this.totalMsgs++;
    this.totalBytes += bytes;
    if (clientTs) this.latencies.push({ t: now, ms: Math.max(0, serverTs - clientTs) });
    if (this.latencies.length > 200) this.latencies.shift();
  }

  activeCount() {
    const now = Date.now();
    const ids = new Set(this.wsIds);
    for (const [id, t] of this.pollSeen) {
      if (now - t <= POLL_ALIVE_MS) ids.add(id); else this.pollSeen.delete(id);
    }
    return ids.size;
  }

  snapshot() {
    const now = Date.now();
    this.events = this.events.filter(e => now - e.t <= WINDOW_MS);
    const recent = this.latencies.filter(l => now - l.t <= 60000);
    const sec = WINDOW_MS / 1000;
    return {
      t: now,
      activeConnections: this.activeCount(),
      msgsPerSec: +(this.events.length / sec).toFixed(2),
      bytesPerSec: Math.round(this.events.reduce((s, e) => s + e.bytes, 0) / sec),
      avgLatencyMs: recent.length ? Math.round(recent.reduce((s, l) => s + l.ms, 0) / recent.length) : null,
      totalMsgs: this.totalMsgs,
      totalBytes: this.totalBytes,
    };
  }

  // --- HTTP ---------------------------------------------------------------
  // app.get('/api/metrics/stream', metrics.sseHandler)
  sseHandler = (req, res) => {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    res.write(`data: ${JSON.stringify(this.snapshot())}\n\n`);
    this.sse.add(res);
    req.on('close', () => this.sse.delete(res));
  };

  // app.get('/api/metrics', metrics.jsonHandler)  (handy for benchmarks)
  jsonHandler = (req, res) => res.json(this.snapshot());

  broadcast() {
    if (!this.sse.size) return;
    const payload = `data: ${JSON.stringify(this.snapshot())}\n\n`;
    for (const res of this.sse) res.write(payload);
  }
}

module.exports = new Metrics();
