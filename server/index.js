/**
 * Core Server Entry Point
 * Owner: Member 1 (Core Server & Reliability Lead)
 *
 * Starts Express + selected application-layer protocols (ws, http, or both),
 * binds to 0.0.0.0 so all phones on the local Wi-Fi can connect, and prints a QR code.
 */

const http = require('http');
const os = require('os');
const path = require('path');
const express = require('express');
const qrcode = require('qrcode-terminal');

const ConnectionManager = require('./connectionManager');
const MessageRouter = require('./messageRouter');
const MetricsTracker = require('./metrics');
const { attachProtocols } = require('../protocols');
const { initDatabase } = require('../features/database');
const createAuthRouter = require('../features/auth');
const createGroupsRouter = require('../features/groups');

const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';

function getProtocolMode() {
  const arg = process.argv.find((a) => a.startsWith('--protocol='));
  if (arg) return arg.split('=')[1].toLowerCase();
  return (process.env.PROTOCOL_MODE || 'both').toLowerCase();
}

function getLocalIpAddress() {
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name] || []) {
      if (iface.family === 'IPv4' && !iface.internal) {
        return iface.address;
      }
    }
  }
  return '127.0.0.1';
}

function startServer() {
  const protocolMode = getProtocolMode();
  const app = express();
  const server = http.createServer(app);

  // Core middleware & static mobile web client
  app.use(express.json({ limit: '1mb' }));
  app.use(express.static(path.join(__dirname, '..', 'client')));

  // Initialize shared modules (DB_PATH allows isolated databases during automated tests)
  const db = initDatabase(process.env.DB_PATH || undefined);
  const metrics = new MetricsTracker();
  const connectionManager = new ConnectionManager({ metrics });
  const messageRouter = new MessageRouter({ db, connectionManager, metrics });

  // Health & protocol info endpoint
  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      protocolMode,
      activeConnections: connectionManager.getActiveCount(),
      onlineUsers: connectionManager.getOnlineUsers(),
      uptimeSec: Math.floor(process.uptime()),
    });
  });

  // Registered & online user list so phones can pick who to chat with
  app.get('/api/users', (_req, res) => {
    const rows = db.prepare('SELECT username FROM users ORDER BY username ASC').all();
    const onlineSet = new Set(connectionManager.getOnlineUsers());
    const users = rows.map((r) => ({
      username: r.username,
      online: onlineSet.has(r.username),
    }));
    res.json({ ok: true, users });
  });

  // Live metrics stream endpoint for /dashboard.html (Member 3)
  app.get('/api/metrics/stream', (req, res) => metrics.handleSseStream(req, res));

  // Additional features routes (Member 4)
  app.use('/api', createAuthRouter({ db }));
  app.use('/api', createGroupsRouter({ db, messageRouter }));

  // Attach Protocol A (WS-JSON) and/or Protocol B (HTTP Long-Poll) (Member 2)
  attachProtocols({
    mode: protocolMode,
    app,
    server,
    db,
    connectionManager,
    messageRouter,
    metrics,
  });

  // Graceful shutdown: stop timers, close sockets, and flush SQLite cleanly on Ctrl+C / restart
  let shuttingDown = false;
  function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n[Server] Received ${signal}. Shutting down gracefully...`);
    connectionManager.shutdown();
    server.close(() => {
      try {
        db.close();
      } catch (_err) {
        // Ignore if already closed
      }
      console.log('[Server] Database closed cleanly. Goodbye.');
      process.exit(0);
    });
    // Force exit if keep-alive connections linger past 2s
    setTimeout(() => {
      try { db.close(); } catch (_err) {}
      process.exit(0);
    }, 2000).unref();
  }

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  server.listen(PORT, HOST, () => {
    const lanIp = getLocalIpAddress();
    const phoneUrl = `http://${lanIp}:${PORT}`;
    const dashboardUrl = `http://localhost:${PORT}/dashboard.html`;

    console.log('\n====================================================');
    console.log(' CSEN 503 Messaging Server Running');
    console.log(` Protocol Mode : ${protocolMode.toUpperCase()}`);
    console.log(` Phone URL     : ${phoneUrl}`);
    console.log(` Dashboard URL : ${dashboardUrl}`);
    console.log('====================================================\n');
    console.log('Scan QR code on phones to join:');
    qrcode.generate(phoneUrl, { small: true });
  });

  return { app, server, db, connectionManager, messageRouter, metrics };
}

if (require.main === module) {
  startServer();
}

module.exports = { startServer };
