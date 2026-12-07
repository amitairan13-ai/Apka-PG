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
  meterParts,
  meterShares,
} from './billing.js';
import { financialYear } from './ledger.js';
import { fixedElectricity, loadExceptions, loadServices, serviceLines } from './services.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const monthName = (ym) => `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;

/** The calendar month whose electricity goes on month `ym`'s bills: the month before (meters are read at month end). */
export const electricityMonth = (ym) => addMonthsYm(ym, -1);

/** Tenant ids with a settlement in force (moved out and settled: no more bills, meter shares paid). */
export async function settledIds(c, propertyId) {
  const { rows } = await c.query(
    'SELECT tenant_id FROM settlements WHERE property_id = $1 AND undone_at IS NULL',
    [propertyId],
  );
  return new Set(rows.map((r) => r.tenant_id));
}

/** Everything about a PG's tenants and beds that bills need. moveOut overrides one tenant's leaving day. */
export async function loadStays(c, p, { tenantId, moveOut } = {}) {
  // One query at a time: they all run on the transaction's single connection.
  const { rows: tenants } = await c.query(
    "SELECT * FROM tenants WHERE property_id = $1 AND status <> 'cancelled' ORDER BY move_in, name, id",
    [p.id],
  );
  if (tenantId) for (const t of tenants) if (t.id === tenantId) t.move_out = moveOut;
  const { rows: stays } = await c.query(
    `SELECT s.tenant_id, s.from_date, s.to_date, r.id AS room_id, r.room_no, r.elec_mode, r.elec_fixed_per_bed,
            r.room_no || '-' || b.bed_no AS bed_label
       FROM bed_stays s JOIN beds b ON b.id = s.bed_id JOIN rooms r ON r.id = b.room_id
      WHERE s.property_id = $1 AND NOT s.voided
      ORDER BY s.from_date`,
    [p.id],
  );
  const byId = new Map(tenants.map((t, i) => [t.id, { t, order: i }]));
  // A stay ends when the bed changes or when the tenant leaves, whichever is first.
  const until = (s, t) => (t.move_out && (!s.to_date || t.move_out < s.to_date) ? t.move_out : s.to_date);
  /** Who slept in meter room `roomId` during month `em`: [{ id, order, stays: [{ from, to }] }]. */
  const roomPeople = (roomId, em) => {
    const people = new Map();
    for (const s of stays) {
      if (s.room_id !== roomId || !byId.has(s.tenant_id)) continue;
      const { t, order } = byId.get(s.tenant_id);
      const to = until(s, t);
      if (!overlapDays(monthStart(em), monthEnd(em), s.from_date, to)) continue;
      const x = people.get(t.id) || { id: t.id, order, stays: [] };
      x.stays.push({ from: s.from_date, to });
      people.set(t.id, x);
    }
    return [...people.values()];
  };
  return { tenants, stays, byId, until, roomPeople };
}

/** Move-out readings and settled meter shares of a month: Map roomId → { cuts, paid }. */
export async function settledMeter(c, propertyId, em) {
  const { rows } = await c.query(
    `SELECT sm.* FROM settlement_meter sm JOIN settlements st ON st.id = sm.settlement_id
      WHERE st.undone_at IS NULL AND sm.property_id = $1 AND sm.month = $2
      ORDER BY sm.cut_date NULLS LAST`,
    [propertyId, em],
  );
  const out = new Map();
  for (const r of rows) {
    const x = out.get(r.room_id) || { cuts: [], paid: 0, opening: null };
    if (r.cut_date) {
      x.cuts.push({ cut_date: r.cut_date, reading: r.reading });
      x.opening = r.opening;
    }
    x.paid += Number(r.amount);
    out.set(r.room_id, x);
  }
  return out;
}

/**
 * Works out month `ym`'s bills for PG `p`. Returns { bills, skipped, missing, readings, unpriced }:
 *  skipped: tenants already billed for this month; missing: meter rooms without a reading;
 *  readings: meter readings this run uses (to lock); unpriced: names of services charged without a
 *  rate that someone in this run takes (bills must wait: never a ₹0 charge by mistake).
 * opts.only + opts.moveOut: just that tenant, as if leaving that day (move-out settlement), and
 * opts.meter = false leaves out meter electricity (the settlement works that out itself).
 */
