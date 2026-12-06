// Team & access (brief Part 1 A): the people who use the app besides the primary owner, which PGs
// each one may open, and what they may do there (a role per PG = a preset of switches).
//
// Safety rules, each with a test (A5):
//  - Only the primary owner, or someone with the "Team & access" switch, manages people — and the
//    latter only in the PGs where they have that switch, and never admins or themselves.
//  - Nobody can give a switch they don't have. Only the primary owner can make an admin or give
//    "All PGs". The primary owner is never in this list, so can't be switched off or downgraded.
//  - People are never deleted, only switched off, so old receipts keep the right name.
//  - Every change goes in the activity log: who changed whose access, from what to what.
import { createHash, randomBytes } from 'node:crypto';
import express from 'express';
import { z } from 'zod';
import { audit } from '../audit.js';
import { withTransaction } from '../db/tx.js';
import { AppError, badRequest, conflict, notFound } from '../http/errors.js';
import { validate } from '../http/validate.js';
import { accessFor, parseId, requirePermission } from '../auth/middleware.js';
import { hashPassword } from '../auth/password.js';
import { isSwitch, normalizeAccess } from '../auth/permissions.js';
import { revokeUserSessions } from '../auth/sessions.js';
import { mobile, mobileOrEmpty, newPassword, staffRole, text, uuid } from '../schemas.js';
import { sameAsMain } from './auth.js';

export const MAX_STAFF = 100;
export const INVITE_HOURS = 48;

const accessRow = z.object({
  property_id: z.union([uuid, z.literal('all')], { error: 'Choose a PG' }),
  role: staffRole.optional(),
  permissions: z
    .array(z.string().refine(isSwitch, 'Unknown permission'), { error: 'Choose permissions from the list' })
    .max(60)
    .optional(),
});
const accessList = z
  .array(accessRow, { error: 'Choose at least one PG' })
  .min(1, 'Choose at least one PG')
  .max(200);

// The older shape (one role for a list of PGs) still works.
const legacyIds = z
  .array(uuid, { error: 'Choose at least one PG' })
  .min(1, 'Choose at least one PG')
  .max(200)
  .transform((a) => [...new Set(a)]);

const createBody = z
  .object({
    name: text('Name', 80),
    mobile,
    alt_mobile: mobileOrEmpty, // a second number to call them on; never for signing in
    access: accessList.optional(),
    role: staffRole.optional(),
    property_ids: legacyIds.optional(),
    password: newPassword.optional(), // given: the owner tells them the password; not given: invite link
  })
  .superRefine((b, ctx) => {
    if (b.alt_mobile && b.alt_mobile === b.mobile)
      ctx.addIssue({ code: 'custom', path: ['alt_mobile'], message: 'This is already the main number' });
    if (!b.access && !b.property_ids)
      ctx.addIssue({ code: 'custom', path: ['access'], message: 'Choose at least one PG' });
    const rows = b.access ?? [];
    if (rows.some((a) => !a.role) && !b.role)
      ctx.addIssue({ code: 'custom', path: ['role'], message: 'Choose a role' });
    if (!b.access && b.property_ids && !b.role)
      ctx.addIssue({ code: 'custom', path: ['role'], message: 'Choose a role' });
  })
  .transform(({ role, property_ids, ...b }) => ({
    ...b,
    access: (b.access ?? property_ids.map((id) => ({ property_id: id }))).map((a) => ({
      ...a,
      role: a.role ?? role,
    })),
  }));

const editBody = z.object({
  name: text('Name', 80).optional(),
  alt_mobile: mobileOrEmpty,
  active: z.boolean({ error: 'active must be true or false' }).optional(),
  access: z.array(accessRow).max(200).optional(), // the person's access in the PGs you manage
  role: staffRole.optional(), // older shape: same role in every PG you manage
  property_ids: legacyIds.optional(),
});
const resetBody = z.object({ new_password: newPassword });

const mobileTaken = () => {
  const message = 'This mobile number already has a login';
  return conflict(message, { fields: [{ field: 'body.mobile', message }] });
};

export const hashInviteToken = (token) => createHash('sha256').update(token).digest('hex');

