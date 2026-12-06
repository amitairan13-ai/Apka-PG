// Dues & reminders, the Home summary, reports and the activity log (brief §6, milestone 7).
// Nothing here changes money: every figure is worked out from the ledger, invoices and expenses.
import express from 'express';
import { z } from 'zod';
import { audit } from '../audit.js';
import { addMonthsYm, daysIncl } from '../billing.js';
import { monthName } from '../generate.js';
import { addDays, todayIndia } from '../dates.js';
import { inOrder, withTransaction } from '../db/tx.js';
import { badRequest, conflict, notFound } from '../http/errors.js';
import { validate } from '../http/validate.js';
import { balances, duesStates, lockTenant, MODES } from '../ledger.js';
import { allowed, loadProperty, parseId, requirePermission } from '../auth/middleware.js';
import { bedStatuses } from '../beds.js';

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
export const REMIND_AGAIN_SECONDS = 60; // a double tap records one reminder, not two

/** The bed a tenant is in (or was last in). */
export const BED_LABEL = `(SELECT r.room_no || '-' || b.bed_no FROM bed_stays s JOIN beds b ON b.id = s.bed_id
    JOIN rooms r ON r.id = b.room_id WHERE s.tenant_id = t.id AND NOT s.voided
    ORDER BY s.from_date DESC LIMIT 1)`;

/** A ledger row that hasn't been reversed and isn't itself a reversal. */
const LIVE = `l.kind <> 'reversal' AND NOT EXISTS (SELECT 1 FROM ledger x WHERE x.reverses_id = l.id)`;

