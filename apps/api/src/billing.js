// Monthly billing rules (brief §5 rules 3, 4, 7, 8, 10, 11). The pure functions here hold the maths
// (periods, pro-rata, the electricity split, oldest-due-first allocation) so they can be tested on
// thousands of random cases; generate.js puts them together inside one database transaction.
import { addDays, addMonths } from './dates.js';

/** '2026-02' → 28. */
export function daysInMonth(ym) {
  const [y, m] = ym.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}
export const monthStart = (ym) => `${ym}-01`;
export const monthEnd = (ym) => `${ym}-${String(daysInMonth(ym)).padStart(2, '0')}`;
export const addMonthsYm = (ym, n) => addMonths(`${ym}-01`, n).slice(0, 7);

const DAY = 86_400_000;
const num = (s) => Date.parse(`${s}T00:00:00Z`) / DAY;

/** Days from a to b, both included. */
export const daysIncl = (a, b) => num(b) - num(a) + 1;

/**
 * Days that [start, end] (both included) shares with a stay [from, to) — `to` is the day they leave
 * (not a night there); null = still there.
 */
export function overlapDays(start, end, from, to) {
  const s = Math.max(num(start), num(from));
  const e = Math.min(num(end) + 1, to ? num(to) : Infinity);
  return Math.max(0, e - s);
}

/**
 * The bill period of month `ym`. Calendar: 1st to last day. Anniversary: from the tenant's move-in
 * day in that month (31st → the month's last day) to the day before the same day next month.
 */
export function periodFor(cycle, moveIn, ym) {
  if (cycle === 'calendar') return [monthStart(ym), monthEnd(ym)];
  const day = Number(moveIn.slice(8, 10));
  const at = (m) => `${m}-${String(Math.min(day, daysInMonth(m))).padStart(2, '0')}`;
  return [at(ym), addDays(at(addMonthsYm(ym, 1)), -1)];
}

/** Due date: calendar = due day of the month; anniversary = first day of the period; never before move-in. */
export function dueDateFor(cycle, dueDay, ym, periodStart, moveIn) {
  const d =
    cycle === 'calendar'
      ? `${ym}-${String(Math.min(dueDay, daysInMonth(ym))).padStart(2, '0')}`
      : periodStart;
  return moveIn > d ? moveIn : d;
}

/**
 * Pro-rata (rule 8): full × days ÷ period days, rounded to whole rupees (rule 4).
 * A full period is charged exactly as agreed, paise included.
 */
export function proRata(full, days, len) {
  if (!full) return 0;
  if (days >= len) return full;
  const n = full * days; // paise × days: well inside exact integer range
  const d = len * 100;
  return Math.floor((2 * n + d) / (2 * d)) * 100; // round half up, to whole rupees
}

/**
 * Splits `cost` (paise) by bed-days (rule 7): each share rounded down to whole rupees, the rest
 * (rupees and paise) to the one with the most days (then the earliest `order`), so the shares add
 * up exactly to the cost. people: [{ id, days, order }].
 */
export function splitByDays(cost, people) {
  const out = new Map();
  const total = people.reduce((s, p) => s + p.days, 0);
  if (!total || !cost) {
    for (const p of people) out.set(p.id, 0);
    return out;
  }
  let given = 0;
  let top = null;
  for (const p of people) {
    const share = Math.floor((cost * p.days) / total / 100) * 100;
    out.set(p.id, share);
    given += share;
    if (!top || p.days > top.days || (p.days === top.days && p.order < top.order)) top = p;
  }
  out.set(top.id, out.get(top.id) + cost - given);
  return out;
}

/** Bill lines that are a monthly service (food, laundry, parking, Wi-Fi, a PG's own). */
export const SERVICE_KINDS = new Set(['food', 'laundry', 'parking', 'wifi', 'service']);
const KIND_NAME = { food: 'Food', laundry: 'Laundry', parking: 'Parking', wifi: 'Wi-Fi', service: 'Service' };