/** Which PGs the actor may manage people in: every PG for the owner, else where they have the switch. */
async function scopeOf(db, user) {
  const { rows } = await db.query('SELECT id FROM properties WHERE account_id = $1', [user.accountId]);
  return new Set(rows.map((r) => r.id).filter((id) => accessFor(user, id)?.perms.has('team.manage')));
}

async function accessRows(db, userIds) {
  const { rows } = await db.query(
    `SELECT user_id, property_id, role, permissions, granted_at FROM property_access
      WHERE user_id = ANY($1::uuid[]) ORDER BY property_id NULLS FIRST`,
    [userIds],
  );
  return rows;
}

const rowKey = (r) => r.property_id ?? 'all';

/** Can the actor change this person: some of their access (`any`), or everything about them (`all`)? */
function manageable(actor, scope, target, rows) {
  if (target.role === 'owner' || target.id === actor.id) return { any: false, all: false };
  if (actor.isOwner) return { any: true, all: true };
  if (rows.some((r) => r.property_id === null || r.role === 'admin')) return { any: false, all: false };
  const inScope = rows.filter((r) => scope.has(r.property_id));
  return { any: true, all: inScope.length === rows.length };
}

function shape(actor, scope, u, rows, invite) {
  const visible = actor.isOwner
    ? rows
    : rows.filter((r) => r.property_id !== null && scope.has(r.property_id));
  const can = manageable(actor, scope, u, rows);
  const joined = Boolean(u.last_login_at);
  const status = !u.active
    ? 'off'
    : joined || !invite
      ? 'active'
      : new Date(invite.expires_at) > new Date()
        ? 'invited'
        : 'invite_expired';
  const roles = [...new Set(visible.map((r) => r.role))];
  return {
    id: u.id,
    name: u.name,
    mobile: u.mobile,
    alt_mobile: u.alt_mobile,
    active: u.active,
    status,
    created_at: u.created_at,
    last_login_at: u.last_login_at,
    last_active_at: u.last_active_at,
    invite_expires_at: invite && !joined ? invite.expires_at : null,
    access: visible.map((r) => ({
      property_id: r.property_id ?? 'all',
      role: r.role,
      permissions: r.permissions,
    })),
    other_pgs: rows.length - visible.length,
    editable: can.any,
    fully_editable: can.all,
    role: roles.length === 1 ? roles[0] : roles.length ? 'mixed' : 'none',
    property_ids: visible.map((r) => r.property_id).filter(Boolean),
  };
}

async function people(db, actor, scope, id = null) {
  const { rows: users } = await db.query(
    `SELECT u.id, u.name, u.mobile, u.alt_mobile, u.role, u.active, u.created_at, u.last_login_at,
            (SELECT max(last_seen_at) FROM sessions s WHERE s.user_id = u.id) AS last_active_at,
            (SELECT json_build_object('expires_at', i.expires_at) FROM invites i
              WHERE i.user_id = u.id AND i.used_at IS NULL AND i.cancelled_at IS NULL
              ORDER BY i.created_at DESC LIMIT 1) AS invite
       FROM users u
      WHERE u.account_id = $1 AND u.role <> 'owner' AND ($2::uuid IS NULL OR u.id = $2::uuid)
      ORDER BY u.active DESC, lower(u.name)`,
    [actor.accountId, id],
  );
  const all = await accessRows(
    db,
    users.map((u) => u.id),
  );
  const out = [];
  for (const u of users) {
    const rows = all.filter((r) => r.user_id === u.id);
    // Someone with the Team switch sees only people who work in a PG they manage.
    if (!actor.isOwner && !rows.some((r) => r.property_id !== null && scope.has(r.property_id))) continue;
    out.push(shape(actor, scope, u, rows, u.invite));
  }
  return out;
}

/**
 * Checks what the actor wants to give and returns the rows to store (role + switches normalised).
 * Throws on anything the actor may not give.
 */
