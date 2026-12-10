/**
 * Protocol A: WebSocket + UTF-8 JSON Framing (`ws-json`)
 * Owner: Member 2 (Protocols & Benchmarking Lead)
 *
 *   client -> AUTH {token}            server -> ACK {body: 'AUTH_OK'}
 *   client -> SYNC_REQ {lastSeenSeq}  server -> SYNC_RES {messages}
 *   client -> MSG / GROUP_MSG         server -> ACK {msgId, seq}
 *   either side -> PING               other side -> PONG
 *   server pushes new MSG / GROUP_MSG frames at any time.
 */

const { WebSocketServer } = require('ws');
const { MESSAGE_TYPES, decodeMessage, encodeMessage, createEnvelope } = require('./schema');

function attachWsJsonProtocol({ server, authenticate, connectionManager, messageRouter }) {
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 64 * 1024 });

  wss.on('connection', (ws) => {
    let user = null;

    const send = (envelope) => {
      if (ws.readyState === ws.OPEN) ws.send(encodeMessage(envelope));
    };
    const sendError = (error, msgId = null) =>
      send(createEnvelope({ type: MESSAGE_TYPES.ERROR, msgId, body: error }));
    const leave = () => {
      if (user) connectionManager.removeClient(user, ws);
      user = null;
    };

    function handle(msg, bytes) {
      if (msg.type === MESSAGE_TYPES.PING) {
        return send(createEnvelope({ type: MESSAGE_TYPES.PONG }));
      }
      if (msg.type === MESSAGE_TYPES.PONG) return connectionManager.markAlive(ws);

      if (msg.type === MESSAGE_TYPES.AUTH) {
        const name = authenticate(msg.token);
        if (!name) {
          sendError('Invalid or expired session token');
          return ws.close(4001, 'unauthorized');
        }
        leave();
        user = name;
        connectionManager.addClient(user, ws);
        return send(createEnvelope({ type: MESSAGE_TYPES.ACK, body: 'AUTH_OK' }));
      }

      if (!user) return sendError('Not logged in', msg.msgId);

      if (msg.type === MESSAGE_TYPES.SYNC_REQ) {
        const messages = messageRouter.getMissedMessages(user, msg.lastSeenSeq || 0);
        return send(createEnvelope({ type: MESSAGE_TYPES.SYNC_RES, extra: { messages } }));
      }

      if (msg.type === MESSAGE_TYPES.MSG || msg.type === MESSAGE_TYPES.GROUP_MSG) {
        // The sender is the logged-in user, whatever the frame claims.
        const result = messageRouter.handleIncomingMessage({ ...msg, from: user }, bytes);
        if (!result.ok) return sendError(result.error, msg.msgId);
        return send(messageRouter.buildAck(result.message.msgId, result.message.seq));
      }
    }

    ws.on('pong', () => connectionManager.markAlive(ws));
    ws.on('message', (raw) => {
      const decoded = decodeMessage(raw);
      if (!decoded.ok) return sendError(decoded.error);
      try {
        handle(decoded.data, decoded.bytes);
      } catch (err) {
        console.error('[ws-json] could not handle frame:', err.message);
        sendError('Server could not handle that message', decoded.data.msgId);
      }
    });
    ws.on('close', leave);
    ws.on('error', () => ws.terminate());
  });

  connectionManager.startHeartbeat(wss);
  return wss;
}

module.exports = { attachWsJsonProtocol };
