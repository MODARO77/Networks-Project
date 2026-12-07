/**
 * Protocol A: WebSocket + UTF-8 JSON Framing (`ws-json`)
 * Owner: Member 2 (Protocols & Benchmarking Lead)
 *
 * Full-duplex persistent protocol over WebSocket.
 * Handles AUTH, MSG, GROUP_MSG, SYNC_REQ, and PING/PONG frames.
 */

const { WebSocketServer } = require('ws');
const { MESSAGE_TYPES, decodeMessage, encodeMessage, createEnvelope } = require('./schema');

function attachWsJsonProtocol({ server, connectionManager, messageRouter }) {
  const wss = new WebSocketServer({ server, path: '/ws' });

  wss.on('connection', (ws) => {
    let authedUser = null;
    ws.isAlive = true;

    ws.on('pong', () => {
      ws.isAlive = true;
    });

    ws.on('message', (raw) => {
      const decoded = decodeMessage(raw);
      if (!decoded.ok) {
        ws.send(encodeMessage(createEnvelope({ type: MESSAGE_TYPES.ERROR, body: decoded.error })));
        return;
      }

      const msg = decoded.data;

      if (msg.type === MESSAGE_TYPES.AUTH) {
        // TODO (Member 2 & Member 4): Validate session token before authenticating
        authedUser = msg.from;
        connectionManager.addClient(authedUser, ws);
        ws.send(encodeMessage(createEnvelope({ type: MESSAGE_TYPES.ACK, body: 'AUTH_OK' })));
        return;
      }

      if (msg.type === MESSAGE_TYPES.MSG || msg.type === MESSAGE_TYPES.GROUP_MSG) {
        const result = messageRouter.handleIncomingMessage(msg, decoded.bytes);
        if (result.ok && result.message) {
          ws.send(encodeMessage(messageRouter.buildAck(result.message.msgId, result.message.seq)));
        }
        return;
      }

      if (msg.type === MESSAGE_TYPES.SYNC_REQ && authedUser) {
        // TODO (Member 2 & Member 1): Return missed messages since msg.lastSeenSeq
        const missed = messageRouter.getMissedMessages(authedUser, msg.lastSeenSeq || 0);
        ws.send(
          encodeMessage(
            createEnvelope({
              type: MESSAGE_TYPES.SYNC_RES,
              extra: { messages: missed },
            })
          )
        );
      }
    });

    ws.on('close', () => {
      if (authedUser) {
        connectionManager.removeClient(authedUser, ws);
      }
    });
  });

  connectionManager.startHeartbeat(wss);
  return wss;
}

module.exports = { attachWsJsonProtocol };