async function checkGrants(db, actor, scope, wanted) {
  const { rows: pgs } = await db.query('SELECT id FROM properties WHERE account_id = $1', [actor.accountId]);
  const exists = new Set(pgs.map((p) => p.id));
  const seen = new Set();
  const out = [];
  for (const [i, w] of wanted.entries()) {
    const fail = (status, message) =>
      new AppError(status, status === 403 ? 'NOT_ALLOWED' : 'VALIDATION', message, {
        fields: [{ field: `body.access.${i}`, message }],
      });
    const role = w.role;
    const pid = w.property_id === 'all' ? null : w.property_id;
    if (!role) throw fail(400, 'Choose a role');
    if (seen.has(w.property_id)) throw fail(400, 'This PG is chosen twice');
    seen.add(w.property_id);
    if (pid === null) {
      if (!actor.isOwner) throw fail(403, 'Only the owner can give access to all PGs');
      if (role !== 'admin') throw fail(400, '“All PGs, including new ones” is for admins only');
    } else if (!exists.has(pid)) {
      throw fail(400, 'One of the chosen PGs doesn’t exist');
    } else if (!scope.has(pid)) {
      throw fail(403, 'You can only give access to PGs where you manage the team');
    }
    if (role === 'admin' && !actor.isOwner) throw fail(403, 'Only the owner can make someone an admin');
    if (role === 'custom' && !w.permissions) throw fail(400, 'Choose what this person can do');
    // An admin always has every switch; any other role is its preset, or the switches chosen.
    const n =
      role === 'admin'
        ? { role: 'admin', permissions: normalizeAccess('admin').permissions }
        : normalizeAccess(role, w.permissions);
    if (n.role === 'admin' && !actor.isOwner) throw fail(403, 'Only the owner can make someone an admin');
    // No privilege escalation: you can only give switches you have yourself, in that PG.
    if (!actor.isOwner) {
      const mine = accessFor(actor, pid).perms;
      if (n.permissions.some((k) => !mine.has(k)))
        throw fail(403, 'You can’t give a permission you don’t have yourself');
    }
    out.push({ property_id: pid, ...n });
  }
  if (out.some((r) => r.property_id === null) && out.length > 1)
    throw badRequest('“All PGs” already includes every PG: remove the single PGs');
  return out;
}

const brief = (rows) =>
  rows.map(
    (r) =>
      `${r.property_id ?? 'all PGs'}: ${r.role}${r.role === 'custom' ? ` (${r.permissions.join(' ')})` : ''}`,
  );

