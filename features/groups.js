/**
 * Member 4, Feature 2: authenticated group creation and membership listing.
 *
 * The authenticated creator is automatically included in a new group. The
 * route writes to group_members, which Member 1's existing MessageRouter uses
 * for live group fan-out and offline message synchronization.
 */

const express = require('express');
const { randomUUID } = require('node:crypto');
const { requireAuth } = require('./auth');

function createGroupsRouter({ db }) {
  const router = express.Router();
  const authenticated = requireAuth(db);

  router.post('/groups', authenticated, (req, res) => {
    const { name: rawName, members: rawMembers } = req.body || {};
    const name = typeof rawName === 'string' ? rawName.trim() : '';

    if (!name || name.length > 50) {
      return res.status(400).json({ ok: false, error: 'Group name must be 1-50 characters' });
    }
    if (!Array.isArray(rawMembers) || rawMembers.some((value) => typeof value !== 'string')) {
      return res.status(400).json({ ok: false, error: 'members must be an array of usernames' });
    }

    const seen = new Set();
    const requestedMembers = [req.authUser, ...rawMembers.map((value) => value.trim())]
      .filter(Boolean)
      .filter((username) => {
        const key = username.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });

    if (requestedMembers.length < 3) {
      return res.status(400).json({
        ok: false,
        error: 'A group must contain at least 3 distinct members, including you',
      });
    }
    if (requestedMembers.length > 100) {
      return res.status(400).json({ ok: false, error: 'A group can contain at most 100 members' });
    }

    const placeholders = requestedMembers.map(() => '?').join(', ');
    const existing = db.prepare(
      `SELECT username FROM users WHERE username COLLATE NOCASE IN (${placeholders})`
    ).all(...requestedMembers);
    const canonical = new Map(existing.map((row) => [row.username.toLowerCase(), row.username]));
    const unknown = requestedMembers.filter((username) => !canonical.has(username.toLowerCase()));
    if (unknown.length > 0) {
      return res.status(400).json({
        ok: false,
        error: `Unknown member username(s): ${unknown.join(', ')}`,
      });
    }

    const members = requestedMembers.map((username) => canonical.get(username.toLowerCase()));
    const groupId = randomUUID();
    const createdAt = Date.now();

    try {
      db.exec('BEGIN IMMEDIATE');
      db.prepare(
        'INSERT INTO groups (id, name, created_by, created_at) VALUES (?, ?, ?, ?)'
      ).run(groupId, name, req.authUser, createdAt);

      const insertMember = db.prepare(
        'INSERT INTO group_members (group_id, username, joined_at) VALUES (?, ?, ?)'
      );
      for (const username of members) {
        insertMember.run(groupId, username, createdAt);
      }
      db.exec('COMMIT');
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch (_rollbackError) { /* transaction may be closed */ }
      console.error('Group creation failed:', error);
      return res.status(500).json({ ok: false, error: 'Could not create group' });
    }

    const createdGroup = {
      id: groupId,
      name,
      createdBy: req.authUser,
      createdAt,
      members,
    };

    // Member 3's current client reads g.id and g.name directly from the
    // POST /api/groups response. Keep those fields at the top level while
    // also returning a nested group object for a clearer API shape.
    return res.status(201).json({
      ok: true,
      ...createdGroup,
      group: createdGroup,
    });
  });

  router.get('/groups', authenticated, (req, res) => {
    const requestedUser = typeof req.query.user === 'string' ? req.query.user : req.authUser;
    if (requestedUser.toLowerCase() !== req.authUser.toLowerCase()) {
      return res.status(403).json({ ok: false, error: 'You can only list your own groups' });
    }

    const rows = db.prepare(`
      SELECT g.id, g.name, g.created_by, g.created_at
      FROM groups AS g
      INNER JOIN group_members AS mine ON mine.group_id = g.id
      WHERE mine.username = ? COLLATE NOCASE
      ORDER BY g.created_at DESC
    `).all(req.authUser);

    const getMembers = db.prepare(
      'SELECT username FROM group_members WHERE group_id = ? ORDER BY username'
    );

    return res.json({
      ok: true,
      groups: rows.map((group) => ({
        id: group.id,
        name: group.name,
        createdBy: group.created_by,
        createdAt: Number(group.created_at),
        members: getMembers.all(group.id).map((row) => row.username),
      })),
    });
  });

  return router;
}

module.exports = createGroupsRouter;
