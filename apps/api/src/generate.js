// Making a month's bills (rules 5, 6, 7, 8). planBills() works out every bill without saving
// anything (it is also the preview); issueBills() saves the plan. Both run inside one transaction
// that holds the PG's row lock, so two people pressing Generate together make one set of bills.
import {
  addMonthsYm,
  buildLines,
  daysIncl,
  describeMeter,
  dueDateFor,
  monthEnd,
  monthStart,
  overlapDays,
  periodFor,
  proRata,
  splitByDays,
} from './billing.js';
import { financialYear } from './ledger.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const monthName = (ym) => `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;

/** The calendar month whose electricity goes on month `ym`'s bills: the month before (meters are read at month end). */
export const electricityMonth = (ym) => addMonthsYm(ym, -1);

/**
 * Works out month `ym`'s bills for PG `p`. Returns { bills, skipped, missing, readings }:
 *  bills: [{ tenant, period, days, len, bill_date, due_date, bed_label, lines, total }]
 *  skipped: tenants already billed for this month; missing: meter rooms without a reading;
 *  readings: meter readings this run uses (to lock).
 */
export async function planBills(c, p, ym) {
  // One query at a time: they all run on the transaction's single connection.
  const { rows: tenants } = await c.query(
    "SELECT * FROM tenants WHERE property_id = $1 AND status <> 'cancelled' ORDER BY move_in, name, id",
    [p.id],
  );
  const { rows: done } = await c.query(
    'SELECT tenant_id FROM invoices WHERE property_id = $1 AND month = $2',
    [p.id, ym],
  );
  const { rows: rents } = await c.query(
    'SELECT tenant_id, from_month, rent FROM rent_history WHERE property_id = $1 ORDER BY from_month',
    [p.id],
  );
  const { rows: stays } = await c.query(
    `SELECT s.tenant_id, s.from_date, s.to_date, r.id AS room_id, r.room_no, r.elec_mode, r.elec_fixed_per_bed,
            r.room_no || '-' || b.bed_no AS bed_label
       FROM bed_stays s JOIN beds b ON b.id = s.bed_id JOIN rooms r ON r.id = b.room_id
      WHERE s.property_id = $1 AND NOT s.voided
      ORDER BY s.from_date`,
    [p.id],
  );
  const billed = new Set(done.map((d) => d.tenant_id));
  const staysOf = (id) => stays.filter((s) => s.tenant_id === id);
  // A stay ends when the bed changes or when the tenant leaves, whichever is first.
  const until = (s, t) => (t.move_out && (!s.to_date || t.move_out < s.to_date) ? t.move_out : s.to_date);

  const bills = [];
  let skipped = 0;
  for (const t of tenants) {
    const [ps, pe] = periodFor(p.billing_cycle, t.move_in, ym);
    const days = overlapDays(ps, pe, t.move_in, t.move_out);
    if (!days) continue;
    if (billed.has(t.id)) {
      skipped++;
      continue;
    }
    const len = daysIncl(ps, pe);
    const mine = rents.filter((r) => r.tenant_id === t.id);
    const rent = (mine.filter((r) => r.from_month <= ym).pop() || mine[0])?.rent ?? 0;
    const elec = [];
    const own = staysOf(t.id);
    for (const s of own) {
      if (s.elec_mode !== 'fixed' || !s.elec_fixed_per_bed) continue;
      const d = overlapDays(ps, pe, s.from_date, until(s, t));
      if (d)
        elec.push({
          label: `Electricity (fixed), room ${s.room_no}${d < len ? ` · ${d} of ${len} days` : ''}`,
          full: s.elec_fixed_per_bed,
          amount: proRata(s.elec_fixed_per_bed, d, len),
        });
    }
    const here = own.filter((s) => overlapDays(ps, pe, s.from_date, until(s, t)) > 0);
    const bill_date = t.move_in > ps ? t.move_in : ps;
    bills.push({
      tenant: t,
      period: [ps, pe],
      days,
      len,
      bill_date,
      due_date: dueDateFor(p.billing_cycle, p.due_day, ym, ps, t.move_in),
      bed_label: (here[here.length - 1] || own[own.length - 1])?.bed_label ?? null,
      rent,
      elec,
    });
  }

  // Meter rooms: last month's units × rate, shared by bed-days among everyone billed now.
  const missing = [];
  const readings = [];
  const em = electricityMonth(ym);
  if (em >= p.first_bill_month && bills.length) {
    const { rows: meters } = await c.query(
      'SELECT * FROM meter_readings WHERE property_id = $1 AND month = $2 FOR UPDATE',
      [p.id, em],
    );
    const inRun = new Map(bills.map((b) => [b.tenant.id, b]));
    const rooms = new Map();
    for (const s of stays) {
      if (s.elec_mode !== 'meter' || !inRun.has(s.tenant_id)) continue;
      const t = inRun.get(s.tenant_id).tenant;
      const d = overlapDays(monthStart(em), monthEnd(em), s.from_date, until(s, t));
      if (!d) continue;
      const room = rooms.get(s.room_id) || { room_no: s.room_no, people: new Map() };
      room.people.set(t.id, (room.people.get(t.id) || 0) + d);
      rooms.set(s.room_id, room);
    }
    for (const [roomId, room] of [...rooms].sort((a, b) => a[1].room_no.localeCompare(b[1].room_no))) {
      const reading = meters.find((m) => m.room_id === roomId);
      if (!reading) {
        missing.push(room.room_no);
        continue;
      }
      if (reading.billed) continue; // already on earlier bills
      const units = reading.closing - reading.opening;
      const cost = units * p.unit_rate;
      const people = [...room.people].map(([id, days]) => ({
        id,
        days,
        order: tenants.findIndex((t) => t.id === id),
      }));
      const total = people.reduce((s, x) => s + x.days, 0);
      const shares = splitByDays(cost, people);
      for (const x of people)
        if (shares.get(x.id))
          inRun.get(x.id).elec.push({
            label: describeMeter(room.room_no, units, p.unit_rate, x.days, total),
            amount: shares.get(x.id),
          });
      readings.push({ id: reading.id, room_no: room.room_no, units, cost });
    }
  }

  for (const b of bills) {
    const t = b.tenant;
    Object.assign(
      b,
      buildLines({
        rent: b.rent,
        food: t.food_charge,
        laundry: t.laundry_charge,
        parking: t.parking_charge,
        discount: t.monthly_discount,
        days: b.days,
        len: b.len,
        elec: b.elec,
        gstPct: p.gst_pct,
      }),
    );
  }
  return { bills, skipped, missing, readings, electricity_month: em };
}

