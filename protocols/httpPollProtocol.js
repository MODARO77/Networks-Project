/**
 * Protocol B: HTTP REST + Long Polling (`http-poll`)
 * Owner: Member 2 (Protocols & Benchmarking Lead)
 *
 * Pure HTTP request/response messaging protocol (zero WebSockets required):
 * - Send:    POST /api/messages
 * - Receive: GET  /api/poll?user=<username>&since=<seq> (holds up to 25s or replies immediately on new msg)
 */

function attachHttpPollProtocol({ app, connectionManager, messageRouter }) {
  app.post('/api/messages', (req, res) => {
    const bodyBytes = Buffer.byteLength(JSON.stringify(req.body || {}), 'utf8');
    const result = messageRouter.handleIncomingMessage(req.body, bodyBytes);
    if (!result.ok) {
      return res.status(400).json(result);
    }
    return res.json(result);
  });

  app.get('/api/poll', (req, res) => {
    const username = req.query.user;
    const since = Number(req.query.since || 0);
    if (!username) {
      return res.status(400).json({ ok: false, error: 'Missing ?user= parameter' });
    }

    // Immediate catch-up if missed messages already exist
    const missed = messageRouter.getMissedMessages(username, since);
    if (missed.length > 0) {
      return res.json({ ok: true, messages: missed });
    }

    // TODO (Member 2 & Member 1): Register this response as a long-poll waiter on connectionManager,
    // wake immediately when a new message arrives for `username`, and release cleanly on 25s timeout or req close.
    const timer = setTimeout(() => {
      if (!res.headersSent) {
        res.json({ ok: true, messages: [] });
      }
    }, 25000);

    req.on('close', () => {
      clearTimeout(timer);
    });
  });
}

module.exports = { attachHttpPollProtocol };
