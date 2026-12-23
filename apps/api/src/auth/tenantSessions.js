// Tenant app sign-in (brief Part 2 A1, A4). Separate from staff sign-in in every way: its own
// cookie, its own sessions table, and it only ever opens /tenant routes. The owner sends a personal
// link; the tenant types the last 4 digits of their mobile; that phone stays signed in.
//  - Only hashes of the link and of each sign-in are stored.
//  - Turning the link off (or sending a new one) signs out every phone that used it.
//  - A tenant who moved out can still see their records, read-only, for 90 days; then not at all.
import { createHash, randomBytes } from 'node:crypto';
import { AppError } from '../http/errors.js';
import { addDays, todayIndia } from '../dates.js';
import { readCookie } from './sessions.js';

export const TENANT_COOKIE = 'apka_tsid';
export const IDLE_DAYS = 60; // signed out after 60 days without use
export const READ_ONLY_DAYS = 90; // after moving out
export const WRONG_TRIES = 5; // wrong last-4 tries…
export const LOCK_MINUTES = 15; // …within this many minutes lock the link for this long
const TOUCH_EVERY_MS = 60 * 60 * 1000;

const hash = (token) => createHash('sha256').update(token).digest('hex');
export const newToken = () => randomBytes(32).toString('base64url');
export const looksLikeToken = (t) => typeof t === 'string' && /^[A-Za-z0-9_-]{43}$/.test(t);

/** Can this tenant use the app, and may they change anything? null = no access at all. */
export function accessOf(t, today = todayIndia()) {
  if (t.status === 'active') return { readOnly: false };
  if (t.status === 'left' && t.move_out && t.move_out >= addDays(today, -READ_ONLY_DAYS))
    return { readOnly: true };
  return null;
}

/** The live link for a token, with its tenant and PG (or null). */
export async function findLink(db, token, { lock = false } = {}) {
  if (!looksLikeToken(token)) return null;
  const { rows } = await db.query(
    `SELECT l.*, t.name AS tenant_name, t.mobile, t.status, t.move_out, p.name AS pg_name, p.archived_at
       FROM tenant_app_links l JOIN tenants t ON t.id = l.tenant_id JOIN properties p ON p.id = l.property_id
      WHERE l.token_hash = $1 AND l.revoked_at IS NULL ${lock ? 'FOR UPDATE OF l' : ''}`,
    [hash(token)],
  );
  const l = rows[0];
  if (!l || !accessOf(l)) return null;
  return l;
}

/** "+91 98••••••••": enough for the tenant to recognise their number, never the last 4. */
export function mobileHint(mobile) {
  const shown = mobile.startsWith('+91') ? 5 : 4; // "+91" + 2 digits, or "+" + 3 characters
  return `${mobile.slice(0, 3)} ${mobile.slice(3, shown)}${'•'.repeat(Math.max(mobile.length - shown, 0))}`;
}

/** Wrong tries for this link in the lock window; locked when there are too many. */
export async function isLocked(db, linkId) {
  const { rows } = await db.query(
    `SELECT count(*)::int AS n FROM tenant_link_attempts
      WHERE link_id = $1 AND NOT ok AND created_at > now() - make_interval(mins => $2::int)`,
    [linkId, LOCK_MINUTES],
  );
  return rows[0].n >= WRONG_TRIES;
}

export const recordAttempt = (db, linkId, ip, ok) =>
  db.query('INSERT INTO tenant_link_attempts (link_id, ip, ok) VALUES ($1, $2, $3)', [
    linkId,
    (ip || '').slice(0, 64) || null,
    ok,
  ]);

export async function createTenantSession(c, link, { userAgent, ip }) {
  const token = newToken();
  await c.query(
    `INSERT INTO tenant_sessions (token_hash, property_id, tenant_id, link_id, expires_at, user_agent, ip)
     VALUES ($1, $2, $3, $4, now() + make_interval(days => $5::int), $6, $7)`,
    [
      hash(token),
      link.property_id,
      link.tenant_id,
      link.id,
      IDLE_DAYS,
      (userAgent || '').slice(0, 300) || null,
      (ip || '').slice(0, 64) || null,
    ],
  );
  return token;
}

/** The signed-in tenant for a cookie token, or null. Slides the expiry forward. */
export async function findTenantSession(pool, token) {
  if (!looksLikeToken(token)) return null;
  const { rows } = await pool.query(
    `SELECT s.id AS session_id, s.last_seen_at, t.*, p.account_id, p.archived_at AS pg_archived_at,
            p.name AS pg_name, a.plan AS account_plan
       FROM tenant_sessions s
       JOIN tenant_app_links l ON l.id = s.link_id
       JOIN tenants t ON t.id = s.tenant_id
       JOIN properties p ON p.id = s.property_id
       JOIN accounts a ON a.id = p.account_id
      WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now() AND l.revoked_at IS NULL`,
    [hash(token)],
  );
  const s = rows[0];
  if (!s) return null;
  const access = accessOf(s);
  if (!access) return null;
  if (Date.now() - new Date(s.last_seen_at).getTime() > TOUCH_EVERY_MS)
    await pool.query(
      `UPDATE tenant_sessions SET last_seen_at = now(), expires_at = now() + make_interval(days => $2::int)
        WHERE id = $1`,
      [s.session_id, IDLE_DAYS],
    );
  return {
    sessionId: s.session_id,
    tenant: s,
    propertyId: s.property_id,
    accountId: s.account_id,
    pgName: s.pg_name,
    // Moved out, PG archived or Apka PG account paused: the tenant can look but not change.
    readOnly: access.readOnly || Boolean(s.pg_archived_at) || s.account_plan === 'paused',
  };
}

/** Ends a link and every phone signed in with it. */
export async function revokeLink(c, linkId, userId) {
  await c.query(
    'UPDATE tenant_app_links SET revoked_at = now(), revoked_by = $2 WHERE id = $1 AND revoked_at IS NULL',
    [linkId, userId],
  );
  await c.query('UPDATE tenant_sessions SET revoked_at = now() WHERE link_id = $1 AND revoked_at IS NULL', [
    linkId,
  ]);
}

export function setTenantCookie(res, token, { secure }) {
  res.cookie(TENANT_COOKIE, token, {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    path: '/',
    maxAge: 180 * 24 * 60 * 60 * 1000,
  });
}
export const clearTenantCookie = (res, { secure }) =>
  res.clearCookie(TENANT_COOKIE, { httpOnly: true, secure, sameSite: 'lax', path: '/' });

/** Attaches req.tenant (or null). Staff cookies mean nothing here. */
export const loadTenant = (pool) => async (req, _res, next) => {
  req.tenant = null;
  const token = readCookie(req.headers.cookie, TENANT_COOKIE);
  if (token) req.tenant = await findTenantSession(pool, token);
  next();
};

export function requireTenant(req, _res, next) {
  if (!req.tenant) return next(new AppError(401, 'SIGNED_OUT', 'Open the link your PG sent you again'));
  return next();
}

/** For changes: a tenant who moved out (or a paused / archived PG) can only look. */
export function requireWritable(req, _res, next) {
  if (req.tenant?.readOnly)
    return next(
      new AppError(403, 'READ_ONLY', 'You can see your records here, but nothing can be sent any more.'),
    );
  return next();
}
