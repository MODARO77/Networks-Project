/**
 * Connection Manager & Graceful Disconnect Detector
 * Owner: Member 1 (Core Server & Reliability Lead)
 *
 * Responsibilities:
 * 1. Track all active client connections (WebSocket and HTTP Long-Poll) simultaneously.
 * 2. Run a 3-second heartbeat ping / 6-second timeout so airplane-mode phones or closed tabs
 *    drop from the active-connection count within <10 seconds without affecting other clients.
 */

class ConnectionManager {
  constructor({ metrics }) {
    this.metrics = metrics;
    // Map<username, Set<connectionObject>> (supports multi-device login)
    this.clients = new Map();
    // Map<username, Array<res>> for HTTP Long-Polling waiters
    this.pollWaiters = new Map();
  }

  /**
   * Register an active client connection (WS or HTTP session).
   */
  addClient(username, connection) {
    if (!this.clients.has(username)) {
      this.clients.set(username, new Set());
    }
    this.clients.get(username).add(connection);
    this.metrics.setActiveConnections(this.getActiveCount());
  }

  /**
   * Remove a disconnected client gracefully without affecting others.
   */
  removeClient(username, connection) {
    const set = this.clients.get(username);
    if (!set) return;
    set.delete(connection);
    if (set.size === 0) {
      this.clients.delete(username);
    }
    this.metrics.setActiveConnections(this.getActiveCount());
  }

  /**
   * Return total active client connections across all users.
   */
  getActiveCount() {
    let count = 0;
    for (const set of this.clients.values()) {
      count += set.size;
    }
    return count;
  }

  /**
   * Deliver a serialized JSON payload to all active sockets for `username`.
   * TODO (Member 1): Handle send errors safely inside try/catch so one dead socket never crashes others.
   */
  sendToUser(username, payload) {
    const set = this.clients.get(username);
    if (!set) return false;
    let delivered = false;
    for (const conn of set) {
      try {
        if (typeof conn.send === 'function') {
          conn.send(payload);
          delivered = true;
        }
      } catch (_err) {
        this.removeClient(username, conn);
      }
    }
    return delivered;
  }

  /**
   * TODO (Member 1): Start 3-second heartbeat interval checking `isAlive` on WS sockets.
   * Drop unresponsive sockets after 2 missed beats (~6s) to meet the <10s rubric check.
   */
  startHeartbeat(_wss) {
    // Member 1 implements heartbeat loop here
  }
}

module.exports = ConnectionManager;
