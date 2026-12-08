/**
 * Real-Time Server Metrics & Statistics Tracker
 * Owner: Member 3 (Client UI & Live Dashboard Lead)
 *
 * Compatibility contract used by the current server modules:
 * - server/index.js constructs this module with `new MetricsTracker()` and
 *   calls `handleSseStream(req, res)`.
 * - server/connectionManager.js calls `setActiveConnections(count)`.
 * - server/messageRouter.js calls `recordMessage({ bytes, latencyMs })`.
 *
 * Dashboard payload fields are kept aligned with client/dashboard.html:
 * activeConnections, msgsPerSec, bytesPerSec, avgLatencyMs, totalMsgs,
 * and totalBytes.
 */

const WINDOW_MS = 5000;
const BROADCAST_INTERVAL_MS = 1000;

class MetricsTracker {
  constructor() {
    this.activeConnections = 0;
    this.totalMsgs = 0;
    this.totalBytes = 0;
    this.events = []; // { timestamp, bytes, latencyMs }
    this.sseClients = new Set();

    this.timer = setInterval(() => this.broadcastSnapshot(), BROADCAST_INTERVAL_MS);
    this.timer.unref?.();
  }

  /** Called by ConnectionManager whenever its active count changes. */
  setActiveConnections(count) {
    const parsed = Number(count);
    if (!Number.isFinite(parsed) || parsed < 0) return;

    this.activeConnections = parsed;
    this.broadcastSnapshot();
  }

  /** Called once for each accepted, non-duplicate message. */
  recordMessage({ bytes = 0, latencyMs = 0 } = {}) {
    const safeBytes = Number.isFinite(Number(bytes)) ? Math.max(0, Number(bytes)) : 0;
    const safeLatency = Number.isFinite(Number(latencyMs))
      ? Math.max(0, Number(latencyMs))
      : 0;

    this.totalMsgs += 1;
    this.totalBytes += safeBytes;
    this.events.push({
      timestamp: Date.now(),
      bytes: safeBytes,
      latencyMs: safeLatency,
    });

    this.pruneOldEvents();
    this.broadcastSnapshot();
  }

  pruneOldEvents(now = Date.now()) {
    const cutoff = now - WINDOW_MS;
    this.events = this.events.filter((event) => event.timestamp >= cutoff);
  }

  getSnapshot() {
    const now = Date.now();
    this.pruneOldEvents(now);

    const windowSeconds = WINDOW_MS / 1000;
    const bytesInWindow = this.events.reduce((sum, event) => sum + event.bytes, 0);
    const averageLatency = this.events.length
      ? this.events.reduce((sum, event) => sum + event.latencyMs, 0) / this.events.length
      : null;

    return {
      timestamp: now,
      activeConnections: this.activeConnections,
      msgsPerSec: Number((this.events.length / windowSeconds).toFixed(2)),
      bytesPerSec: Math.round(bytesInWindow / windowSeconds),
      avgLatencyMs: averageLatency === null ? null : Math.round(averageLatency),
      totalMsgs: this.totalMsgs,
      totalBytes: this.totalBytes,
    };
  }

  /** Server-Sent Events endpoint consumed by server/index.js and dashboard.html. */
  handleSseStream(req, res) {
    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    res.write(`data: ${JSON.stringify(this.getSnapshot())}\n\n`);
    this.sseClients.add(res);

    const cleanup = () => this.sseClients.delete(res);
    req.on('close', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);
  }

  broadcastSnapshot() {
    if (this.sseClients.size === 0) return;

    const payload = `data: ${JSON.stringify(this.getSnapshot())}\n\n`;
    for (const res of this.sseClients) {
      try {
        if (res.destroyed || res.writableEnded) {
          this.sseClients.delete(res);
          continue;
        }
        res.write(payload);
      } catch (_error) {
        this.sseClients.delete(res);
      }
    }
  }

  /** Stops the background timer; useful for tests and graceful shutdown. */
  shutdown() {
    if (this.timer) clearInterval(this.timer);
    this.sseClients.clear();
  }
}

module.exports = MetricsTracker;
