/**
 * Protocol Switcher (Dual-Mode or Single-Protocol Mode)
 * Owner: Member 2 (Protocols & Benchmarking Lead)
 *
 * Modes:
 * - "both" (default): Runs Protocol A (WS-JSON) and Protocol B (HTTP Long-Poll) simultaneously
 * - "ws"            : Runs Protocol A (WebSocket + JSON) only
 * - "http"          : Runs Protocol B (HTTP REST + Long Polling) only
 */

const { attachWsJsonProtocol } = require('./wsJsonProtocol');
const { attachHttpPollProtocol } = require('./httpPollProtocol');
const { getSessionUser } = require('../features/auth');

const MODES = ['both', 'ws', 'http'];

function attachProtocols({ mode = 'both', app, server, db, connectionManager, messageRouter }) {
  if (!MODES.includes(mode)) {
    throw new Error(`Unknown protocol mode "${mode}". Use one of: ${MODES.join(', ')}`);
  }
  // Both protocols accept only the session token issued at login.
  const authenticate = (token) => getSessionUser(db, token);
  const shared = { authenticate, connectionManager, messageRouter };

  if (mode !== 'http') attachWsJsonProtocol({ server, ...shared });
  if (mode !== 'ws') attachHttpPollProtocol({ app, ...shared });
}

module.exports = { attachProtocols };
