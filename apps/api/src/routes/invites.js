// Joining a team from an invite link (brief Part 1 A4): the person opens the link from WhatsApp,
// sees whose team it is, sets their own password and is signed in. The link works once, for 48
// hours, and the owner can cancel it. Only a fingerprint of the link is stored.
import express from 'express';
import { z } from 'zod';
import { audit } from '../audit.js';
import { withTransaction } from '../db/tx.js';
import { AppError, notFound } from '../http/errors.js';
import { validate } from '../http/validate.js';
import { hashPassword } from '../auth/password.js';
import { recordAttempt } from '../auth/limits.js';
import { revokeUserSessions, setSessionCookie } from '../auth/sessions.js';
import { newPassword } from '../schemas.js';
import { profile, startSession } from './auth.js';
import { hashInviteToken } from './staff.js';

const TOKEN = /^[A-Za-z0-9_-]{20,64}$/;
export const INVITE_FAILS_PER_IP = 30; // wrong links in 15 minutes from one connection

const acceptBody = z.object({ password: newPassword });

async function tooManyWrong(pool, ip) {
  const { rows } = await pool.query(
    `SELECT count(*)::int AS n FROM login_attempts
      WHERE kind = 'invite' AND ip = $1 AND NOT ok AND created_at > now() - interval '15 minutes'`,
    [ip],
  );
  return rows[0].n >= INVITE_FAILS_PER_IP;
}

async function findInvite(db, token, { lock = false } = {}) {
  if (!TOKEN.test(token)) return null;
  const { rows } = await db.query(
    `SELECT i.id, i.user_id, i.expires_at, i.used_at, i.cancelled_at, i.account_id,
            u.name, u.mobile, u.active, u.role, a.business_name
       FROM invites i JOIN users u ON u.id = i.user_id JOIN accounts a ON a.id = i.account_id
      WHERE i.token_hash = $1 ${lock ? 'FOR UPDATE OF i, u' : ''}`,
    [hashInviteToken(token)],
  );
  return rows[0] || null;
}

const stateOf = (i) =>
  i.used_at
    ? 'used'
    : i.cancelled_at || !i.active
      ? 'cancelled'
      : new Date(i.expires_at) <= new Date()
        ? 'expired'
        : 'open';

const MESSAGES = {
  used: 'This link was already used. Sign in with your mobile number and password.',
  cancelled: 'This link was cancelled. Ask the owner for a new one.',
  expired: 'This link has expired (links work for 48 hours). Ask the owner to send a new one.',
};

export function inviteRoutes({ pool, config }) {
  const r = express.Router();

  r.get('/:token', async (req, res) => {
    if (await tooManyWrong(pool, req.ip))
      throw new AppError(429, 'LOCKED', 'Too many wrong links. Try again in 15 minutes.');
    const i = await findInvite(pool, req.params.token);
    if (!i) {
      await recordAttempt(pool, { kind: 'invite', ip: req.ip, ok: false });
      throw notFound('Invite');
    }
    const state = stateOf(i);
    res.json({
      state,
      message: MESSAGES[state] || null,
      name: i.name,
      business_name: i.business_name,
      // Only the last digits, so a forwarded link doesn't reveal the whole number.
      mobile_end: i.mobile.slice(-4),
      expires_at: i.expires_at,
    });
  });

  r.post('/:token/accept', validate({ body: acceptBody }), async (req, res) => {
    if (await tooManyWrong(pool, req.ip))
      throw new AppError(429, 'LOCKED', 'Too many wrong links. Try again in 15 minutes.');
    const hash = await hashPassword(req.valid.body.password);
    const out = await withTransaction(pool, async (c) => {
      const i = await findInvite(c, req.params.token, { lock: true });
      if (!i) {
        await recordAttempt(pool, { kind: 'invite', ip: req.ip, ok: false });
        throw notFound('Invite');
      }
      const state = stateOf(i);
      if (state !== 'open') throw new AppError(410, 'INVITE_' + state.toUpperCase(), MESSAGES[state]);
      await c.query('UPDATE invites SET used_at = now() WHERE id = $1', [i.id]);
      await c.query(
        'UPDATE users SET password_hash = $2, password_changed_at = now(), updated_at = now() WHERE id = $1',
        [i.user_id, hash],
      );
      // A link used to set a new password signs out any older sign-ins.
      await revokeUserSessions(c, i.user_id);
      const { token, user } = await startSession(c, req, i.user_id);
      await audit(c, req, 'staff.joined', { user, detail: { staff_id: user.id, name: user.name } });
      return { token, body: await profile(c, user) };
    });
    setSessionCookie(res, out.token, { secure: config.cookieSecure });
    res.json(out.body);
  });

  return r;
}
