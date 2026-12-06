// Server-side sign-in sessions. The browser holds a random token in an http-only cookie (scripts
// can't read it); the database holds only its SHA-256 hash. Sessions can be ended at any time:
// sign out, sign out of all devices, staff switched off, password changed.
import { createHash, randomBytes } from 'node:crypto';

export const COOKIE = 'apka_sid';
export const IDLE_DAYS = 30; // signed out after 30 days without use
export const MAX_DAYS = 180; // and always after 180 days
const TOUCH_EVERY_MS = 60 * 60 * 1000; // extend at most once an hour (no write on every request)

export const hashToken = (token) => createHash('sha256').update(token).digest('hex');

export async function createSession(client, { userId, userAgent, ip }) {
  const token = randomBytes(32).toString('base64url');
  await client.query(
    `INSERT INTO sessions (token_hash, user_id, expires_at, user_agent, ip)
     VALUES ($1, $2, now() + make_interval(days => $3), $4, $5)`,
    [
      hashToken(token),
      userId,
      IDLE_DAYS,
      (userAgent || '').slice(0, 300) || null,
      (ip || '').slice(0, 64) || null,
    ],
  );
  return token;
}

/** The signed-in user for a cookie token, or null. Also slides the expiry forward. */
export async function findSession(pool, token) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 100) return null;
  const { rows } = await pool.query(
    `SELECT s.id AS session_id, s.last_seen_at, s.created_at AS session_created,
            u.id, u.account_id, u.name, u.mobile, u.alt_mobile, u.role,
            a.business_name, a.plan, a.trial_ends_at, to_char(a.paid_until, 'YYYY-MM-DD') AS paid_until,
            -- Access is read fresh on every request, so a change applies at the person's next tap.
            (SELECT coalesce(json_agg(json_build_object('property_id', pa.property_id, 'role', pa.role,
                                                        'permissions', pa.permissions)), '[]'::json)
               FROM property_access pa WHERE pa.user_id = u.id) AS access
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       JOIN accounts a ON a.id = u.account_id
      WHERE s.token_hash = $1
        AND s.revoked_at IS NULL
        AND s.expires_at > now()
        AND s.created_at > now() - make_interval(days => $2)
        AND u.active`,
    [hashToken(token), MAX_DAYS],
  );
  const s = rows[0];
  if (!s) return null;
  if (Date.now() - new Date(s.last_seen_at).getTime() > TOUCH_EVERY_MS) {
    await pool.query(
      `UPDATE sessions SET last_seen_at = now(), expires_at = now() + make_interval(days => $2) WHERE id = $1`,
      [s.session_id, IDLE_DAYS],
    );
  }
  return s;
}

export const revokeSession = (db, sessionId) =>
  db.query('UPDATE sessions SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL', [sessionId]);

/** Ends every session of a user, except optionally the current one. Returns how many ended. */
export async function revokeUserSessions(db, userId, { except } = {}) {
  const r = await db.query(
    `UPDATE sessions SET revoked_at = now()
      WHERE user_id = $1 AND revoked_at IS NULL AND ($2::uuid IS NULL OR id <> $2::uuid)`,
    [userId, except || null],
  );
  return r.rowCount;
}

export function setSessionCookie(res, token, { secure }) {
  res.cookie(COOKIE, token, {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    path: '/',
    maxAge: MAX_DAYS * 24 * 60 * 60 * 1000,
  });
}

export function clearSessionCookie(res, { secure }) {
  res.clearCookie(COOKIE, { httpOnly: true, secure, sameSite: 'lax', path: '/' });
}

/** Reads one cookie without a cookie-parser dependency. */
export function readCookie(header, name) {
  if (!header || typeof header !== 'string') return null;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) {
      try {
        return decodeURIComponent(part.slice(i + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}
