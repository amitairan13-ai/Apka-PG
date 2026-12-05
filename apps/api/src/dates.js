// Calendar dates as 'YYYY-MM-DD' text (no time, no timezone). "Today" is India's today.

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isRealDate(s) {
  const m = ISO.exec(s);
  if (!m) return false;
  const [y, mo, da] = m.slice(1).map(Number);
  const d = new Date(Date.UTC(y, mo - 1, da));
  return d.getUTCFullYear() === y && d.getUTCMonth() === mo - 1 && d.getUTCDate() === da;
}

const toDate = (s) => new Date(`${s}T00:00:00Z`);
const toText = (d) => d.toISOString().slice(0, 10);

/** Today's date in India. */
export function todayIndia(now = new Date()) {
  return toText(new Date(now.getTime() + 330 * 60_000));
}

export function addDays(s, n) {
  const d = toDate(s);
  d.setUTCDate(d.getUTCDate() + n);
  return toText(d);
}

/** Like PostgreSQL: 31 Jan + 1 month = 28/29 Feb (the day is clamped to the month's last day). */
export function addMonths(s, n) {
  const [y, m, d] = s.split('-').map(Number);
  const total = y * 12 + (m - 1) + n;
  const ny = Math.floor(total / 12);
  const nm = total % 12;
  const last = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
  return toText(new Date(Date.UTC(ny, nm, Math.min(d, last))));
}

/** A yearly agreement of `months` from `start` ends the day before the same date `months` later. */
export const agreementEnd = (start, months) => addDays(addMonths(start, months), -1);

export const monthOf = (s) => s.slice(0, 7);

/** "31-01-2026", "31/1/2026", "2026-01-31" → "2026-01-31"; anything else → null. */
export function parseDateText(text) {
  const t = String(text ?? '').trim();
  let y;
  let m;
  let d;
  let r = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t);
  if (r) [, y, m, d] = r;
  else if ((r = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(t))) [, d, m, y] = r;
  else return null;
  const s = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  return isRealDate(s) ? s : null;
}
