/**
 * Connection Manager & Graceful Disconnect Detector
 * Owner: Member 1 (Core Server, Connections & Reliability Lead)
 *
 * Rubric items handled here:
 * - All clients successfully connect to the server (1 pt)
 * - Support for simultaneous multiple client connections (1 pt)
 * - Server gracefully handles closed sockets without disrupting others,
 *   updating active-connection count in < 10 seconds (1 pt)
 *
 * Design notes (for Oral Defense):
 * - Uses Map<username, Set<ws>> so one user can log in from multiple devices at once.
 * - Runs a 3-second WebSocket ping/pong heartbeat: if a phone goes into airplane mode
 *   or closes its tab abruptly, the missed pong causes terminate() on the next tick (~3–6s),
 *   dropping the active-connection count well under the 10-second rubric limit.
 * - Also tracks HTTP Long-Polling clients (Protocol B) with an 8-second staleness window
 *   so live active-connection metrics stay accurate in both protocols.
 */

const HEARTBEAT_INTERVAL_MS = 3000; // Ping every 3s -> dead sockets removed in 3–6s (<10s rule)
const HTTP_SESSION_TTL_MS = 8000;   // Drop idle/offline HTTP-poll clients within 8s (<10s rule)
const PING_FRAME = JSON.stringify({ type: 'PING' });

class ConnectionManager {
  constructor({ metrics }) {
    this.metrics = metrics;

    // Protocol A (WebSocket): Map<username, Set<ws>>
    this.wsClients = new Map();

    // Protocol B (HTTP Long-Poll):
    // Map<username, Set<{ res, timer, since }>> waiting for the next message
    this.pollWaiters = new Map();
    // Map<clientKey, { username, lastSeen }> for active HTTP-poll connection counting
    this.httpSessions = new Map();

    this._heartbeatTimer = null;
    this._httpCleanupTimer = setInterval(() => this._pruneStaleHttpSessions(), 2000);
    this._httpCleanupTimer.unref();
  }

  // =========================================================================
  // Protocol A: WebSocket Connections
  // =========================================================================

  /**
   * Register an authenticated WebSocket connection for `username`.
   */
  addClient(username, ws) {
    if (!this.wsClients.has(username)) {
      this.wsClients.set(username, new Set());
    }
    ws.isAlive = true;
    ws.username = username;
    this.wsClients.get(username).add(ws);
    this._syncMetrics();
    console.log(`[ConnectionManager] + Connected: ${username} (active: ${this.getActiveCount()})`);
  }

  /**
   * Mark a WebSocket alive after receiving either a native WS pong or JSON PONG frame.
   */
  markAlive(ws) {
    if (ws) ws.isAlive = true;
  }

  /**
   * Gracefully remove a closed or timed-out WebSocket without affecting other clients.
   */
  removeClient(username, ws, reason = 'closed') {
    const sockets = this.wsClients.get(username);
    if (!sockets) return;
    const removed = sockets.delete(ws);
    if (sockets.size === 0) {
      this.wsClients.delete(username);
    }
    if (removed) {
      this._syncMetrics();
      console.log(
        `[ConnectionManager] - Disconnected: ${username} (${reason}, active: ${this.getActiveCount()})`
      );
    }
  }

  /**
   * Start 3-second ping/pong heartbeat loop on the WebSocketServer.
   * Sends both a native WS ping frame (for dead-TCP detection) and a JSON PING frame
   * (so browser clients' 8-second silence watchdog stays alive when idle).
   * Detects silent drops (e.g. airplane mode) in 3–6 seconds without blocking other clients.
   */
  startHeartbeat(wss) {
    if (this._heartbeatTimer) clearInterval(this._heartbeatTimer);

    this._heartbeatTimer = setInterval(() => {
      for (const ws of wss.clients) {
        if (ws.isAlive === false) {
          // Missed previous pong -> connection is dead (e.g., airplane mode)
          if (ws.username) {
            this.removeClient(ws.username, ws, 'heartbeat timeout');
          }
          try {
            ws.terminate();
          } catch (_err) {
            // Ignore cleanup errors on already-broken sockets
          }
          continue;
        }

        ws.isAlive = false;
        try {
          ws.ping();
          if (ws.readyState === 1) {
            ws.send(PING_FRAME);
          }
        } catch (_err) {
          if (ws.username) {
            this.removeClient(ws.username, ws, 'ping send error');
          }
          try {
            ws.terminate();
          } catch (_e) {
            // Ignore
          }
        }
      }
    }, HEARTBEAT_INTERVAL_MS);

    this._heartbeatTimer.unref();
  }

