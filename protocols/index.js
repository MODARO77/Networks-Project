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

function attachProtocols({ mode = 'both', app, server, connectionManager, messageRouter, metrics }) {
  if (mode === 'both' || mode === 'ws') {
    attachWsJsonProtocol({ server, connectionManager, messageRouter, metrics });
  }
  if (mode === 'both' || mode === 'http') {
    attachHttpPollProtocol({ app, connectionManager, messageRouter, metrics });
  }
}

module.exports = { attachProtocols };
