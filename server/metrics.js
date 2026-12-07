/**
 * Real-Time Server Metrics & Statistics Tracker
 * Owner: Member 3 (Client UI & Live Dashboard Lead)
 *
 * Tracks at least 3 live metrics for /dashboard.html (rubric requires 2+ updating live without reload):
 * 1. Active Connections
 * 2. Throughput (messages/sec and bytes/sec over a sliding 5-second window)
 * 3. Average Latency (ms)
 */

class MetricsTracker {
  constructor() {
    this.activeConnections = 0;
    this.totalMessages = 0;
    this.totalBytes = 0;
    this.recentEvents = []; // { ts, bytes, latencyMs }
    this.sseClients = new Set();

    // Broadcast metrics snapshot every 1 second to connected dashboard tabs
    setInterval(() => this.broadcastSnapshot(), 1000).unref();
  }

  setActiveConnections(count) {
    this.activeConnections = count;
    this.broadcastSnapshot();
  }

  recordMessage({ bytes = 0, latencyMs = 0 }) {
    const now = Date.now();
    this.totalMessages += 1;
    this.totalBytes += bytes;
    this.recentEvents.push({ ts: now, bytes, latencyMs });
    this.pruneOldEvents(now);
    this.broadcastSnapshot();
  }

  pruneOldEvents(now) {
    const cutoff = now - 5000;
    while (this.recentEvents.length > 0 && this.recentEvents[0].ts < cutoff) {
      this.recentEvents.shift();
    }
  }

  getSnapshot() {
    const now = Date.now();
    this.pruneOldEvents(now);
    const windowSec = 5;
    const msgPerSec = Number((this.recentEvents.length / windowSec).toFixed(2));
    const bytesInWindow = this.recentEvents.reduce((sum, e) => sum + e.bytes, 0);
    const bytesPerSec = Math.round(bytesInWindow / windowSec);
    const avgLatencyMs =
      this.recentEvents.length > 0
        ? Number(
            (
              this.recentEvents.reduce((sum, e) => sum + e.latencyMs, 0) /
              this.recentEvents.length
            ).toFixed(1)
          )
        : 0;

    return {
      ts: now,
      activeConnections: this.activeConnections,
      totalMessages: this.totalMessages,
      totalBytes: this.totalBytes,
      msgPerSec,
      bytesPerSec,
      avgLatencyMs,
    };
  }

  /**
   * Server-Sent Events (SSE) stream for client/dashboard.html (live updates without reload).
   */
  handleSseStream(req, res) {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    this.sseClients.add(res);
    res.write(`data: ${JSON.stringify(this.getSnapshot())}\n\n`);

    req.on('close', () => {
      this.sseClients.delete(res);
    });
  }

  broadcastSnapshot() {
    if (this.sseClients.size === 0) return;
    const data = `data: ${JSON.stringify(this.getSnapshot())}\n\n`;
    for (const res of this.sseClients) {
      try {
        res.write(data);
      } catch (_err) {
        this.sseClients.delete(res);
      }
    }
  }
}

module.exports = MetricsTracker;