export async function planBills(c, p, ym, { only, moveOut, meter = true } = {}) {
  const ctx = await loadStays(c, p, only ? { tenantId: only, moveOut } : {});
  const { tenants, stays, until } = ctx;
  const { rows: done } = await c.query(
    'SELECT tenant_id FROM invoices WHERE property_id = $1 AND month = $2',
    [p.id, ym],
  );
  const { rows: rents } = await c.query(
    'SELECT tenant_id, from_month, rent FROM rent_history WHERE property_id = $1 ORDER BY from_month',
    [p.id],
  );
  const settled = await settledIds(c, p.id);
  // Services: the PG's, with each tenant's exceptions (worked out now, for this bill).
  // As they are in this month: a change from a later month doesn't touch it (5.2a).
  const services = await loadServices(c, p.id, { month: ym });
  const elecService = services.find((s) => s.key === 'electricity');
  const exceptions = await loadExceptions(c, p.id, { month: ym });
  const unpriced = new Set(); // services charged without a rate yet, someone here takes them
  const billed = new Set(done.map((d) => d.tenant_id));
  const staysOf = (id) => stays.filter((s) => s.tenant_id === id);

  const bills = [];
  let skipped = 0;
  for (const t of tenants) {
    if (only ? t.id !== only : settled.has(t.id)) continue;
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
    const mine_ = exceptions.get(t.id) || new Map();
    const elecException = elecService && mine_.get(elecService.id);
    for (const s of own) {
      if (s.elec_mode !== 'fixed') continue;
      const fixed = fixedElectricity(s.elec_fixed_per_bed, elecException);
      if (!fixed) continue;
      const d = overlapDays(ps, pe, s.from_date, until(s, t));
      if (d)
        elec.push({
          label: `Electricity (fixed), room ${s.room_no}${d < len ? ` · ${d} of ${len} days` : ''}`,
          full: fixed,
          amount: proRata(fixed, d, len),
        });
    }
    const svc = serviceLines(services, mine_);
    for (const name of svc.unpriced) unpriced.add(name);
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
      charges: svc.lines,
    });
  }

  // Meter rooms: last month's units × rate, shared by bed-days among everyone who stayed (rule 7).
  // A month cut by a move-out reading is shared part by part. People already settled paid their
  // share then; what is left is shared out here, so the room's bill is paid exactly once.
  const missing = [];
  const readings = [];
  const em = electricityMonth(ym);
  if (meter && em >= p.first_bill_month && bills.length) {
    const { rows: meters } = await c.query(
      'SELECT * FROM meter_readings WHERE property_id = $1 AND month = $2 FOR UPDATE',
      [p.id, em],
    );
    const settledM = await settledMeter(c, p.id, em);
    const inRun = new Map(bills.map((b) => [b.tenant.id, b]));
    const rooms = new Map();
    for (const s of stays) {
      if (s.elec_mode !== 'meter' || !inRun.has(s.tenant_id)) continue;
      const t = inRun.get(s.tenant_id).tenant;
      if (!overlapDays(monthStart(em), monthEnd(em), s.from_date, until(s, t))) continue;
      rooms.set(s.room_id, s.room_no);
    }
    for (const [roomId, roomNo] of [...rooms].sort((a, b) => a[1].localeCompare(b[1]))) {
      const reading = meters.find((m) => m.room_id === roomId);
      if (!reading) {
        missing.push(roomNo);
        continue;
      }
      if (reading.billed) continue; // already on earlier bills
      const units = reading.closing - reading.opening;
      const cost = units * p.unit_rate;
      const done_ = settledM.get(roomId) || { cuts: [], paid: 0 };
      const people = ctx.roomPeople(roomId, em);
      const shares = meterShares(
        meterParts(em, reading.opening, reading.closing, done_.cuts),
        p.unit_rate,
        people,
      );
      const totalDays = [...shares.values()].reduce((x, v) => x + v.days, 0);
      const mine = people
        .filter((x) => inRun.has(x.id) && !settled.has(x.id))
        .map((x) => ({ id: x.id, order: x.order, ...shares.get(x.id) }));
      // Whatever isn't covered (shares settled at move-out worked out with what was known then,
      // a rate changed meanwhile) goes to the longest stay among those billed now: exact to the paisa.
      const unsettled = people
        .filter((x) => !settled.has(x.id))
        .reduce((x, y) => x + shares.get(y.id).amount, 0);
      const rest = cost - done_.paid - unsettled;
      if (rest && mine.length) {
        const top = mine.reduce((a, b) =>
          b.days > a.days || (b.days === a.days && b.order < a.order) ? b : a,
        );
        top.amount = Math.max(0, top.amount + rest);
      }
      for (const x of mine)
        if (x.amount)
          inRun.get(x.id).elec.push({
            label: describeMeter(roomNo, units, p.unit_rate, x.days, totalDays),
            amount: x.amount,
          });
      readings.push({ id: reading.id, room_no: roomNo, units, cost });
    }
  }

  for (const b of bills) {
    const t = b.tenant;
    Object.assign(
      b,
      buildLines({
        rent: b.rent,
        charges: b.charges,
        discount: t.monthly_discount,
        days: b.days,
        len: b.len,
        elec: b.elec,
        gstPct: p.gst_pct,
      }),
    );
  }
  return { bills, skipped, missing, readings, electricity_month: em, unpriced: [...unpriced] };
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