/** Saves the planned bills, their ledger rows, and locks the meter readings used. */
export async function issueBills(c, user, p, ym, plan) {
  const saved = [];
  for (const b of plan.bills) {
    const fy = financialYear(b.period[0]);
    const { rows: n } = await c.query(
      `INSERT INTO invoice_counters (property_id, fy, last_no) VALUES ($1, $2, 1)
       ON CONFLICT (property_id, fy) DO UPDATE SET last_no = invoice_counters.last_no + 1 RETURNING last_no`,
      [p.id, fy],
    );
    const no = `${p.receipt_code}/INV/${fy}/${String(n[0].last_no).padStart(4, '0')}`;
    const { rows } = await c.query(
      `INSERT INTO invoices (account_id, property_id, tenant_id, invoice_no, month, period_start, period_end,
                             bill_date, due_date, days, period_days, bed_label, total, gst_pct, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) RETURNING *`,
      [
        p.account_id,
        p.id,
        b.tenant.id,
        no,
        ym,
        b.period[0],
        b.period[1],
        b.bill_date,
        b.due_date,
        b.days,
        b.len,
        b.bed_label,
        b.total,
        p.gst_pct,
        user.id,
      ],
    );
    const inv = rows[0];
    for (const [i, l] of b.lines.entries())
      await c.query(
        `INSERT INTO invoice_lines (invoice_id, sort, kind, label, full_month_amount, amount)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [inv.id, i + 1, l.kind, l.label, l.full_month_amount, l.amount],
      );
    if (b.total > 0)
      await c.query(
        `INSERT INTO ledger (account_id, property_id, tenant_id, group_id, bucket, kind, amount, entry_date,
                             note, invoice_id, created_by)
         VALUES ($1, $2, $3, gen_random_uuid(), 'dues', 'invoice', $4, $5, $6, $7, $8)`,
        [p.account_id, p.id, b.tenant.id, b.total, b.bill_date, `${monthName(ym)} bill`, inv.id, user.id],
      );
    saved.push(inv);
  }
  for (const r of plan.readings)
    await c.query('UPDATE meter_readings SET billed = true, unit_rate = $2 WHERE id = $1', [
      r.id,
      p.unit_rate,
    ]);
  return saved;
}
