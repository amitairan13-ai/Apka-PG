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
import { anyPassword, mobile, newPassword, paise, text } from '../schemas.js';
import { revokeUserSessions } from '../auth/sessions.js';
import { addDays, addMonths, isRealDate, todayIndia } from '../dates.js';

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
  price_per_month: paise('Price per month', 100000000).nullable().optional(),
  paid_until: z.string().refine(isRealDate, 'Enter a date like 2026-12-31').nullable().optional(),
});

const dateText = (label) =>
  z.string({ error: `${label} is required` }).refine(isRealDate, `${label}: enter a date like 2026-12-31`);

const paymentBody = z
  .object({
    amount: z
      .number({ error: 'Amount is required' })
      .int('Amount must be in whole paise')
      .refine((v) => v !== 0, 'Amount can’t be zero')
      .refine((v) => Math.abs(v) <= 100000000, 'Amount can be at most ₹10,00,000'),
    months: z.number({ error: 'Months is required' }).int().min(0).max(36, 'At most 36 months at a time'),
    paid_on: dateText('Paid on'),
    method: z.enum(['upi', 'bank', 'cash', 'card', 'other'], { error: 'Choose how they paid' }),
    reference: z.string().trim().max(100).default(''),
    note: z.string().trim().max(300).default(''),
  })
  .refine((b) => b.months === 0 || b.amount > 0, {
    message: 'A refund or correction can’t add months: choose “No change to the paid period”',
    path: ['months'],
  });

const setPasswordBody = z.object({ new_password: newPassword });

const noticeBody = z
  .object({
    title: text('Title', 80, { min: 3 }),
    body: text('Message', 500),
    level: z.enum(['info', 'important']).default('info'),
    days: z.number({ error: 'Show it for how many days?' }).int().min(1).max(60, 'At most 60 days'),
  })
  .strict();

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
         a.price_per_month, to_char(a.paid_until, 'YYYY-MM-DD') AS paid_until,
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

/** How the subscription stands: 'ok', 'due_soon' (within 7 days), 'overdue', or null (no date). */
function paidStatus(a, today) {
  if (a.plan !== 'paying' || !a.paid_until) return null;
  if (a.paid_until < today) return 'overdue';
  return a.paid_until <= addDays(today, 7) ? 'due_soon' : 'ok';
}

