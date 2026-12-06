// The founder panel: Apka PG's own view of every customer account. Separate sign-in, separate
// sessions, separate cookie — a customer login can never open it, and a founder login can never
// open a customer's data.
//
// Privacy (Indian data law): only counts and the owner's own contact details. Never a tenant's
// name, mobile, ID photo or payment. No "sign in as the customer". Every change is logged.
import express from 'express';
import { z } from 'zod';
import { withTransaction } from '../db/tx.js';
import { AppError, badRequest, notFound } from '../http/errors.js';
import { validate } from '../http/validate.js';
import { burnTime, hashPassword, verifyPassword } from '../auth/password.js';
import { recordAttempt } from '../auth/limits.js';
import { hashToken, readCookie } from '../auth/sessions.js';
import { randomBytes } from 'node:crypto';
import { parseId } from '../auth/middleware.js';
import { anyPassword, mobile } from '../schemas.js';

export const FOUNDER_COOKIE = 'apka_fid';
const SESSION_DAYS = 7;
const FAILS = 5;
const FAILS_PER_IP = 30;
const LOCK_MINUTES = 15;

const loginBody = z.object({ mobile, password: anyPassword });
const planBody = z.object({
  plan: z.enum(['trial', 'paying', 'paused'], { error: 'Choose trial, paying or paused' }).optional(),
  extend_trial_days: z
    .number({ error: 'Enter a number of days' })
    .int('Enter whole days')
    .min(1, 'Extend by 1 to 90 days')
    .max(90, 'Extend by 1 to 90 days')
    .optional(),
  note: z.string().max(2000, 'Notes: at most 2000 characters').optional(),
});

/** Creates or updates the founder login from FOUNDER_MOBILE / FOUNDER_PASSWORD at start-up. */
export async function ensureFounder(pool, founder, logger) {
  if (!founder) return;
  const { rows } = await pool.query('SELECT id, password_hash FROM founders WHERE mobile = $1', [
    founder.mobile,
  ]);
  if (!rows[0]) {
    await pool.query('INSERT INTO founders (name, mobile, password_hash) VALUES ($1, $2, $3)', [
      founder.name,
      founder.mobile,
      await hashPassword(founder.password),
    ]);
    logger?.info('founder login created');
  } else if (!(await verifyPassword(founder.password, rows[0].password_hash))) {
    // The password in the settings changed: use the new one and sign out every founder session.
    await withTransaction(pool, async (c) => {
      await c.query('UPDATE founders SET password_hash = $2, name = $3, updated_at = now() WHERE id = $1', [
        rows[0].id,
        await hashPassword(founder.password),
        founder.name,
      ]);
      await c.query(
        'UPDATE founder_sessions SET revoked_at = now() WHERE founder_id = $1 AND revoked_at IS NULL',
        [rows[0].id],
      );
    });
    logger?.info('founder password updated');
  }
}

const DAY = 24 * 60 * 60 * 1000;
const daysLeft = (at) => Math.max(0, Math.ceil((new Date(at).getTime() - Date.now()) / DAY));

// Counts only. Tenants, payments and photos stay out of this query on purpose.
const ACCOUNT_ROWS = `
  SELECT a.id, a.business_name, a.created_at, a.plan, a.trial_ends_at, a.plan_changed_at,
         o.name AS owner_name, o.mobile AS owner_mobile, o.alt_mobile AS owner_alt_mobile,
         (SELECT p.city FROM properties p WHERE p.account_id = a.id ORDER BY p.created_at LIMIT 1) AS city,
         (SELECT count(*)::int FROM properties p WHERE p.account_id = a.id AND p.archived_at IS NULL) AS pgs,
         (SELECT count(*)::int FROM beds b JOIN rooms r ON r.id = b.room_id JOIN properties p ON p.id = b.property_id
           WHERE p.account_id = a.id AND p.archived_at IS NULL AND NOT b.archived AND NOT r.archived) AS beds,
         (SELECT count(*)::int FROM tenants t JOIN properties p ON p.id = t.property_id
           WHERE p.account_id = a.id AND t.status = 'active') AS tenants,
         (SELECT count(*)::int FROM users u WHERE u.account_id = a.id AND u.role <> 'owner' AND u.active) AS team,
         (SELECT max(s.last_seen_at) FROM sessions s JOIN users u ON u.id = s.user_id
           WHERE u.account_id = a.id) AS last_seen_at
    FROM accounts a
    JOIN users o ON o.account_id = a.id AND o.role = 'owner'`;

