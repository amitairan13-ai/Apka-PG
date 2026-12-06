// Request guards: cross-site protection, who is signed in, which PGs they may open and what they may
// do in each one (brief Part 1 A5: on the server, default deny).
import { AppError, notFound } from '../http/errors.js';
import { uuid } from '../schemas.js';
import { ALWAYS, checkAction, OWNER_ONLY, SWITCHES } from './permissions.js';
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

/** The signed-in person, as every route sees it (from findSession's row). */
export function userFromSession(s) {
  return {
    id: s.id,
    accountId: s.account_id,
    name: s.name,
    mobile: s.mobile,
    altMobile: s.alt_mobile,
    isOwner: s.role === 'owner',
    // For the activity log: "owner", or this person's role in the PG they are working in.
    role: s.role === 'owner' ? 'owner' : 'member',
    businessName: s.business_name,
    plan: s.plan,
    trialEndsAt: s.trial_ends_at,
    paidUntil: s.paid_until,
    sessionId: s.session_id,
    access: s.access || [],
  };
}

/** Attaches req.user if the cookie belongs to a live session of an active user. */
export const loadUser = (pool) => async (req, _res, next) => {
  req.user = null;
  const token = readCookie(req.headers.cookie, COOKIE);
  if (token) {
    const s = await findSession(pool, token);
    if (s) req.user = userFromSession(s);
  }
  next();
};

export function requireUser(req, _res, next) {
  if (!req.user) return next(new AppError(401, 'SIGNED_OUT', 'Please sign in again'));
  return next();
}

const ALL_SWITCHES = new Set([ALWAYS, ...SWITCHES]);

/**
 * What this user may do in one PG: { role, perms: Set } — or null if they have no access to it.
 * The primary owner may do everything in every PG of the account (whether the PG exists and is
 * theirs is checked by loadProperty, which answers 404 otherwise).
 */
export function accessFor(user, propertyId) {
  if (!user) return null;
  if (user.isOwner) return { role: 'owner', perms: ALL_SWITCHES };
  const row =
    user.access.find((a) => a.property_id === propertyId) || user.access.find((a) => a.property_id === null);
  if (!row) return null;
  return { role: row.role, perms: new Set([ALWAYS, ...row.permissions]) };
}

/** True if the user has this switch in at least one PG (the owner always). */
export const hasAnywhere = (user, action) =>
  Boolean(user) &&
  (user.isOwner || action === ALWAYS || user.access.some((a) => a.permissions.includes(action)));

/**
 * Lets the request through only if the user may do `action`:
 *  - owner-only actions (add / archive a PG): the primary owner only;
 *  - in a PG (the :propertyId in the address, or `param`): they must have access to that PG — or the
 *    answer is 404, exactly like a PG that doesn't exist — and the switch there;
 *  - not in one PG (e.g. Team & access): the switch in at least one PG; the route narrows further.
 */
export const requirePermission = (action, { param = 'propertyId' } = {}) => {
  checkAction(action); // a typo fails when the server starts, not silently later
  return (req, _res, next) => {
    if (!req.user) return next(new AppError(401, 'SIGNED_OUT', 'Please sign in again'));
    if (OWNER_ONLY.includes(action)) {
      if (!req.user.isOwner)
        return next(new AppError(403, 'NOT_ALLOWED', 'Only the owner of the business can do this'));
      return next();
    }
    const propertyId = req.params[param];
    if (propertyId === undefined) {
      if (!hasAnywhere(req.user, action)) return next(notAllowed());
      return next();
    }
    if (!uuid.safeParse(propertyId).success) return next(notFound('PG'));
    const access = accessFor(req.user, propertyId);
    if (!access) return next(notFound('PG'));
    if (!access.perms.has(action)) return next(notAllowed());
    req.access = access;
    if (!req.user.isOwner) req.user.role = access.role;
    return next();
  };
};

const notAllowed = () =>
  new AppError(403, 'NOT_ALLOWED', 'You don’t have access to do this. Ask the owner to give it to you.');

/** Inside a route: may this user also do `action` in the PG of this request? */
export function allowed(req, action) {
  checkAction(action);
  const access = req.access || accessFor(req.user, req.params.propertyId);
  return Boolean(access?.perms.has(action));
}

/** 404 for anything that isn't a valid id (never a database error). */
export function parseId(value, what = 'Item') {
  if (!uuid.safeParse(value).success) throw notFound(what);
  return value;
}

/**
 * The PG in :propertyId, if this user may open it. Another owner's PG (or one this person has no
 * access to) answers 404 — exactly like a PG that doesn't exist — so ids can't be probed.
 */
export async function loadProperty(db, user, propertyId) {
  const id = parseId(propertyId, 'PG');
  if (!accessFor(user, id)) throw notFound('PG');
  const { rows } = await db.query('SELECT * FROM properties WHERE id = $1 AND account_id = $2', [
    id,
    user.accountId,
  ]);
  if (!rows[0]) throw notFound('PG');
  return rows[0];
}

/** Every PG this user may open (archived ones too, marked), by name. */
export async function listProperties(db, user) {
  const all = user.isOwner || user.access.some((a) => a.property_id === null);
  const ids = user.access.map((a) => a.property_id).filter(Boolean);
  const { rows } = await db.query(
    `SELECT * FROM properties WHERE account_id = $1 AND ($2 OR id = ANY($3::uuid[]))
      ORDER BY archived_at IS NOT NULL, lower(name)`,
    [user.accountId, all, ids],
  );
  return rows;
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** An archived PG is read-only (brief B5): its history stays, nothing new can be written to it. */
export const archivedGuard = (pool) => async (req, _res, next) => {
  if (SAFE_METHODS.has(req.method) || /^\/restore\/?$/.test(req.path)) return next();
  const id = req.params.propertyId;
  if (!req.user || !uuid.safeParse(id).success) return next();
  const { rows } = await pool.query('SELECT archived_at FROM properties WHERE id = $1 AND account_id = $2', [
    id,
    req.user.accountId,
  ]);
  if (rows[0]?.archived_at && accessFor(req.user, id))
    return next(
      new AppError(409, 'PG_ARCHIVED', 'This PG is archived, so nothing can be changed. Restore it first.'),
    );
  return next();
};

/**
 * A paused account (set in the founder panel) can still sign in and see everything, but can't
 * change anything until it is switched back on.
 */
export function pausedGuard(req, _res, next) {
  if (!req.user || req.user.plan !== 'paused' || SAFE_METHODS.has(req.method)) return next();
  if (req.path.startsWith('/auth/')) return next(); // sign out, change password
  return next(
    new AppError(
      403,
      'ACCOUNT_PAUSED',
      'Your Apka PG account is paused, so nothing can be changed. Contact Apka PG to switch it back on.',
    ),
  );
}