const shape = (a, today = todayIndia()) => ({
  ...a,
  price_per_month: a.price_per_month === null ? null : Number(a.price_per_month),
  occupancy: a.beds ? Math.round((a.tenants / a.beds) * 100) : 0,
  trial_days_left: a.plan === 'trial' ? daysLeft(a.trial_ends_at) : null,
  trial_over: a.plan === 'trial' && new Date(a.trial_ends_at) <= new Date(),
  paid_status: paidStatus(a, today),
  active_7d: Boolean(a.last_seen_at) && Date.now() - new Date(a.last_seen_at).getTime() < 7 * DAY,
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
    const today = todayIndia();
    const list = rows.map((a) => shape(a, today));
    const by = (k) => list.filter((a) => a.plan === k).length;
    res.json({
      totals: {
        accounts: list.length,
        trial: by('trial'),
        paying: by('paying'),
        paused: by('paused'),
        trial_over: list.filter((a) => a.trial_over).length,
        overdue: list.filter((a) => a.paid_status === 'overdue').length,
        due_soon: list.filter((a) => a.paid_status === 'due_soon').length,
        active_7d: list.filter((a) => a.active_7d).length,
        new_30d: list.filter((a) => Date.now() - new Date(a.created_at).getTime() < 30 * DAY).length,
        // Monthly income from paying customers, in paise.
        mrr: list.filter((a) => a.plan === 'paying').reduce((s, a) => s + Number(a.price_per_month || 0), 0),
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
    const [pgs, note, log, use, team, payments] = await Promise.all([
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
      // The customer's own team (their logins), with their role in each PG. Never tenants.
      pool.query(
        `SELECT u.id, u.name, u.mobile, u.alt_mobile, u.role, u.active, u.created_at, u.last_login_at,
                (SELECT max(s.last_seen_at) FROM sessions s WHERE s.user_id = u.id) AS last_seen_at,
                coalesce((SELECT json_agg(json_build_object('pg', coalesce(p.name, 'All PGs'), 'role', pa.role)
                                          ORDER BY p.name NULLS FIRST)
                            FROM property_access pa LEFT JOIN properties p ON p.id = pa.property_id
                           WHERE pa.user_id = u.id), '[]') AS access
           FROM users u WHERE u.account_id = $1 ORDER BY u.role = 'owner' DESC, u.active DESC, lower(u.name)`,
        [id],
      ),
      pool.query(
        `SELECT fp.id, fp.amount, fp.months, to_char(fp.paid_on, 'YYYY-MM-DD') AS paid_on, fp.method,
                fp.reference, fp.note, to_char(fp.paid_until, 'YYYY-MM-DD') AS paid_until, fp.created_at,
                f.name AS founder_name
           FROM founder_payments fp JOIN founders f ON f.id = fp.founder_id
          WHERE fp.account_id = $1 ORDER BY fp.created_at DESC LIMIT 100`,
        [id],
      ),
    ]);
    res.json({
      ...shape(rows[0]),
      note: note.rows[0].founder_note,
      pg_list: pgs.rows,
      use_this_month: use.rows[0],
      team: team.rows,
      payments: payments.rows.map((p) => ({ ...p, amount: Number(p.amount) })),
      log: log.rows,
    });
  });

  r.patch('/accounts/:id', signedIn, validate({ body: planBody }), async (req, res) => {
    const id = parseId(req.params.id, 'Account');
    const b = req.valid.body;
    if (Object.values(b).every((v) => v === undefined)) throw badRequest('Nothing to change');
    await withTransaction(pool, async (c) => {
      const { rows } = await c.query(
        `SELECT plan, trial_ends_at, founder_note, price_per_month,
                to_char(paid_until, 'YYYY-MM-DD') AS paid_until FROM accounts WHERE id = $1 FOR UPDATE`,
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
      // BIGINT comes back from Postgres as text: compare as numbers.
      const oldPrice = before.price_per_month === null ? null : Number(before.price_per_month);
      if (b.price_per_month !== undefined && b.price_per_month !== oldPrice) {
        await c.query('UPDATE accounts SET price_per_month = $2 WHERE id = $1', [id, b.price_per_month]);
        await log('price', { from: oldPrice, to: b.price_per_month });
      }
      if (b.paid_until !== undefined && b.paid_until !== before.paid_until) {
        await c.query('UPDATE accounts SET paid_until = $2 WHERE id = $1', [id, b.paid_until]);
        await log('paid_until', { from: before.paid_until, to: b.paid_until });
      }
      if (b.note !== undefined && b.note !== before.founder_note) {
        await c.query('UPDATE accounts SET founder_note = $2 WHERE id = $1', [id, b.note]);
        await log('note', { length: b.note.length });
      }
    });
    const { rows } = await pool.query(`${ACCOUNT_ROWS} WHERE a.id = $1`, [id]);
    res.json(shape(rows[0]));
  });

  // A payment from the customer. With months > 0 it moves "paid until" forward (from today if it
  // had already run out) and makes the plan Paying. Never changed or deleted afterwards.
  r.post('/accounts/:id/payments', signedIn, validate({ body: paymentBody }), async (req, res) => {
    const id = parseId(req.params.id, 'Account');
    const b = req.valid.body;
    const today = todayIndia();
    if (b.paid_on > today) throw badRequest('The payment date can’t be in the future');
    const out = await withTransaction(pool, async (c) => {
      const { rows } = await c.query(
        `SELECT plan, to_char(paid_until, 'YYYY-MM-DD') AS paid_until FROM accounts WHERE id = $1 FOR UPDATE`,
        [id],
      );
      const before = rows[0];
      if (!before) throw notFound('Account');
      let until = before.paid_until;
      if (b.months > 0) {
        const from = until && until >= today ? until : addDays(today, -1);
        until = addMonths(from, b.months);
        await c.query(
          `UPDATE accounts SET paid_until = $2, plan = 'paying',
                  plan_changed_at = CASE WHEN plan <> 'paying' THEN now() ELSE plan_changed_at END
            WHERE id = $1`,
          [id, until],
        );
      }
      const { rows: p } = await c.query(
        `INSERT INTO founder_payments (account_id, amount, months, paid_on, method, reference, note, paid_until, founder_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
        [id, b.amount, b.months, b.paid_on, b.method, b.reference, b.note, until, req.founder.id],
      );
      await c.query(
        'INSERT INTO founder_log (founder_id, account_id, action, detail) VALUES ($1, $2, $3, $4)',
        [
          req.founder.id,
          id,
          'payment',
          JSON.stringify({ amount: b.amount, months: b.months, paid_until: until, plan_before: before.plan }),
        ],
      );
      return { id: p[0].id, paid_until: until };
    });
    res.status(201).json(out);
  });

  // A new password for one of the customer's logins (they forgot theirs). Passwords are never
  // shown or kept readable: the founder chooses a new one and tells them. Signed out everywhere.
  r.post(
    '/accounts/:id/users/:userId/password',
    signedIn,
    validate({ body: setPasswordBody }),
    async (req, res) => {
      const id = parseId(req.params.id, 'Account');
      const userId = parseId(req.params.userId, 'Person');
      const hash = await hashPassword(req.valid.body.new_password);
      const out = await withTransaction(pool, async (c) => {
        const { rows } = await c.query(
          `UPDATE users SET password_hash = $3, password_changed_at = now(), updated_at = now()
            WHERE id = $1 AND account_id = $2 RETURNING id, name, role, active`,
          [userId, id, hash],
        );
        if (!rows[0]) throw notFound('Person');
        const ended = await revokeUserSessions(c, userId);
        // An open invite link would let someone else choose a password: it stops working.
        await c.query(
          'UPDATE invites SET cancelled_at = now() WHERE user_id = $1 AND used_at IS NULL AND cancelled_at IS NULL',
          [userId],
        );
        await c.query(
          'INSERT INTO founder_log (founder_id, account_id, action, detail) VALUES ($1, $2, $3, $4)',
          [req.founder.id, id, 'password_set', JSON.stringify({ name: rows[0].name, sessions_ended: ended })],
        );
        return { ok: true, name: rows[0].name, active: rows[0].active, sessions_ended: ended };
      });
      res.json(out);
    },
  );

  // Everyone who signs in to Apka PG (owners and their teams), across all customers.
  r.get('/users', signedIn, async (req, res) => {
    const q = String(req.query.q ?? '')
      .trim()
      .toLowerCase()
      .slice(0, 60);
    const digits = q.replace(/\D/g, '');
    // % and _ are wildcards in LIKE: typed by a person they mean themselves.
    const like = q.replace(/[\\%_]/g, (ch) => `\\${ch}`);
    const { rows } = await pool.query(
      `SELECT u.id, u.name, u.mobile, u.alt_mobile, u.role, u.active, u.created_at, u.last_login_at,
              a.id AS account_id, a.business_name, a.plan,
              (SELECT max(s.last_seen_at) FROM sessions s WHERE s.user_id = u.id) AS last_seen_at
         FROM users u JOIN accounts a ON a.id = u.account_id
        WHERE $1 = '' OR lower(u.name) LIKE '%' || $1 || '%' OR lower(a.business_name) LIKE '%' || $1 || '%'
              OR ($2 <> '' AND length($2) >= 3 AND u.mobile LIKE '%' || $2 || '%')
        ORDER BY last_seen_at DESC NULLS LAST, u.created_at DESC
        LIMIT 300`,
      [like, digits],
    );
    res.json({ users: rows });
  });

  // Announcements shown in every customer's app until they end.
  r.get('/notices', signedIn, async (_req, res) => {
    const { rows } = await pool.query(
      `SELECT n.id, n.title, n.body, n.level, n.starts_at, n.ends_at, n.ended_at, n.created_at,
              f.name AS founder_name,
              (n.ended_at IS NULL AND n.starts_at <= now() AND n.ends_at > now()) AS live
         FROM founder_notices n JOIN founders f ON f.id = n.founder_id
        ORDER BY n.created_at DESC LIMIT 100`,
    );
    res.json({ notices: rows });
  });

  r.post('/notices', signedIn, validate({ body: noticeBody }), async (req, res) => {
    const b = req.valid.body;
    const out = await withTransaction(pool, async (c) => {
      const { rows } = await c.query(
        `INSERT INTO founder_notices (title, body, level, ends_at, founder_id)
         VALUES ($1, $2, $3, now() + make_interval(days => $4), $5) RETURNING id, ends_at`,
        [b.title, b.body, b.level, b.days, req.founder.id],
      );
      await c.query('INSERT INTO founder_log (founder_id, action, detail) VALUES ($1, $2, $3)', [
        req.founder.id,
        'notice',
        JSON.stringify({ notice_id: rows[0].id, title: b.title, days: b.days }),
      ]);
      return rows[0];
    });
    res.status(201).json(out);
  });

  r.post('/notices/:id/end', signedIn, async (req, res) => {
    const id = parseId(req.params.id, 'Notice');
    const out = await withTransaction(pool, async (c) => {
      const { rows } = await c.query('SELECT ended_at FROM founder_notices WHERE id = $1 FOR UPDATE', [id]);
      if (!rows[0]) throw notFound('Notice');
      if (rows[0].ended_at) return { id, ended_at: rows[0].ended_at }; // already down: nothing to log
      const { rows: e } = await c.query(
        'UPDATE founder_notices SET ended_at = now() WHERE id = $1 RETURNING id, ended_at',
        [id],
      );
      await c.query('INSERT INTO founder_log (founder_id, action, detail) VALUES ($1, $2, $3)', [
        req.founder.id,
        'notice_ended',
        JSON.stringify({ notice_id: id }),
      ]);
      return e[0];
    });
    res.json(out);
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
