// Blocks password guessing and sign-up spam. Counts live in the database (survive restarts and
// work across several server instances).
export const LOGIN_FAILS_PER_MOBILE = 5;
export const LOGIN_LOCK_MINUTES = 15;
export const LOGIN_FAILS_PER_IP = 30;

/** Minutes until this mobile / IP may try again, or 0 if allowed now. */
export async function loginWaitMinutes(db, { mobile, ip }) {
  const byMobile = await db.query(
    `SELECT created_at FROM login_attempts
      WHERE kind = 'login' AND mobile = $1 AND NOT ok
        AND created_at > greatest(
              now() - make_interval(mins => $2),
              coalesce((SELECT max(created_at) FROM login_attempts WHERE kind = 'login' AND mobile = $1 AND ok),
                       '-infinity'))
      ORDER BY created_at DESC LIMIT $3`,
    [mobile, LOGIN_LOCK_MINUTES, LOGIN_FAILS_PER_MOBILE],
  );
  let waitMs = 0;
  if (byMobile.rows.length >= LOGIN_FAILS_PER_MOBILE) {
    const unlock = new Date(byMobile.rows.at(-1).created_at).getTime() + LOGIN_LOCK_MINUTES * 60_000;
    waitMs = unlock - Date.now();
  }
  const byIp = await db.query(
    `SELECT count(*)::int AS n, min(created_at) AS first FROM login_attempts
      WHERE kind = 'login' AND ip = $1 AND NOT ok AND created_at > now() - make_interval(mins => $2)`,
    [ip, LOGIN_LOCK_MINUTES],
  );
  if (byIp.rows[0].n >= LOGIN_FAILS_PER_IP) {
    waitMs = Math.max(
      waitMs,
      new Date(byIp.rows[0].first).getTime() + LOGIN_LOCK_MINUTES * 60_000 - Date.now(),
    );
  }
  return waitMs > 0 ? Math.max(1, Math.ceil(waitMs / 60_000)) : 0;
}

export async function signupBlocked(db, ip, limit) {
  const { rows } = await db.query(
    `SELECT count(*)::int AS n FROM login_attempts
      WHERE kind = 'signup' AND ip = $1 AND created_at > now() - interval '1 hour'`,
    [ip],
  );
  return rows[0].n >= limit;
}

export const recordAttempt = (db, { kind, mobile = null, ip, ok }) =>
  db.query('INSERT INTO login_attempts (kind, mobile, ip, ok) VALUES ($1, $2, $3, $4)', [
    kind,
    mobile,
    String(ip || 'unknown').slice(0, 64),
    ok,
  ]);

/** Housekeeping: old attempts and long-dead sessions are removed (they hold no money or tenant data). */
export async function cleanup(db) {
  await db.query("DELETE FROM login_attempts WHERE created_at < now() - interval '30 days'");
  await db.query("DELETE FROM tenant_link_attempts WHERE created_at < now() - interval '30 days'");
  await db.query(
    "DELETE FROM sessions WHERE (revoked_at IS NOT NULL OR expires_at < now()) AND last_seen_at < now() - interval '90 days'",
  );
}
