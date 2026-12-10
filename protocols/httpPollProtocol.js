/**
 * Protocol B: HTTP REST + Long Polling (`http-poll`)
 * Owner: Member 2 (Protocols & Benchmarking Lead)
 *
 *   POST /api/messages          send one MSG / GROUP_MSG, the reply is the ACK
 *   GET  /api/poll?since=<seq>  returns newer messages; if there are none, the
 *                               server holds the request until one arrives
 *   Both need the header:       Authorization: Bearer <token>
 */

const { MESSAGE_TYPES } = require('./schema');

// Kept short on purpose: a phone in airplane mode cannot close its request, and
// ConnectionManager only drops it (8 s without a new poll) once no request is
// open. A short hold keeps that within the 10 second limit.
const HOLD_MS = 5000;

function attachHttpPollProtocol({ app, authenticate, connectionManager, messageRouter }) {
  // Finds the logged-in user, or answers 401 and returns null.
  function login(req, res) {
    const header = req.get('authorization') || '';
    const token = header.replace(/^Bearer\s+/i, '') || String(req.query.token || '');
    const user = authenticate(token);
    if (!user) {
      res.status(401).json({ ok: false, error: 'Invalid or expired session token' });
      return null;
    }
    return { user, clientId: token.slice(0, 8) };
  }

  app.post('/api/messages', (req, res) => {
    const session = login(req, res);
    if (!session) return;
    connectionManager.touchHttpSession(session.user, session.clientId);

    const body = req.body || {};
    if (body.type !== MESSAGE_TYPES.MSG && body.type !== MESSAGE_TYPES.GROUP_MSG) {
      return res.status(400).json({ ok: false, error: 'type must be MSG or GROUP_MSG' });
    }
    const bytes = Buffer.byteLength(JSON.stringify(body), 'utf8');
    const result = messageRouter.handleIncomingMessage({ ...body, from: session.user }, bytes);
    if (!result.ok) return res.status(400).json(result);

    const { msgId, seq, serverTs } = result.message;
    return res.json({ ...result, type: MESSAGE_TYPES.ACK, msgId, seq, serverTs });
  });

  app.get('/api/poll', (req, res) => {
    const session = login(req, res);
    if (!session) return;
    const { user, clientId } = session;
    const since = Number(req.query.since) || 0;
    connectionManager.touchHttpSession(user, clientId);

    const missed = messageRouter.getMissedMessages(user, since);
    if (missed.length > 0) return res.json({ ok: true, messages: missed });

    // ConnectionManager.sendToUser() answers this waiter when a message arrives.
    const waiter = { res, since, clientId };
    waiter.timer = setTimeout(() => {
      connectionManager.removePollWaiter(user, waiter);
      res.json({ ok: true, messages: [] });
    }, HOLD_MS);
    connectionManager.addPollWaiter(user, waiter);

    res.on('close', () => {
      clearTimeout(waiter.timer);
      connectionManager.removePollWaiter(user, waiter);
    });
  });
}

module.exports = { attachHttpPollProtocol };
