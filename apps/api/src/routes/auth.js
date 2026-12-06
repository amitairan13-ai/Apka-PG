// Sign up, sign in, sign out, who am I, change password.
import express from 'express';
import { z } from 'zod';
import { audit } from '../audit.js';
import { withTransaction } from '../db/tx.js';
import { AppError, conflict } from '../http/errors.js';
import { validate } from '../http/validate.js';
import { listProperties, requireUser } from '../auth/middleware.js';
import { burnTime, hashPassword, verifyPassword } from '../auth/password.js';
import { permissionsFor } from '../auth/permissions.js';
import {
  clearSessionCookie,
  createSession,
  revokeSession,
  revokeUserSessions,
  setSessionCookie,
} from '../auth/sessions.js';
import { loginWaitMinutes, recordAttempt, signupBlocked } from '../auth/limits.js';
import { anyPassword, mobile, newPassword, optionalText, text } from '../schemas.js';

const WRONG = 'Wrong mobile number or password';

const fieldConflict = (field, message) =>
  conflict(message, { fields: [{ field: `body.${field}`, message }] });

export const publicProperty = (p) => ({
  id: p.id,
  name: p.name,
  address: p.address,
  city: p.city,
  phone: p.phone,
  gstin: p.gstin,
  upi_id: p.upi_id,
  default_notice_days: p.default_notice_days,
  default_agreement_months: p.default_agreement_months,
  default_lock_in_months: p.default_lock_in_months,
  receipt_code: p.receipt_code,
  billing_cycle: p.billing_cycle,
  due_day: p.due_day,
  grace_days: p.grace_days,
  late_fee: p.late_fee,
  unit_rate: p.unit_rate,
  gst_pct: p.gst_pct,
  first_bill_month: p.first_bill_month,
  facilities: p.facilities,
  facilities_note: p.facilities_note,
});

/** Everything the app needs after sign-in. */
export async function profile(db, user) {
  const properties = await listProperties(db, user);
  return {
    user: { id: user.id, name: user.name, mobile: user.mobile, role: user.role },
    account: { business_name: user.businessName },
    properties: properties.map(publicProperty),
    permissions: permissionsFor(user.role),
  };
}

const signupBody = z.object({
  name: text('Your name', 80),
  mobile,
  password: newPassword,
  pg_name: text('PG name', 120),
  city: optionalText('City', 60),
});

const loginBody = z.object({ mobile, password: anyPassword });

const changePasswordBody = z.object({ current_password: anyPassword, new_password: newPassword });