const rs = (p) => `₹${(p / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

/** The WhatsApp reminder, in plain words, with the PG's UPI ID when it has one. */
export function reminderText({ name, pgName, amount, bed, upi }) {
  const first = String(name).trim().split(/\s+/)[0];
  return (
    `Hi ${first}, this is ${pgName}. Your pending amount is ${rs(amount)}` +
    (bed ? ` for bed ${bed}` : '') +
    `. Please pay${upi ? ` by UPI to ${upi}` : ''} and share the screenshot. Thank you.`
  );
}

const daysBetween = (a, b) => daysIncl(a, b) - 1;
const currentMonth = () => todayIndia().slice(0, 7);

/** Every tenant who owes money, oldest due first, with their last reminder. */
async function duesList(db, p, today) {
  const { rows: tenants } = await db.query(
    `SELECT t.id, t.name, t.mobile, t.status, t.move_in, t.notice_date, ${BED_LABEL} AS bed_label
       FROM tenants t WHERE t.property_id = $1 AND EXISTS (SELECT 1 FROM ledger l WHERE l.tenant_id = t.id)`,
    [p.id],
  );
  const states = await duesStates(
    db,
    tenants.map((t) => t.id),
    { today, graceDays: p.grace_days },
  );
  const { rows: reminded } = await db.query(
    `SELECT DISTINCT ON (tenant_id) tenant_id, sent_at, amount FROM reminders
      WHERE property_id = $1 ORDER BY tenant_id, sent_at DESC`,
    [p.id],
  );
  const last = new Map(reminded.map((r) => [r.tenant_id, r]));
  return tenants
    .map((t) => {
      const st = states.get(t.id);
      const oldest = st.oldest_due;
      return {
        id: t.id,
        name: t.name,
        mobile: t.mobile,
        status: t.status,
        state:
          t.status !== 'active'
            ? t.status
            : t.move_in > today
              ? 'booked'
              : t.notice_date
                ? 'notice'
                : 'staying',
        bed_label: t.bed_label,
        dues: st.dues,
        overdue: st.overdue,
        oldest_due: oldest,
        days_late: oldest && oldest < today ? daysBetween(oldest, today) : 0,
        past_grace: st.overdue > 0,
        last_reminded_at: last.get(t.id)?.sent_at ?? null,
        reminder_text: reminderText({
          name: t.name,
          pgName: p.name,
          amount: Math.max(st.dues, 0),
          bed: t.bed_label,
          upi: p.upi_id,
        }),
      };
    })
    .filter((t) => t.dues > 0)
    .sort((a, b) =>
      (a.oldest_due || today) < (b.oldest_due || today)
        ? -1
        : (a.oldest_due || today) > (b.oldest_due || today)
          ? 1
          : b.dues - a.dues || a.name.localeCompare(b.name),
    );
}

/** Rent collected (receipts for dues, not reversed) by month, from `from` to `to` (YYYY-MM). */
async function collectedByMonth(db, propertyId, from, to) {
  const { rows } = await db.query(
    `SELECT to_char(l.entry_date, 'YYYY-MM') AS month, coalesce(sum(-l.amount), 0)::bigint AS total
       FROM ledger l
      WHERE l.property_id = $1 AND l.bucket = 'dues' AND l.kind = 'payment' AND ${LIVE}
        AND l.entry_date BETWEEN $2::date AND ($3::date + interval '1 month' - interval '1 day')
      GROUP BY 1`,
    [propertyId, `${from}-01`, `${to}-01`],
  );
  return new Map(rows.map((r) => [r.month, Number(r.total)]));
}

/** Bills made (not cancelled) by month. */
async function billedByMonth(db, propertyId, from, to) {
  const { rows } = await db.query(
    `SELECT i.month, coalesce(sum(i.total), 0)::bigint AS total
       FROM invoices i JOIN ledger l ON l.invoice_id = i.id AND l.kind = 'invoice'
      WHERE i.property_id = $1 AND i.month BETWEEN $2 AND $3 AND ${LIVE}
      GROUP BY 1`,
    [propertyId, from, to],
  );
  return new Map(rows.map((r) => [r.month, Number(r.total)]));
}

const monthQuery = z.object({
  month: z.string().regex(MONTH, 'Choose a month').optional(),
});
const activityQuery = z.object({
  before: z
    .string()
    .regex(/^[1-9][0-9]{0,17}$/, 'Bad cursor')
    .optional(),
});

/**
 * One PG's Home summary. The All PGs dashboard adds these up, so its totals are always exactly
 * the sum of the PGs (brief B4.2).
 */
export async function pgOverview(pool, p, money, today = todayIndia()) {
  const ym = today.slice(0, 7);
  const [beds, dues, collected, billed, depositRows, coming, complaints, notice] = await inOrder([
    () => bedStatuses(pool, p.id, today),
    () => duesList(pool, p, today),
    () => collectedByMonth(pool, p.id, ym, ym),
    () => billedByMonth(pool, p.id, ym, ym),
    () =>
      pool.query(
        `SELECT coalesce(sum(amount), 0)::bigint AS held FROM ledger WHERE property_id = $1 AND bucket = 'deposit'`,
        [p.id],
      ),
    () =>
      pool.query(
        `SELECT t.id, t.name, t.move_in, t.expected_out, t.agreement_type, t.agreement_end, t.notice_date,
                ${BED_LABEL} AS bed_label
           FROM tenants t
          WHERE t.property_id = $1 AND t.status = 'active'
            AND (t.notice_date IS NOT NULL OR t.move_in > $2
                 OR (t.agreement_type = 'yearly' AND t.agreement_end <= $3::date))`,
        [p.id, today, addDays(today, 45)],
      ),
    () =>
      pool.query(
        `SELECT c.id, c.category, c.description, c.status, c.created_at, r.room_no
           FROM complaints c LEFT JOIN rooms r ON r.id = c.room_id
          WHERE c.property_id = $1 AND c.status <> 'resolved' ORDER BY c.created_at`,
        [p.id],
      ),
    () =>
      pool.query(
        `SELECT id, body, posted_at FROM board_notices WHERE property_id = $1 AND removed_at IS NULL
          ORDER BY posted_at DESC LIMIT 1`,
        [p.id],
      ),
  ]);
  const { rows: bedRows } = await pool.query(
    `SELECT count(*)::int AS n FROM beds b JOIN rooms r ON r.id = b.room_id
      WHERE b.property_id = $1 AND NOT b.archived AND NOT r.archived`,
    [p.id],
  );
  const st = [...beds.values()];
  const occupied = st.filter((b) => b.status === 'occupied' || b.status === 'notice').length;
  const booked = st.filter((b) => b.status === 'booked').length;
  const total = bedRows[0].n;
  const events = coming.rows
    .map((t) => {
      if (t.notice_date)
        return { id: t.id, name: t.name, bed_label: t.bed_label, kind: 'leaving', date: t.expected_out };
      if (t.move_in > today)
        return { id: t.id, name: t.name, bed_label: t.bed_label, kind: 'moving_in', date: t.move_in };
      return {
        id: t.id,
        name: t.name,
        bed_label: t.bed_label,
        kind: 'agreement_ends',
        date: t.agreement_end,
      };
    })
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return {
    today,
    month: ym,
    month_name: monthName(ym),
    beds: {
      total,
      occupied,
      booked,
      vacant: Math.max(total - occupied - booked, 0),
      on_notice: st.filter((b) => b.status === 'notice').length,
      pct: total ? Math.round((occupied / total) * 100) : 0,
    },
    money: money
      ? {
          collected: collected.get(ym) || 0,
          billed: billed.get(ym) || 0,
          outstanding: dues.reduce((s, t) => s + t.dues, 0),
          deposits_held: Number(depositRows.rows[0].held),
          overdue: dues.filter((t) => t.past_grace).length,
          with_dues: dues.length,
        }
      : null,
    top_dues: money
      ? dues
          .slice()
          .sort((a, b) => b.dues - a.dues)
          .slice(0, 6)
          .map(({ id, name, dues: d, bed_label, past_grace }) => ({
            id,
            name,
            dues: d,
            bed_label,
            past_grace,
          }))
      : [],
    coming_up: events.slice(0, 8),
    counts: {
      leaving: events.filter((e) => e.kind === 'leaving').length,
      moving_in: events.filter((e) => e.kind === 'moving_in').length,
      agreement_ends: events.filter((e) => e.kind === 'agreement_ends').length,
    },
    open_complaints: {
      count: complaints.rows.length,
      list: complaints.rows.slice(0, 6),
    },
    notice: notice.rows[0] || null,
  };
}

export function duesRoutes({ pool }) {
  const r = express.Router({ mergeParams: true });
  const pg = (db, req) => loadProperty(db, req.user, req.params.propertyId);

  // ── Dues & reminders ───────────────────────────────────────────────────
  r.get('/dues', requirePermission('dues.view'), async (req, res) => {
    const p = await pg(pool, req);
    const today = todayIndia();
    const list = await duesList(pool, p, today);
    const { rows: paperwork } = await pool.query(
      `SELECT t.id, t.name, t.move_in, t.kyc_status, t.police_status, t.agreement_type, t.agreement_signed,
              ${BED_LABEL} AS bed_label
         FROM tenants t
        WHERE t.property_id = $1 AND t.status = 'active'
          AND (t.kyc_status <> 'verified' OR t.police_status <> 'verified' OR NOT t.agreement_signed)
        ORDER BY t.move_in, lower(t.name)`,
      [p.id],
    );
    res.json({
      today,
      upi_id: p.upi_id,
      totals: {
        outstanding: list.reduce((s, t) => s + t.dues, 0),
        count: list.length,
        past_grace: list.filter((t) => t.past_grace).length,
      },
      tenants: list,
      paperwork,
    });
  });

  // ── Mark reminded ──────────────────────────────────────────────────────
  r.post('/tenants/:tenantId/reminded', requirePermission('dues.remind'), async (req, res) => {
    const out = await withTransaction(
      pool,
      async (c) => {
        const p = await pg(c, req);
        const id = parseId(req.params.tenantId, 'Tenant');
        const { rows } = await c.query('SELECT id, name FROM tenants WHERE id = $1 AND property_id = $2', [
          id,
          p.id,
        ]);
        if (!rows[0]) throw notFound('Tenant');
        await lockTenant(c, id);
        const { rows: recent } = await c.query(
          `SELECT sent_at, amount FROM reminders
            WHERE tenant_id = $1 AND sent_at > now() - make_interval(secs => $2) ORDER BY sent_at DESC LIMIT 1`,
          [id, REMIND_AGAIN_SECONDS],
        );
        if (recent[0]) return { sent_at: recent[0].sent_at, amount: Number(recent[0].amount), repeat: true };
        const { dues } = (await balances(c, [id])).get(id);
        if (dues <= 0) throw conflict(`${rows[0].name} has nothing to pay`);
        const { rows: saved } = await c.query(
          `INSERT INTO reminders (property_id, tenant_id, amount, sent_by) VALUES ($1, $2, $3, $4)
           RETURNING sent_at, amount`,
          [p.id, id, dues, req.user.id],
        );
        await audit(c, req, 'tenant.reminded', { propertyId: p.id, detail: { tenant_id: id, amount: dues } });
        return { sent_at: saved[0].sent_at, amount: Number(saved[0].amount), repeat: false };
      },
      { isolation: 'read committed' },
    );
    res.status(out.repeat ? 200 : 201).json(out);
  });

  // ── Home summary ───────────────────────────────────────────────────────
  r.get('/overview', requirePermission('property.view'), async (req, res) => {
    const p = await pg(pool, req);
    res.json(await pgOverview(pool, p, allowed(req, 'money.view')));
  });

  // ── Reports ────────────────────────────────────────────────────────────
  r.get('/reports', requirePermission('reports.view'), validate({ query: monthQuery }), async (req, res) => {
    const p = await pg(pool, req);
    const ym = req.valid.query.month || currentMonth();
    if (ym > addMonthsYm(currentMonth(), 1)) throw badRequest('Choose this month or an earlier one');
    const from = addMonthsYm(ym, -5);
    const start = `${ym}-01`;
    const [collected, billed, lines, lateFees, expenses, modes, rooms, beds, deposits] = await inOrder([
      () => collectedByMonth(pool, p.id, from, ym),
      () => billedByMonth(pool, p.id, from, ym),
      () =>
        pool.query(
          `SELECT il.kind, coalesce(sum(il.amount), 0)::bigint AS total
             FROM invoice_lines il JOIN invoices i ON i.id = il.invoice_id
             JOIN ledger l ON l.invoice_id = i.id AND l.kind = 'invoice'
            WHERE i.property_id = $1 AND i.month = $2 AND ${LIVE}
            GROUP BY il.kind`,
          [p.id, ym],
        ),
      () =>
        pool.query(
          `SELECT coalesce(sum(l.amount), 0)::bigint AS total FROM ledger l
            WHERE l.property_id = $1 AND l.kind IN ('latefee', 'charge') AND ${LIVE}
              AND l.entry_date >= $2::date AND l.entry_date < ($2::date + interval '1 month')`,
          [p.id, start],
        ),
      () =>
        pool.query(
          `SELECT category, coalesce(sum(amount), 0)::bigint AS total FROM expenses
            WHERE property_id = $1 AND voided_at IS NULL
              AND expense_date >= $2::date AND expense_date < ($2::date + interval '1 month')
            GROUP BY category ORDER BY 2 DESC`,
          [p.id, start],
        ),
      () =>
        pool.query(
          `SELECT l.mode, l.bucket, coalesce(sum(abs(l.amount)), 0)::bigint AS total FROM ledger l
            WHERE l.property_id = $1 AND l.receipt_no IS NOT NULL AND l.kind IN ('payment', 'depin') AND ${LIVE}
              AND l.entry_date >= $2::date AND l.entry_date < ($2::date + interval '1 month')
            GROUP BY l.mode, l.bucket`,
          [p.id, start],
        ),
      () =>
        pool.query(
          'SELECT id, ac, balcony, attached_bath FROM rooms WHERE property_id = $1 AND NOT archived',
          [p.id],
        ),
      () => pool.query('SELECT id, room_id FROM beds WHERE property_id = $1 AND NOT archived', [p.id]),
      () =>
        pool.query(
          `SELECT coalesce(sum(amount), 0)::bigint AS held,
                  coalesce(sum(amount) FILTER (WHERE kind = 'depin'), 0)::bigint AS received
             FROM ledger WHERE property_id = $1 AND bucket = 'deposit'`,
          [p.id],
        ),
    ]);
    const statuses = await bedStatuses(pool, p.id);
    const months = [];
    for (let i = 0; i < 6; i++) {
      const m = addMonthsYm(from, i);
      months.push({
        month: m,
        name: monthName(m),
        billed: billed.get(m) || 0,
        collected: collected.get(m) || 0,
      });
    }
    const KIND = {
      rent: 'Rent',
      food: 'Food',
      laundry: 'Laundry',
      parking: 'Parking',
      wifi: 'Wi-Fi',
      service: 'Other services',
      elec: 'Electricity',
      disc: 'Discounts',
      gst: 'GST',
    };
    const income = lines.rows
      .map((x) => ({ kind: x.kind, label: KIND[x.kind], amount: Number(x.total) }))
      .filter((x) => x.amount !== 0)
      .sort((a, b) => Object.keys(KIND).indexOf(a.kind) - Object.keys(KIND).indexOf(b.kind));
    const other = Number(lateFees.rows[0].total);
    if (other) income.push({ kind: 'other', label: 'Late fees and other charges', amount: other });
    const incomeTotal = income.reduce((s, x) => s + x.amount, 0);
    const spent = expenses.rows.map((x) => ({ category: x.category, amount: Number(x.total) }));
    const spentTotal = spent.reduce((s, x) => s + x.amount, 0);
    const byMode = Object.fromEntries(MODES.map((m) => [m, { rent: 0, deposit: 0 }]));
    for (const x of modes.rows)
      byMode[x.mode][x.bucket === 'deposit' ? 'deposit' : 'rent'] += Number(x.total);
    // Occupancy by room type, today.
    const types = new Map();
    for (const room of rooms.rows) {
      const rb = beds.rows.filter((b) => b.room_id === room.id);
      if (!rb.length) continue;
      const key = `${room.ac ? 'AC' : 'Non-AC'} · ${rb.length}-sharing${room.balcony ? ' · balcony' : ''}`;
      const t = types.get(key) || {
        type: key,
        sharing: rb.length,
        ac: room.ac,
        beds: 0,
        occupied: 0,
        booked: 0,
      };
      for (const b of rb) {
        t.beds++;
        const s = statuses.get(b.id)?.status;
        if (s === 'occupied' || s === 'notice') t.occupied++;
        else if (s === 'booked') t.booked++;
      }
      types.set(key, t);
    }
    const occupancy = [...types.values()]
      .map((t) => ({ ...t, vacant: t.beds - t.occupied - t.booked }))
      .sort((a, b) => Number(b.ac) - Number(a.ac) || a.sharing - b.sharing || a.type.localeCompare(b.type));
    const billedNow = billed.get(ym) || 0;
    const collectedNow = collected.get(ym) || 0;
    res.json({
      month: ym,
      month_name: monthName(ym),
      totals: {
        billed: billedNow,
        collected: collectedNow,
        expenses: spentTotal,
        net_cash: collectedNow - spentTotal,
        collection_rate: billedNow ? Math.round((collectedNow / billedNow) * 100) : null,
      },
      months,
      pnl: {
        income,
        income_total: incomeTotal,
        expenses: spent,
        expenses_total: spentTotal,
        profit: incomeTotal - spentTotal,
      },
      by_mode: byMode,
      occupancy,
      deposits: { held: Number(deposits.rows[0].held), received: Number(deposits.rows[0].received) },
    });
  });

  // ── Activity log ───────────────────────────────────────────────────────
  r.get(
    '/activity',
    requirePermission('activity.view'),
    validate({ query: activityQuery }),
    async (req, res) => {
      const p = await pg(pool, req);
      const before = req.valid.query.before || null;
      // The owner also sees account-wide entries (staff, sign-ins); a manager sees this PG's only.
      const { rows } = await pool.query(
        `SELECT a.id, a.action, a.detail, a.role, a.created_at, u.name AS user_name
         FROM audit_log a LEFT JOIN users u ON u.id = a.user_id
        WHERE a.account_id = $1
          AND (a.property_id = $2 OR ($3 AND a.property_id IS NULL))
          AND ($4::bigint IS NULL OR a.id < $4::bigint)
        ORDER BY a.id DESC
        LIMIT 101`,
        [req.user.accountId, p.id, req.user.isOwner, before],
      );
      const more = rows.length > 100;
      const list = rows.slice(0, 100).map((a) => ({
        id: String(a.id),
        action: a.action,
        at: a.created_at,
        who: a.user_name || 'Someone',
        role: a.role,
        detail: summarise(a.detail),
      }));
      res.json({ entries: list, next: more ? list.at(-1).id : null });
    },
  );

  return r;
}

/** Short, safe details for the activity log: names, numbers and amounts, never ids or secrets. */
const SAFE_KEYS = [
  'name',
  'room_no',
  'room_nos',
  'amount',
  'month',
  'reason',
  'category',
  'status',
  'mobile_last4',
  'count',
  'type',
  'receipt_no',
  'invoice_no',
  'move_out',
  'notice_date',
  'last_day',
  'label',
  'text',
];
export function summarise(detail) {
  if (!detail || typeof detail !== 'object') return {};
  const out = {};
  for (const k of SAFE_KEYS) {
    const v = detail[k];
    if (v === undefined || v === null) continue;
    if (typeof v === 'number' || typeof v === 'boolean') out[k] = v;
    else if (typeof v === 'string') out[k] = v.slice(0, 120);
    else if (Array.isArray(v)) out[k] = v.slice(0, 10).map(String).join(', ').slice(0, 120);
  }
  return out;
}