  // =========================================================================
  // Protocol B: HTTP Long-Polling Sessions & Waiters
  // =========================================================================

  /**
   * Mark an HTTP Long-Poll client as active and optionally register an open poll response.
   */
  touchHttpSession(username, clientId = 'default') {
    const key = `${username}::${clientId}`;
    const isNew = !this.httpSessions.has(key);
    this.httpSessions.set(key, { username, lastSeen: Date.now() });
    if (isNew) {
      this._syncMetrics();
    }
  }

  /**
   * Register an open GET /api/poll response so it wakes up immediately when a message arrives.
   */
  addPollWaiter(username, waiter) {
    if (!this.pollWaiters.has(username)) {
      this.pollWaiters.set(username, new Set());
    }
    this.pollWaiters.get(username).add(waiter);
    this.touchHttpSession(username, waiter.clientId);
  }

  /**
   * Remove a finished or aborted HTTP Long-Poll waiter.
   */
  removePollWaiter(username, waiter) {
    const waiters = this.pollWaiters.get(username);
    if (!waiters) return;
    waiters.delete(waiter);
    if (waiters.size === 0) {
      this.pollWaiters.delete(username);
    }
  }

  /**
   * Drop HTTP-poll clients that stopped polling (closed tab or airplane mode) within <10s.
   */
  _pruneStaleHttpSessions() {
    const now = Date.now();
    let changed = false;
    for (const [key, session] of this.httpSessions.entries()) {
      // If user has an actively open poll waiter, keep session alive
      const hasOpenWaiter = this.pollWaiters.has(session.username);
      if (!hasOpenWaiter && now - session.lastSeen > HTTP_SESSION_TTL_MS) {
        this.httpSessions.delete(key);
        changed = true;
      }
    }
    if (changed) {
      this._syncMetrics();
    }
  }

  // =========================================================================
  // Unified Non-Blocking Delivery & Active Count
  // =========================================================================

  /**
   * Deliver a message to all active connections for `username` (both WS and HTTP Long-Poll).
   * Wraps each send in try/catch so one broken socket never delays or crashes other clients.
   */
  sendToUser(username, serializedJson, rawEnvelope) {
    let delivered = false;

    // 1. Push immediately to all active WebSocket connections for this user
    const sockets = this.wsClients.get(username);
    if (sockets) {
      for (const ws of Array.from(sockets)) {
        try {
          if (ws.readyState === 1) { // WebSocket.OPEN === 1
            ws.send(serializedJson);
            delivered = true;
          } else {
            this.removeClient(username, ws);
          }
        } catch (_err) {
          this.removeClient(username, ws);
          try {
            ws.terminate();
          } catch (_e) {
            // Ignore
          }
        }
      }
    }

    // 2. Wake up any open HTTP Long-Poll waiters for this user immediately
    const waiters = this.pollWaiters.get(username);
    if (waiters && waiters.size > 0) {
      for (const waiter of Array.from(waiters)) {
        clearTimeout(waiter.timer);
        this.removePollWaiter(username, waiter);
        try {
          if (!waiter.res.headersSent) {
            waiter.res.json({ ok: true, messages: [rawEnvelope] });
            delivered = true;
          }
        } catch (_err) {
          // Client disconnected mid-response; ignore safely
        }
      }
    }

    return delivered;
  }

  /**
   * Total active connections across both WebSocket and HTTP Long-Poll clients.
   */
  getActiveCount() {
    let wsCount = 0;
    for (const set of this.wsClients.values()) {
      wsCount += set.size;
    }
    return wsCount + this.httpSessions.size;
  }

  /**
   * Return sorted list of currently online usernames.
   */
  getOnlineUsers() {
    const users = new Set(this.wsClients.keys());
    for (const session of this.httpSessions.values()) {
      users.add(session.username);
    }
    return Array.from(users).sort();
  }

  _syncMetrics() {
    if (this.metrics) {
      this.metrics.setActiveConnections(this.getActiveCount());
    }
  }

  /**
   * Cleanly stop background timers (useful for graceful shutdown and unit tests).
   */
  shutdown() {
    if (this._heartbeatTimer) clearInterval(this._heartbeatTimer);
    if (this._httpCleanupTimer) clearInterval(this._httpCleanupTimer);
  }
}

module.exports = ConnectionManager;
