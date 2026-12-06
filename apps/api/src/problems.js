// Problems: unexpected errors on the server or in someone's browser. Each one is kept, grouped
// (the same error again only adds to its count), shown in the founder panel, and, when
// ALERT_WEBHOOK_URL is set, sent as an alert to the founder's phone (Discord, Slack or Telegram).
//
// Rules:
// - Recording a problem never throws and never slows a request down for long.
// - No tenant data: no request bodies; long numbers and e-mail addresses are removed from messages.
// - At most one alert per problem per hour, and at most 20 alerts an hour in all.
import { createHash } from 'node:crypto';

const HOUR = 60 * 60 * 1000;
const MAX_ALERTS_PER_HOUR = 20;

/** Removes what could identify a person: e-mail addresses, numbers of 5+ digits, ids. */
export function scrubText(v, max) {
  return String(v ?? '')
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email]')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ':id')
    .replace(/\+?\d[\d\s-]{3,}\d/g, (m) => (m.replace(/\D/g, '').length >= 5 ? '#' : m))
    .slice(0, max);
}

/** The same error from the same place is one problem. Numbers and ids don't make a new one. */
export function fingerprint({ source, message, place, stack }) {
  const firstFrame = (stack.split('\n').find((l) => /^\s*at\s/.test(l)) || '').trim();
  return createHash('sha256')
    .update([source, message, place.replace(/\?.*$/, ''), firstFrame].join('|'))
    .digest('hex');
}

/** The webhook's own format: Discord wants "content", Telegram "chat_id" + "text", Slack "text". */
export function alertBody(url, text) {
  const u = new URL(url);
  if (/(^|\.)discord(app)?\.com$/.test(u.hostname)) return { content: text.slice(0, 1900) };
  if (u.hostname === 'api.telegram.org')
    return { chat_id: u.searchParams.get('chat_id'), text: text.slice(0, 3900) };
  return { text: text.slice(0, 3900) };
}

export function createProblems({ pool, config = {}, logger, fetchImpl = globalThis.fetch }) {
  const sentAt = new Map(); // fingerprint → time; used when the database can't be reached
  let windowStart = Date.now();
  let sentInWindow = 0;

  function allowedToSend() {
    if (Date.now() - windowStart > HOUR) {
      windowStart = Date.now();
      sentInWindow = 0;
    }
    if (sentInWindow >= MAX_ALERTS_PER_HOUR) return false;
    sentInWindow += 1;
    return true;
  }

  async function send(p, count) {
    const url = config.alertWebhookUrl;
    if (!url || !allowedToSend()) return false;
    const where = p.source === 'browser' ? 'in a browser' : 'on the server';
    const text =
      `⚠️ Apka PG: a problem ${where}${count > 1 ? ` (${count} times so far)` : ''}\n` +
      `${p.message}${p.place ? `\nWhere: ${p.place}` : ''}\n` +
      (config.publicUrl
        ? `Details: ${config.publicUrl}/founder/problems`
        : 'Details: founder panel → Problems');
    try {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(alertBody(url, text)),
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) logger?.warn('alert not delivered', { status: res.status });
      return res.ok;
    } catch (err) {
      logger?.warn('alert not delivered', { err: err.message });
      return false;
    }
  }

  /** Keeps the problem and, if it is new (or back after being marked fixed), sends an alert. */
  async function record({ source = 'server', message, place = '', stack = '' }) {
    try {
      const p = {
        source,
        message: scrubText(message, 500).trim() || 'Unknown error',
        place: scrubText(place, 200),
        stack: scrubText(stack, 4000),
      };
      const fp = fingerprint(p);
      let row = null;
      try {
        const { rows } = await pool.query(
          `WITH before AS (SELECT fixed_at FROM app_errors WHERE fingerprint = $1)
           INSERT INTO app_errors (fingerprint, source, message, place, stack)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (fingerprint) DO UPDATE
             SET count = app_errors.count + 1, last_at = now(), stack = EXCLUDED.stack, fixed_at = NULL
           RETURNING id, count, alerted_at, (SELECT fixed_at FROM before) AS was_fixed_at`,
          [fp, p.source, p.message, p.place, p.stack],
        );
        row = rows[0];
      } catch (err) {
        logger?.warn('problem not saved', { err: err.message });
      }
      let due;
      if (row) {
        // One alert per problem per hour; again at once if it comes back after being marked fixed.
        const { rows } = await pool.query(
          `UPDATE app_errors SET alerted_at = now()
            WHERE id = $1 AND (alerted_at IS NULL OR alerted_at < now() - interval '1 hour' OR $2)
            RETURNING id`,
          [row.id, Boolean(row.was_fixed_at)],
        );
        due = rows.length > 0;
      } else {
        // The database is down (often the problem itself): remember in memory instead.
        due = !(Date.now() - (sentAt.get(fp) ?? 0) < HOUR);
        if (due) sentAt.set(fp, Date.now());
      }
      if (due) await send(p, row?.count ?? 1);
    } catch (err) {
      logger?.warn('problem not recorded', { err: err.message });
    }
  }

  return { record };
}
