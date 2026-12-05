// Request guards: cross-site protection, who is signed in, what their role allows, which PGs they may open.
import { AppError, notFound } from '../http/errors.js';
import { uuid } from '../schemas.js';
import { can } from './permissions.js';
import { COOKIE, findSession, readCookie } from './sessions.js';

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Blocks requests forged by other websites. A change (POST/PATCH/…) must be JSON or an image
 * upload — a plain HTML form on another site can send neither — and, when the browser says where
 * it came from, that must be this site.
 */
export function crossSiteGuard(req, _res, next) {
  if (SAFE.has(req.method)) return next();
  const origin = req.get('origin');
  if (origin) {
    let host;
    try {
      host = new URL(origin).host;
    } catch {
      host = null; // unreadable origin = not this site
    }
    if (host !== req.get('host')) return next(new AppError(403, 'CROSS_SITE', 'Request blocked'));
  }
  if (!req.is(['application/json', 'image/jpeg', 'image/png', 'image/webp'])) {
    return next(new AppError(415, 'JSON_ONLY', 'Send the request as JSON'));
  }
  return next();
}

/** Attaches req.user if the cookie belongs to a live session of an active user. */
export const loadUser = (pool) => async (req, _res, next) => {
  req.user = null;
  const token = readCookie(req.headers.cookie, COOKIE);
  if (token) {
    const s = await findSession(pool, token);
    if (s) {
      req.user = {
        id: s.id,
        accountId: s.account_id,
        name: s.name,
        mobile: s.mobile,
        role: s.role,
        businessName: s.business_name,
        sessionId: s.session_id,
      };
    }
  }
  next();
};

export function requireUser(req, _res, next) {
  if (!req.user) return next(new AppError(401, 'SIGNED_OUT', 'Please sign in again'));
  return next();
}

export const requirePermission = (action) => (req, _res, next) => {
  if (!req.user) return next(new AppError(401, 'SIGNED_OUT', 'Please sign in again'));
  if (!can(req.user.role, action)) {
    return next(new AppError(403, 'NOT_ALLOWED', 'Your role isn’t allowed to do this. Ask the owner.'));
  }
  return next();
};

/** 404 for anything that isn't a valid id (never a database error). */
export function parseId(value, what = 'Item') {
  if (!uuid.safeParse(value).success) throw notFound(what);
  return value;
}

/**
 * The PG in :propertyId, if this user may open it. Another owner's PG (or one not assigned to
 * this staff member) answers 404 — exactly like a PG that doesn't exist — so ids can't be probed.
 */
export async function loadProperty(db, user, propertyId) {
  const id = parseId(propertyId, 'PG');
  const { rows } =
    user.role === 'owner'
      ? await db.query('SELECT * FROM properties WHERE id = $1 AND account_id = $2', [id, user.accountId])
      : await db.query(
          `SELECT p.* FROM properties p
             JOIN user_properties up ON up.property_id = p.id AND up.user_id = $3
            WHERE p.id = $1 AND p.account_id = $2`,
          [id, user.accountId, user.id],
        );
  if (!rows[0]) throw notFound('PG');
  return rows[0];
}

/** Every PG this user may open, by name. */
export async function listProperties(db, user) {
  const { rows } =
    user.role === 'owner'
      ? await db.query('SELECT * FROM properties WHERE account_id = $1 ORDER BY lower(name)', [
          user.accountId,
        ])
      : await db.query(
          `SELECT p.* FROM properties p
             JOIN user_properties up ON up.property_id = p.id AND up.user_id = $2
            WHERE p.account_id = $1 ORDER BY lower(p.name)`,
          [user.accountId, user.id],
        );
  return rows;
}