const rs = (p) => `₹${(p / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

/**
 * The lines of one bill. t: the tenant's monthly amounts; elec: [{ label, amount }].
 * Discount never takes the bill below zero; GST on what's left, whole rupees.
 */
export function buildLines({
  rent,
  food = 0,
  laundry = 0,
  parking = 0,
  charges,
  discount,
  days,
  len,
  elec = [],
  gstPct = 0,
}) {
  const part = days < len;
  const tag = part ? ` · ${days} of ${len} days` : '';
  const lines = [];
  const add = (kind, label, full, amount) => {
    if (amount) lines.push({ kind, label, full_month_amount: full, amount });
  };
  add('rent', `Rent${tag}`, rent, proRata(rent, days, len));
  // Services in bill order: [{ kind, label, full, included }] (from the PG's services), or the three
  // old ones. "Included in rent" shows as a ₹0 line so the tenant sees what they get (5.2a).
  const list = charges ?? [
    { kind: 'food', label: 'Food', full: food },
    { kind: 'laundry', label: 'Laundry', full: laundry },
    { kind: 'parking', label: 'Parking', full: parking },
  ];
  for (const x of list)
    if (x.included) lines.push({ kind: x.kind, label: x.label, full_month_amount: 0, amount: 0 });
    else add(x.kind, `${x.label}${tag}`, x.full, proRata(x.full, days, len));
  for (const e of elec) add('elec', e.label, e.full ?? null, e.amount);
  const before = lines.reduce((s, l) => s + l.amount, 0);
  const disc = Math.min(proRata(discount, days, len), before);
  if (disc > 0) add('disc', `Discount${tag}`, -discount, -disc);
  const sub = before - Math.max(disc, 0);
  if (gstPct > 0 && sub > 0) add('gst', `GST ${gstPct}%`, null, Math.round((sub * gstPct) / 100 / 100) * 100);
  return { lines, total: lines.reduce((s, l) => s + l.amount, 0) };
}

export const describeMeter = (roomNo, units, rate, days, total) =>
  `Electricity, room ${roomNo}: ${units} units × ${rs(rate)}, ${days} of ${total} bed-days`;

/**
 * Oldest-due-first (rule 10). rows: the tenant's dues-bucket ledger rows { id, kind, amount,
 * entry_date, seq, reverses_id, invoice_id, due_date, opening }. A reversed row and its reversal both drop
 * out. Every payment or credit pays the oldest charge first.
 * Returns { charges: [{ ...row, paid, due, status, overdue }], dues, overdue, oldest_due }.
 */
export function allocate(rows, { today, graceDays }) {
  const reversed = new Set(rows.filter((r) => r.reverses_id).map((r) => r.reverses_id));
  const live = rows.filter((r) => !r.reverses_id && !reversed.has(r.id));
  const order = (a, b) =>
    a.entry_date < b.entry_date ? -1 : a.entry_date > b.entry_date ? 1 : a.seq - b.seq;
  const charges = live.filter((r) => r.amount > 0).sort(order);
  let pot = -live.filter((r) => r.amount < 0).reduce((s, r) => s + r.amount, 0);
  let overdue = 0;
  let oldest = null;
  const limit = addDays(today, -graceDays);
  const out = charges.map((c) => {
    const paid = Math.min(pot, c.amount);
    pot -= paid;
    const due = c.amount - paid;
    const dueDate = c.due_date || c.entry_date;
    // Opening dues are arrears from before the app: already late. Everything else gets the grace days.
    const late = due > 0 && (c.opening || dueDate < limit);
    if (late) overdue += due;
    if (due > 0 && (!oldest || dueDate < oldest)) oldest = dueDate;
    const status = due === 0 ? 'paid' : late ? 'overdue' : paid > 0 ? 'partly_paid' : 'unpaid';
    return { ...c, paid, due, due_date: dueDate, status, overdue: late };
  });
  const dues = live.reduce((s, r) => s + r.amount, 0);
  return { charges: out, dues, overdue, oldest_due: oldest, cancelled: [...reversed] };
}

/** Status of each bill of a tenant: Map invoiceId → { status, paid, due }. */
export function billStatuses(rows, opts) {
  const a = allocate(rows, opts);
  const map = new Map();
  for (const c of a.charges) if (c.kind === 'invoice') map.set(c.invoice_id, c);
  for (const r of rows)
    if (r.kind === 'invoice' && a.cancelled.includes(r.id))
      map.set(r.invoice_id, { status: 'cancelled', paid: 0, due: 0 });
  return { map, ...a };
}

// ── Move-out (rule 13) ───────────────────────────────────────────────────

/** Short-notice charge: rent × short days ÷ 30, whole rupees (half up). */
export function shortNoticeCharge(rent, shortDays) {
  if (!rent || shortDays <= 0) return 0;
  const n = rent * shortDays; // paise × days
  const d = 30 * 100;
  return Math.floor((2 * n + d) / (2 * d)) * 100;
}

/** Days of notice served before the move-out date, and how many short of the notice period. */
export function noticeServed(noticeDate, moveOut, noticeDays) {
  const served = noticeDate && noticeDate <= moveOut ? daysIncl(noticeDate, moveOut) - 1 : 0;
  return { served, short: Math.max(0, noticeDays - served) };
}

/**
 * A bill worked out again as if it ended on the move-out date: newDays of its period_days.
 * lines: its saved lines. Meter electricity (last month's units) stays as billed; everything charged
 * by the day is pro-rated again, the discount and GST follow. Returns the new total.
 */
export function shortenedTotal(lines, { newDays, len, gstPct }) {
  const full = (kind) => lines.find((l) => l.kind === kind)?.full_month_amount ?? 0;
  const elec = lines
    .filter((l) => l.kind === 'elec')
    .map((l) => ({
      label: l.label,
      full: l.full_month_amount,
      amount:
        l.full_month_amount === null
          ? l.amount
          : Math.min(l.amount, proRata(l.full_month_amount, newDays, len)),
    }));
  // Service lines keep their name; the "· 12 of 31 days" part is worked out again.
  const charges = lines
    .filter((l) => SERVICE_KINDS.has(l.kind))
    .map((l) => ({
      kind: l.kind,
      label: (l.label ?? KIND_NAME[l.kind]).replace(/ · \d+ of \d+ days$/, ''),
      full: l.full_month_amount ?? 0,
    }));
  return buildLines({
    rent: full('rent'),
    charges,
    discount: -full('disc'),
    days: newDays,
    len,
    elec,
    gstPct,
  }).total;
}

/**
 * The parts of a meter room's month, cut at move-out readings. opening/closing: the month's
 * readings (closing null = not read yet: the part after the last cut is left out).
 * cuts: [{ cut_date, reading }] sorted by date. Returns [{ from, to (day after), units }].
 */
export function meterParts(ym, opening, closing, cuts) {
  const parts = [];
  let from = monthStart(ym);
  let at = opening;
  for (const c of cuts) {
    parts.push({ from, to: c.cut_date, units: c.reading - at });
    from = c.cut_date;
    at = c.reading;
  }
  if (closing !== null && closing !== undefined)
    parts.push({ from, to: addDays(monthEnd(ym), 1), units: closing - at });
  return parts;
}

/**
 * Everyone's share of a meter room's month (rule 7, part by part).
 * people: [{ id, order, stays: [{ from, to }] }] (to = day they left that bed, null = still there).
 * Returns Map id → { amount, days }.
 */
export function meterShares(parts, rate, people) {
  const out = new Map(people.map((p) => [p.id, { amount: 0, days: 0 }]));
  for (const part of parts) {
    const inPart = people
      .map((p) => ({
        id: p.id,
        order: p.order,
        days: p.stays.reduce((s, st) => s + overlapDays(part.from, addDays(part.to, -1), st.from, st.to), 0),
      }))
      .filter((p) => p.days > 0);
    const shares = splitByDays(part.units * rate, inPart);
    for (const p of inPart) {
      const o = out.get(p.id);
      o.amount += shares.get(p.id);
      o.days += p.days;
    }
  }
  return out;
}
