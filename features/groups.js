/**
 * Feature 2: Group Chat (3+ Members, Offline Sync & Strict 1-to-1 Isolation)
 * Owner: Member 4 (Additional Features & QA Lead)
 *
 * Rubric checks (3 pts):
 * 1. Create a group with 3+ members and deliver messages to all members.
 * 2. Offline member (airplane mode) receives all missed group messages once on reconnect.
 * 3. Group messages never appear in 1-to-1 chat logs.
 */

const express = require('express');

function createGroupsRouter({ db }) {
  const router = express.Router();

  // TODO (Member 4): Implement POST /api/groups (name, createdBy, members[])
  router.post('/groups', (_req, res) => {
    res.status(501).json({ ok: false, error: 'TODO (Member 4): Implement group creation' });
  });

  // TODO (Member 4): Implement GET /api/groups?user=<username>
  router.get('/groups', (_req, res) => {
    res.json({ ok: true, groups: [] });
  });

  return router;
}

module.exports = createGroupsRouter;
