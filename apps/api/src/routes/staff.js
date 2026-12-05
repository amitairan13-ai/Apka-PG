// Staff logins (managers and caretakers). Owner only. Switching someone off or resetting their
// password signs them out everywhere at once.
import express from 'express';
import { z } from 'zod';
import { audit } from '../audit.js';
import { withTransaction } from '../db/tx.js';
import { badRequest, conflict, notFound } from '../http/errors.js';
import { validate } from '../http/validate.js';
import { parseId, requirePermission } from '../auth/middleware.js';
import { hashPassword } from '../auth/password.js';
import { revokeUserSessions } from '../auth/sessions.js';
import { mobile, newPassword, staffRole, text, uuid } from '../schemas.js';

export const MAX_STAFF = 100;

const propertyIds = z
  .array(uuid, { error: 'Choose at least one PG' })
  .min(1, 'Choose at least one PG')
  .max(50)
  .transform((a) => [...new Set(a)]);

const createBody = z.object({
  name: text('Name', 80),
  mobile,
  role: staffRole,
  password: newPassword,
  property_ids: propertyIds,
});
const editBody = z.object({
  name: text('Name', 80).optional(),
  role: staffRole.optional(),
  active: z.boolean({ error: 'active must be true or false' }).optional(),
  property_ids: propertyIds.optional(),
});
const resetBody = z.object({ new_password: newPassword });

const mobileTaken = () => {
  const message = 'This mobile number already has a login';
  return conflict(message, { fields: [{ field: 'body.mobile', message }] });
};

async function checkPropertyIds(db, accountId, ids) {
  const { rows } = await db.query(
    'SELECT count(*)::int AS n FROM properties WHERE account_id = $1 AND id = ANY($2)',
    [accountId, ids],
  );
  if (rows[0].n !== ids.length) {
    const message = 'One of the chosen PGs doesn’t exist';
    throw badRequest(message, { fields: [{ field: 'body.property_ids', message }] });
  }
}

async function staffRow(db, accountId, id) {
  const { rows } = await db.query(
    `SELECT u.id, u.name, u.mobile, u.role, u.active, u.created_at,
            coalesce(array_agg(up.property_id ORDER BY up.property_id) FILTER (WHERE up.property_id IS NOT NULL), '{}') AS property_ids,
            (SELECT max(last_seen_at) FROM sessions s WHERE s.user_id = u.id) AS last_active_at
       FROM users u
       LEFT JOIN user_properties up ON up.user_id = u.id
      WHERE u.account_id = $1 AND u.role <> 'owner' AND ($2::uuid IS NULL OR u.id = $2::uuid)
      GROUP BY u.id
      ORDER BY u.active DESC, lower(u.name)`,
    [accountId, id],
  );
  return rows;
}

export function staffRoutes({ pool }) {
  const r = express.Router();

  r.get('/', requirePermission('staff.view'), async (req, res) => {
    res.json(await staffRow(pool, req.user.accountId, null));
  });

  r.get('/:id', requirePermission('staff.view'), async (req, res) => {
    const row = (await staffRow(pool, req.user.accountId, parseId(req.params.id, 'Staff member')))[0];
    if (!row) throw notFound('Staff member');
    res.json(row);
  });

  r.post('/', requirePermission('staff.manage'), validate({ body: createBody }), async (req, res) => {
    const b = req.valid.body;
    const hash = await hashPassword(b.password);
    try {
      const row = await withTransaction(pool, async (c) => {
        await c.query('SELECT id FROM accounts WHERE id = $1 FOR UPDATE', [req.user.accountId]);
        const n = await c.query(
          "SELECT count(*)::int AS n FROM users WHERE account_id = $1 AND role <> 'owner'",
          [req.user.accountId],
        );
        if (n.rows[0].n >= MAX_STAFF) throw badRequest(`You can have up to ${MAX_STAFF} staff logins`);
        await checkPropertyIds(c, req.user.accountId, b.property_ids);
        const { rows } = await c.query(
          `INSERT INTO users (account_id, name, mobile, password_hash, role) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
          [req.user.accountId, b.name, b.mobile, hash, b.role],
        );
        const id = rows[0].id;
        await c.query(
          'INSERT INTO user_properties (account_id, user_id, property_id) SELECT $1, $2, unnest($3::uuid[])',
          [req.user.accountId, id, b.property_ids],
        );
        await audit(c, req, 'staff.create', {
          detail: { staff_id: id, name: b.name, role: b.role, property_ids: b.property_ids },
        });
        return (await staffRow(c, req.user.accountId, id))[0];
      });
      res.status(201).json(row);
    } catch (err) {
      if (err.code === '23505' && /mobile/.test(err.constraint || '')) throw mobileTaken();
      throw err;
    }
  });

  r.patch('/:id', requirePermission('staff.manage'), validate({ body: editBody }), async (req, res) => {
    const id = parseId(req.params.id, 'Staff member');
    const b = req.valid.body;
    if (Object.values(b).every((v) => v === undefined)) throw badRequest('Nothing to change');
    const row = await withTransaction(pool, async (c) => {
      const cur = await c.query(
        "SELECT id, name, role, active FROM users WHERE id = $1 AND account_id = $2 AND role <> 'owner' FOR UPDATE",
        [id, req.user.accountId],
      );
      const before = cur.rows[0];
      if (!before) throw notFound('Staff member');
      const detail = { staff_id: id };
      const set = [];
      const vals = [id];
      for (const k of ['name', 'role', 'active']) {
        if (b[k] !== undefined && b[k] !== before[k]) {
          vals.push(b[k]);
          set.push(`${k} = $${vals.length}`);
          detail[k] = { from: before[k], to: b[k] };
        }
      }
      if (set.length)
        await c.query(`UPDATE users SET ${set.join(', ')}, updated_at = now() WHERE id = $1`, vals);
      if (b.property_ids) {
        await checkPropertyIds(c, req.user.accountId, b.property_ids);
        await c.query('DELETE FROM user_properties WHERE user_id = $1', [id]);
        await c.query(
          'INSERT INTO user_properties (account_id, user_id, property_id) SELECT $1, $2, unnest($3::uuid[])',
          [req.user.accountId, id, b.property_ids],
        );
        detail.property_ids = b.property_ids;
      }
      // Switched off, or role changed: their open sessions end now (new rights apply at next sign-in).
      if ((b.active === false && before.active) || (b.role && b.role !== before.role)) {
        detail.sessions_ended = await revokeUserSessions(c, id);
      }
      await audit(c, req, 'staff.edit', { detail });
      return (await staffRow(c, req.user.accountId, id))[0];
    });
    res.json(row);
  });

  r.post(
    '/:id/reset-password',
    requirePermission('staff.manage'),
    validate({ body: resetBody }),
    async (req, res) => {
      const id = parseId(req.params.id, 'Staff member');
      const hash = await hashPassword(req.valid.body.new_password);
      const ended = await withTransaction(pool, async (c) => {
        const u = await c.query(
          `UPDATE users SET password_hash = $3, password_changed_at = now(), updated_at = now()
            WHERE id = $1 AND account_id = $2 AND role <> 'owner' RETURNING id`,
          [id, req.user.accountId, hash],
        );
        if (!u.rows[0]) throw notFound('Staff member');
        const n = await revokeUserSessions(c, id);
        await audit(c, req, 'staff.password_reset', { detail: { staff_id: id, sessions_ended: n } });
        return n;
      });
      res.json({ ok: true, sessions_ended: ended });
    },
  );

  return r;
}