export function authRoutes({ pool, config }) {
  const r = express.Router();
  const cookieOpts = { secure: config.cookieSecure };

  r.post('/signup', validate({ body: signupBody }), async (req, res) => {
    const b = req.valid.body;
    if (await signupBlocked(pool, req.ip, config.signupsPerIpPerHour)) {
      throw new AppError(
        429,
        'TOO_MANY',
        'Too many sign-ups from this connection. Please try again in an hour.',
      );
    }
    await recordAttempt(pool, { kind: 'signup', mobile: b.mobile, ip: req.ip, ok: true });
    const hash = await hashPassword(b.password);
    let out;
    try {
      out = await withTransaction(pool, async (c) => {
        const acc = await c.query(
          'INSERT INTO accounts (business_name) VALUES ($1) RETURNING id, business_name',
          [b.pg_name],
        );
        const accountId = acc.rows[0].id;
        const u = await c.query(
          `INSERT INTO users (account_id, name, mobile, password_hash, role)
           VALUES ($1, $2, $3, $4, 'owner') RETURNING id, name, mobile, role`,
          [accountId, b.name, b.mobile, hash],
        );
        const p = await c.query(
          'INSERT INTO properties (account_id, name, city) VALUES ($1, $2, $3) RETURNING id',
          [accountId, b.pg_name, b.city || ''],
        );
        const user = {
          ...u.rows[0],
          accountId,
          businessName: acc.rows[0].business_name,
        };
        const token = await createSession(c, {
          userId: user.id,
          userAgent: req.get('user-agent'),
          ip: req.ip,
        });
        await audit(c, req, 'account.signup', {
          user,
          propertyId: p.rows[0].id,
          detail: { pg_name: b.pg_name },
        });
        return { user, token, body: await profile(c, user) };
      });
    } catch (err) {
      if (err.code === '23505' && /mobile/.test(err.constraint || '')) {
        throw fieldConflict('mobile', 'This mobile number already has an account. Sign in instead.');
      }
      throw err;
    }
    setSessionCookie(res, out.token, cookieOpts);
    res.status(201).json(out.body);
  });

  r.post('/login', validate({ body: loginBody }), async (req, res) => {
    const { mobile: m, password } = req.valid.body;
    const wait = await loginWaitMinutes(pool, { mobile: m, ip: req.ip });
    if (wait) {
      throw new AppError(
        429,
        'LOCKED',
        `Too many wrong attempts. Try again in ${wait} minute${wait === 1 ? '' : 's'}.`,
        { retry_minutes: wait },
      );
    }
    const { rows } = await pool.query(
      `SELECT u.id, u.account_id, u.name, u.mobile, u.role, u.active, u.password_hash, a.business_name
         FROM users u JOIN accounts a ON a.id = u.account_id WHERE u.mobile = $1`,
      [m],
    );
    const found = rows[0];
    const ok = found
      ? await verifyPassword(password, found.password_hash)
      : (await burnTime(password), false);
    await recordAttempt(pool, { kind: 'login', mobile: m, ip: req.ip, ok });
    const user = found && {
      id: found.id,
      accountId: found.account_id,
      name: found.name,
      mobile: found.mobile,
      role: found.role,
      businessName: found.business_name,
    };
    if (!ok) {
      if (user) await audit(pool, req, 'auth.login_failed', { user });
      throw new AppError(401, 'WRONG_LOGIN', WRONG);
    }
    if (!found.active) {
      throw new AppError(403, 'SWITCHED_OFF', 'Your login is switched off. Please ask the owner.');
    }
    const out = await withTransaction(pool, async (c) => {
      const token = await createSession(c, { userId: user.id, userAgent: req.get('user-agent'), ip: req.ip });
      await audit(c, req, 'auth.login', { user });
      return { token, body: await profile(c, user) };
    });
    setSessionCookie(res, out.token, cookieOpts);
    res.json(out.body);
  });

  r.post('/logout', async (req, res) => {
    if (req.user) {
      await revokeSession(pool, req.user.sessionId);
      await audit(pool, req, 'auth.logout');
    }
    clearSessionCookie(res, cookieOpts);
    res.json({ ok: true });
  });

  r.post('/logout-all', requireUser, async (req, res) => {
    const ended = await withTransaction(pool, async (c) => {
      const n = await revokeUserSessions(c, req.user.id);
      await audit(c, req, 'auth.logout_all', { detail: { sessions: n } });
      return n;
    });
    clearSessionCookie(res, cookieOpts);
    res.json({ ok: true, sessions_ended: ended });
  });

  r.get('/me', requireUser, async (req, res) => {
    res.json(await profile(pool, req.user));
  });

  r.post('/change-password', requireUser, validate({ body: changePasswordBody }), async (req, res) => {
    const { current_password, new_password } = req.valid.body;
    const { rows } = await pool.query('SELECT password_hash FROM users WHERE id = $1', [req.user.id]);
    if (!rows[0] || !(await verifyPassword(current_password, rows[0].password_hash))) {
      const message = 'Current password is wrong';
      throw new AppError(400, 'VALIDATION', message, {
        fields: [{ field: 'body.current_password', message }],
      });
    }
    if (current_password === new_password) {
      const message = 'Choose a password different from the current one';
      throw new AppError(400, 'VALIDATION', message, { fields: [{ field: 'body.new_password', message }] });
    }
    const hash = await hashPassword(new_password);
    const ended = await withTransaction(pool, async (c) => {
      await c.query(
        'UPDATE users SET password_hash = $2, password_changed_at = now(), updated_at = now() WHERE id = $1',
        [req.user.id, hash],
      );
      const n = await revokeUserSessions(c, req.user.id, { except: req.user.sessionId });
      await audit(c, req, 'auth.password_changed', { detail: { other_sessions_ended: n } });
      return n;
    });
    res.json({ ok: true, other_sessions_ended: ended });
  });

  return r;
}