const shape = (a) => ({
  ...a,
  trial_days_left: a.plan === 'trial' ? daysLeft(a.trial_ends_at) : null,
  trial_over: a.plan === 'trial' && new Date(a.trial_ends_at) <= new Date(),
});

export function founderRoutes({ pool, config }) {
  const r = express.Router();
  const secure = config.cookieSecure;

  // Who is signed in to the founder panel (null if nobody).
  r.use(async (req, _res, next) => {
    req.founder = null;
    const token = readCookie(req.headers.cookie, FOUNDER_COOKIE);
    if (typeof token === 'string' && token.length >= 20 && token.length <= 100) {
      const { rows } = await pool.query(
        `SELECT f.id, f.name, s.id AS session_id FROM founder_sessions s JOIN founders f ON f.id = s.founder_id
          WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now()`,
        [hashToken(token)],
      );
      req.founder = rows[0] || null;
    }
    next();
  });
  const signedIn = (req, _res, next) =>
    req.founder ? next() : next(new AppError(401, 'SIGNED_OUT', 'Please sign in to the founder panel'));

  r.post('/login', validate({ body: loginBody }), async (req, res) => {
    const { mobile: m, password } = req.valid.body;
    // 5 wrong passwords for one number, or 30 from one connection, lock it for 15 minutes.
    const { rows: fails } = await pool.query(
      `SELECT count(*) FILTER (WHERE mobile = $1)::int AS by_mobile, count(*)::int AS by_ip
         FROM login_attempts
        WHERE kind = 'founder' AND NOT ok AND (mobile = $1 OR ip = $2)
          AND created_at > now() - make_interval(mins => $3)`,
      [m, String(req.ip || 'unknown').slice(0, 64), LOCK_MINUTES],
    );
    if (fails[0].by_mobile >= FAILS || fails[0].by_ip >= FAILS_PER_IP)
      throw new AppError(429, 'LOCKED', `Too many wrong attempts. Try again in ${LOCK_MINUTES} minutes.`);
    const { rows } = await pool.query('SELECT id, name, password_hash FROM founders WHERE mobile = $1', [m]);
    const ok = rows[0]
      ? await verifyPassword(password, rows[0].password_hash)
      : (await burnTime(password), false);
    await recordAttempt(pool, { kind: 'founder', mobile: m, ip: req.ip, ok });
    if (!ok) throw new AppError(401, 'WRONG_LOGIN', 'Wrong mobile number or password');
    const token = randomBytes(32).toString('base64url');
    await pool.query(
      `INSERT INTO founder_sessions (token_hash, founder_id, expires_at)
       VALUES ($1, $2, now() + make_interval(days => $3))`,
      [hashToken(token), rows[0].id, SESSION_DAYS],
    );
    res.cookie(FOUNDER_COOKIE, token, {
      httpOnly: true,
      secure,
      sameSite: 'strict',
      path: '/api/founder',
      maxAge: SESSION_DAYS * DAY,
    });
    res.json({ founder: { name: rows[0].name } });
  });

  r.post('/logout', async (req, res) => {
    if (req.founder)
      await pool.query('UPDATE founder_sessions SET revoked_at = now() WHERE id = $1', [
        req.founder.session_id,
      ]);
    res.clearCookie(FOUNDER_COOKIE, { httpOnly: true, secure, sameSite: 'strict', path: '/api/founder' });
    res.json({ ok: true });
  });

  r.get('/me', signedIn, (req, res) => res.json({ founder: { name: req.founder.name } }));

  r.get('/accounts', signedIn, async (_req, res) => {
    const { rows } = await pool.query(`${ACCOUNT_ROWS} ORDER BY a.created_at DESC`);
    const list = rows.map(shape);
    const by = (k) => list.filter((a) => a.plan === k).length;
    res.json({
      totals: {
        accounts: list.length,
        trial: by('trial'),
        paying: by('paying'),
        paused: by('paused'),
        trial_over: list.filter((a) => a.trial_over).length,
        pgs: list.reduce((s, a) => s + a.pgs, 0),
        beds: list.reduce((s, a) => s + a.beds, 0),
        tenants: list.reduce((s, a) => s + a.tenants, 0),
      },
      accounts: list,
    });
  });

  r.get('/accounts/:id', signedIn, async (req, res) => {
    const id = parseId(req.params.id, 'Account');
    const { rows } = await pool.query(`${ACCOUNT_ROWS} WHERE a.id = $1`, [id]);
    if (!rows[0]) throw notFound('Account');
    const [pgs, note, log, use] = await Promise.all([
      pool.query(
        `SELECT p.id, p.name, p.city, p.archived_at IS NOT NULL AS archived,
                (SELECT count(*)::int FROM beds b JOIN rooms r ON r.id = b.room_id
                  WHERE b.property_id = p.id AND NOT b.archived AND NOT r.archived) AS beds,
                (SELECT count(*)::int FROM tenants t WHERE t.property_id = p.id AND t.status = 'active') AS tenants
           FROM properties p WHERE p.account_id = $1 ORDER BY p.archived_at IS NOT NULL, lower(p.name)`,
        [id],
      ),
      pool.query('SELECT founder_note FROM accounts WHERE id = $1', [id]),
      pool.query(
        `SELECT l.action, l.detail, l.created_at, f.name AS founder_name FROM founder_log l
           JOIN founders f ON f.id = l.founder_id WHERE l.account_id = $1 ORDER BY l.id DESC LIMIT 50`,
        [id],
      ),
      // "Use this month": how many entries the team made — a count, never the entries.
      pool.query(
        `SELECT (SELECT count(*)::int FROM ledger l JOIN properties p ON p.id = l.property_id
                  WHERE p.account_id = $1 AND l.created_at >= date_trunc('month', now())) AS money_entries,
                (SELECT count(*)::int FROM audit_log WHERE account_id = $1 AND action = 'auth.login'
                  AND created_at >= date_trunc('month', now())) AS sign_ins`,
        [id],
      ),
    ]);
    res.json({
      ...shape(rows[0]),
      note: note.rows[0].founder_note,
      pg_list: pgs.rows,
      use_this_month: use.rows[0],
      log: log.rows,
    });
  });

  r.patch('/accounts/:id', signedIn, validate({ body: planBody }), async (req, res) => {
    const id = parseId(req.params.id, 'Account');
    const b = req.valid.body;
    if (b.plan === undefined && b.extend_trial_days === undefined && b.note === undefined)
      throw badRequest('Nothing to change');
    await withTransaction(pool, async (c) => {
      const { rows } = await c.query(
        'SELECT plan, trial_ends_at, founder_note FROM accounts WHERE id = $1 FOR UPDATE',
        [id],
      );
      const before = rows[0];
      if (!before) throw notFound('Account');
      const log = (action, detail) =>
        c.query('INSERT INTO founder_log (founder_id, account_id, action, detail) VALUES ($1, $2, $3, $4)', [
          req.founder.id,
          id,
          action,
          JSON.stringify(detail),
        ]);
      if (b.plan !== undefined && b.plan !== before.plan) {
        await c.query('UPDATE accounts SET plan = $2, plan_changed_at = now() WHERE id = $1', [id, b.plan]);
        await log('plan', { from: before.plan, to: b.plan });
      }
      if (b.extend_trial_days !== undefined) {
        // From today if the trial is already over, otherwise from its end.
        const { rows: t } = await c.query(
          `UPDATE accounts SET trial_ends_at = greatest(trial_ends_at, now()) + make_interval(days => $2)
            WHERE id = $1 RETURNING trial_ends_at`,
          [id, b.extend_trial_days],
        );
        await log('trial_extended', {
          days: b.extend_trial_days,
          from: before.trial_ends_at,
          to: t[0].trial_ends_at,
        });
      }
      if (b.note !== undefined && b.note !== before.founder_note) {
        await c.query('UPDATE accounts SET founder_note = $2 WHERE id = $1', [id, b.note]);
        await log('note', { length: b.note.length });
      }
    });
    const { rows } = await pool.query(`${ACCOUNT_ROWS} WHERE a.id = $1`, [id]);
    res.json(shape(rows[0]));
  });

  // Problems: unexpected errors, newest first. Open ones before ones marked fixed.
  r.get('/problems', signedIn, async (_req, res) => {
    const { rows } = await pool.query(
      `SELECT id, source, message, place, stack, count, first_at, last_at, fixed_at
         FROM app_errors ORDER BY (fixed_at IS NULL) DESC, last_at DESC LIMIT 200`,
    );
    res.json({
      open: rows.filter((p) => !p.fixed_at).length,
      alerts_on: Boolean(config.alertWebhookUrl),
      problems: rows,
    });
  });

  // Marked fixed: hidden from the open list; if it happens again it opens again and alerts at once.
  r.post('/problems/:id/fixed', signedIn, async (req, res) => {
    const id = parseId(req.params.id, 'Problem');
    const { rows } = await pool.query(
      'UPDATE app_errors SET fixed_at = coalesce(fixed_at, now()) WHERE id = $1 RETURNING id, fixed_at',
      [id],
    );
    if (!rows[0]) throw notFound('Problem');
    res.json(rows[0]);
  });

  return r;
}