async function replaceAccess(c, actor, scope, userId, current, next) {
  const keep = actor.isOwner
    ? []
    : current.filter((r) => r.property_id === null || !scope.has(r.property_id));
  const replaceable = current.filter((r) => !keep.includes(r));
  const key = (rows) => JSON.stringify(rows.map((r) => [rowKey(r), r.role, r.permissions]).sort());
  if (key(replaceable) === key(next)) return null;
  const ids = replaceable.map((r) => r.property_id);
  await c.query(
    `DELETE FROM property_access WHERE user_id = $1
        AND (property_id = ANY($2::uuid[]) OR ($3 AND property_id IS NULL))`,
    [userId, ids.filter(Boolean), ids.includes(null)],
  );
  for (const r of next) {
    await c.query(
      `INSERT INTO property_access (account_id, user_id, property_id, role, permissions, granted_by)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [actor.accountId, userId, r.property_id, r.role, r.permissions, actor.id],
    );
  }
  return { from: brief(replaceable), to: brief(next), left: keep.length + next.length };
}

async function newInvite(c, actor, userId) {
  await c.query(
    'UPDATE invites SET cancelled_at = now() WHERE user_id = $1 AND used_at IS NULL AND cancelled_at IS NULL',
    [userId],
  );
  const token = randomBytes(24).toString('base64url');
  const { rows } = await c.query(
    `INSERT INTO invites (account_id, user_id, token_hash, created_by, expires_at)
     VALUES ($1, $2, $3, $4, now() + make_interval(hours => $5)) RETURNING expires_at`,
    [actor.accountId, userId, hashInviteToken(token), actor.id, INVITE_HOURS],
  );
  return { token, path: `/join/${token}`, expires_at: rows[0].expires_at };
}

/** Locks the person and checks the actor may see them at all (404 otherwise, like a wrong id). */
async function lockPerson(c, actor, scope, id) {
  const { rows } = await c.query(
    'SELECT id, name, mobile, alt_mobile, role, active, last_login_at FROM users WHERE id = $1 AND account_id = $2 FOR UPDATE',
    [id, actor.accountId],
  );
  const before = rows[0];
  if (!before || before.role === 'owner' || !(await people(c, actor, scope, id))[0]) throw notFound('Person');
  const current = await accessRows(c, [id]);
  return { before, current, can: manageable(actor, scope, before, current) };
}

const notAllowed = (message) => new AppError(403, 'NOT_ALLOWED', message);

export function staffRoutes({ pool }) {
  const r = express.Router();
  const team = requirePermission('team.manage');

  r.get('/', team, async (req, res) => {
    const scope = await scopeOf(pool, req.user);
    const list = await people(pool, req.user, scope);
    // The older screens read a plain list; the Team & access screen reads ?full=1.
    if (req.query.full !== '1') return res.json(list);
    const { rows } = await pool.query(
      "SELECT name, mobile, alt_mobile FROM users WHERE account_id = $1 AND role = 'owner'",
      [req.user.accountId],
    );
    res.json({
      owner: rows[0],
      people: list,
      manages: req.user.isOwner ? 'all' : [...scope],
      can_make_admin: req.user.isOwner,
    });
  });

  r.get('/:id', team, async (req, res) => {
    const id = parseId(req.params.id, 'Person');
    const row = (await people(pool, req.user, await scopeOf(pool, req.user), id))[0];
    if (!row) throw notFound('Person');
    res.json(row);
  });

  r.post('/', team, validate({ body: createBody }), async (req, res) => {
    const b = req.valid.body;
    const hash = await hashPassword(b.password ?? randomBytes(32).toString('base64url'));
    try {
      const out = await withTransaction(pool, async (c) => {
        await c.query('SELECT id FROM accounts WHERE id = $1 FOR UPDATE', [req.user.accountId]);
        const scope = await scopeOf(c, req.user);
        const grants = await checkGrants(c, req.user, scope, b.access);
        const n = await c.query(
          "SELECT count(*)::int AS n FROM users WHERE account_id = $1 AND role <> 'owner'",
          [req.user.accountId],
        );
        if (n.rows[0].n >= MAX_STAFF) throw badRequest(`You can have up to ${MAX_STAFF} people in your team`);
        const { rows } = await c.query(
          `INSERT INTO users (account_id, name, mobile, alt_mobile, password_hash, role)
           VALUES ($1, $2, $3, $4, $5, 'member') RETURNING id`,
          [req.user.accountId, b.name, b.mobile, b.alt_mobile ?? null, hash],
        );
        const id = rows[0].id;
        await replaceAccess(c, req.user, scope, id, [], grants);
        const invite = b.password ? null : await newInvite(c, req.user, id);
        await audit(c, req, 'staff.create', {
          detail: { staff_id: id, name: b.name, access: brief(grants), invited: !b.password },
        });
        const person = (await people(c, req.user, scope, id))[0];
        return invite ? { ...person, invite } : person;
      });
      res.status(201).json(out);
    } catch (err) {
      if (err.code === '23505' && /mobile/.test(err.constraint || '')) throw mobileTaken();
      throw err;
    }
  });

  r.patch('/:id', team, validate({ body: editBody }), async (req, res) => {
    const id = parseId(req.params.id, 'Person');
    const b = req.valid.body;
    if (Object.values(b).every((v) => v === undefined)) throw badRequest('Nothing to change');
    const out = await withTransaction(pool, async (c) => {
      const scope = await scopeOf(c, req.user);
      const { before, current, can } = await lockPerson(c, req.user, scope, id);
      if (!can.any)
        throw notAllowed(
          before.id === req.user.id
            ? 'You can’t change your own access. Ask the owner.'
            : 'Only the owner can change an admin’s access',
        );
      if (b.alt_mobile && b.alt_mobile === before.mobile) throw sameAsMain();
      const renames =
        (b.name !== undefined && b.name !== before.name) ||
        (b.alt_mobile !== undefined && b.alt_mobile !== before.alt_mobile);
      const switches = b.active !== undefined && b.active !== before.active;
      if ((renames || switches) && !can.all)
        throw notAllowed(
          'This person also works in PGs you don’t manage. Ask the owner to change their details or switch them off.',
        );
      const detail = { staff_id: id, name: before.name };
      const set = [];
      const vals = [id];
      for (const k of ['name', 'alt_mobile', 'active']) {
        if (b[k] !== undefined && b[k] !== before[k]) {
          vals.push(b[k]);
          set.push(`${k} = $${vals.length}`);
          detail[k] = { from: before[k], to: b[k] };
        }
      }
      if (set.length)
        await c.query(`UPDATE users SET ${set.join(', ')}, updated_at = now() WHERE id = $1`, vals);
      let wanted = b.access;
      if (!wanted && (b.role || b.property_ids)) {
        // Older shape: one role for a list of PGs (or for every PG of theirs you manage).
        const mine = current.filter((r) => r.property_id && (req.user.isOwner || scope.has(r.property_id)));
        const ids = b.property_ids ?? mine.map((r) => r.property_id);
        wanted = ids.map((pid) => {
          const was = current.find((r) => r.property_id === pid);
          return b.role
            ? { property_id: pid, role: b.role }
            : { property_id: pid, role: was?.role ?? 'caretaker', permissions: was?.permissions };
        });
      }
      if (wanted) {
        const grants = await checkGrants(c, req.user, scope, wanted);
        const change = await replaceAccess(c, req.user, scope, id, current, grants);
        if (change) Object.assign(detail, { access: change.to, access_before: change.from });
        // No access left anywhere: their open sessions end now.
        if (change && change.left === 0) detail.sessions_ended = await revokeUserSessions(c, id);
      }
      // Switched off: signed out on every phone at once, and any open invite stops working.
      if (b.active === false && before.active) {
        detail.sessions_ended = await revokeUserSessions(c, id);
        await c.query(
          'UPDATE invites SET cancelled_at = now() WHERE user_id = $1 AND used_at IS NULL AND cancelled_at IS NULL',
          [id],
        );
      }
      if (Object.keys(detail).length > 2) await audit(c, req, 'staff.edit', { detail });
      return (await people(c, req.user, scope, id))[0];
    });
    res.json(out);
  });

  r.post('/:id/reset-password', team, validate({ body: resetBody }), async (req, res) => {
    const id = parseId(req.params.id, 'Person');
    const hash = await hashPassword(req.valid.body.new_password);
    const ended = await withTransaction(pool, async (c) => {
      const { before, can } = await lockPerson(c, req.user, await scopeOf(c, req.user), id);
      if (!can.all) throw notAllowed('Ask the owner to reset this person’s password');
      await c.query(
        'UPDATE users SET password_hash = $2, password_changed_at = now(), updated_at = now() WHERE id = $1',
        [id, hash],
      );
      const n = await revokeUserSessions(c, id);
      await audit(c, req, 'staff.password_reset', {
        detail: { staff_id: id, name: before.name, sessions_ended: n },
      });
      return n;
    });
    res.json({ ok: true, sessions_ended: ended });
  });

  // A new invite link (the old one stops working). Also how someone who forgot their password gets
  // back in: the link lets them set a new one.
  r.post('/:id/invite', team, async (req, res) => {
    const id = parseId(req.params.id, 'Person');
    const out = await withTransaction(pool, async (c) => {
      const scope = await scopeOf(c, req.user);
      const { before, can } = await lockPerson(c, req.user, scope, id);
      if (!can.all) throw notAllowed('Ask the owner to send this person a link');
      if (!before.active) throw conflict('This person is switched off. Switch them on first.');
      const invite = await newInvite(c, req.user, id);
      await audit(c, req, 'staff.invite', { detail: { staff_id: id, name: before.name } });
      return { ...(await people(c, req.user, scope, id))[0], invite };
    });
    res.status(201).json(out);
  });

  // Cancel the open link. Someone who never joined is also switched off (never deleted).
  r.post('/:id/invite/cancel', team, async (req, res) => {
    const id = parseId(req.params.id, 'Person');
    const out = await withTransaction(pool, async (c) => {
      const scope = await scopeOf(c, req.user);
      const { before, can } = await lockPerson(c, req.user, scope, id);
      if (!can.all) throw notAllowed('Ask the owner to cancel this invite');
      const n = await c.query(
        'UPDATE invites SET cancelled_at = now() WHERE user_id = $1 AND used_at IS NULL AND cancelled_at IS NULL',
        [id],
      );
      if (!n.rowCount) throw conflict('There is no open invite to cancel');
      if (!before.last_login_at && before.active)
        await c.query('UPDATE users SET active = false, updated_at = now() WHERE id = $1', [id]);
      await audit(c, req, 'staff.invite_cancelled', { detail: { staff_id: id, name: before.name } });
      return (await people(c, req.user, scope, id))[0];
    });
    res.json(out);
  });

  return r;
}
