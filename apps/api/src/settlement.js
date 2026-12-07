// Move-out settlement (brief §5 rule 13). workOut() does all the sums without saving anything — it is
// also the live preview — and save() writes them in the caller's transaction. undo() puts everything
// back with reversal entries (nothing is deleted).
import {
  addMonthsYm,
  meterParts,
  monthEnd,
  monthStart,
  meterShares,
  noticeServed,
  overlapDays,
  shortenedTotal,
  shortNoticeCharge,
} from './billing.js';
import { addMonths, monthOf } from './dates.js';
import { loadStays, monthName, planBills, settledMeter } from './generate.js';
import { addEntries, balanceOf } from './ledger.js';
import { unpricedMessage } from './services.js';
import { AppError } from './http/errors.js';

const rs = (p) => `₹${(p / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
export const MAX_UNITS = 100_000;

/** When the lock-in ends: lock-in months from the agreement start (or move-in). null = no lock-in. */
export const lockInUntil = (t) =>
  t.lock_in_months > 0 ? addMonths(t.agreement_start || t.move_in, t.lock_in_months) : null;

/** The rent in force in month ym. */
async function rentIn(c, tenantId, ym) {
  const { rows } = await c.query(
    'SELECT from_month, rent FROM rent_history WHERE tenant_id = $1 ORDER BY from_month',
    [tenantId],
  );
  return (rows.filter((r) => r.from_month <= ym).pop() || rows[0])?.rent ?? 0;
}

/** Notice served and the short-notice charge, for a move-out date (also shown when notice is given). */
export async function noticeFigures(c, t, moveOut) {
  const { served, short } = noticeServed(t.notice_date, moveOut, t.notice_days);
  const rent = await rentIn(c, t.id, monthOf(moveOut));
  const until = lockInUntil(t);
  return {
    notice_date: t.notice_date,
    notice_days: t.notice_days,
    served,
    short,
    rent,
    charge: shortNoticeCharge(rent, short),
    lock_in_until: until,
    lock_in_broken: Boolean(until && moveOut < until),
  };
}

/**
 * Works out a settlement. input: { move_out, waive_short_notice, waive_reason, meter: [{ room_id,
 * opening, reading }], charges: [{ label, amount }] }. Returns every figure, the meter readings it still
 * needs (`needs`), what blocks it (`blocking`), and what to save (`_rows`).
 */
export async function workOut(c, p, t, input) {
  const D = input.move_out;
  const items = [];
  const blocking = [];

  // 1. Bills that run past the move-out date: the unused days come back as a credit.
  const { rows: bills } = await c.query(
    `SELECT i.* FROM invoices i
      WHERE i.tenant_id = $1 AND i.period_end >= $2
        AND NOT EXISTS (SELECT 1 FROM ledger l JOIN ledger r ON r.reverses_id = l.id
                         WHERE l.invoice_id = i.id AND l.kind = 'invoice')
      ORDER BY i.month`,
    [t.id, D],
  );
  for (const inv of bills) {
    const { rows: lines } = await c.query(
      'SELECT kind, label, full_month_amount, amount FROM invoice_lines WHERE invoice_id = $1 ORDER BY sort',
      [inv.id],
    );
    const newDays = overlapDays(inv.period_start, inv.period_end, t.move_in, D);
    const credit = inv.total - shortenedTotal(lines, { newDays, len: inv.period_days, gstPct: inv.gst_pct });
    if (credit > 0)
      items.push({
        kind: 'credit',
        label: `Unused days of the ${monthName(inv.month)} bill ${inv.invoice_no}: stayed ${newDays} of ${inv.period_days} days`,
        amount: -credit,
        invoice_id: inv.id,
      });
  }

  // 2. Days not billed yet (rent, food, laundry, parking, fixed electricity, discount, GST).
  const start = [p.first_bill_month, monthOf(t.move_in)].sort()[1];
  for (let ym = start, n = 0; ym <= monthOf(D) && n < 60; ym = addMonthsYm(ym, 1), n++) {
    const plan = await planBills(c, p, ym, { only: t.id, moveOut: D, meter: false });
    if (plan.unpriced.length)
      throw new AppError(409, 'RATE_NOT_SET', unpricedMessage(plan.unpriced), { services: plan.unpriced });
    const b = plan.bills[0];
    if (b && b.total)
      items.push({
        kind: 'charge',
        label: `${monthName(ym)}, not billed yet: ${b.days} of ${b.len} days`,
        amount: b.total,
        lines: b.lines.map((l) => ({ label: l.label, amount: l.amount })),
      });
  }

  // 3. Electricity of meter rooms not billed yet: shared by days stayed, up to the move-out date.
  const meterRows = [];
  const needs = [];
  const ctx = await loadStays(c, p, { tenantId: t.id, moveOut: D });
  const me = ctx.byId.get(t.id)?.t || { ...t, move_out: D };
  const mine = ctx.stays.filter((s) => s.tenant_id === t.id && s.elec_mode === 'meter');
  const roomMonths = new Map();
  for (const s of mine) {
    const to = ctx.until(s, me);
    for (
      let ym = [p.first_bill_month, monthOf(s.from_date)].sort()[1], n = 0;
      ym <= monthOf(D) && n < 60;
      ym = addMonthsYm(ym, 1), n++
    ) {
      if (overlapDays(monthStart(ym), monthEnd(ym), s.from_date, to) > 0)
        roomMonths.set(`${s.room_id}|${ym}`, { room_id: s.room_id, room_no: s.room_no, month: ym });
    }
  }
  const given = new Map((input.meter || []).map((m) => [m.room_id, m]));
  for (const rm of [...roomMonths.values()].sort((a, b) =>
    (a.month + a.room_no).localeCompare(b.month + b.room_no),
  )) {
    const { rows: rd } = await c.query(
      'SELECT * FROM meter_readings WHERE room_id = $1 AND month = $2 FOR UPDATE',
      [rm.room_id, rm.month],
    );
    const reading = rd[0];
    if (reading?.billed) continue; // already on bills
    const done = (await settledMeter(c, p.id, rm.month)).get(rm.room_id) || {
      cuts: [],
      paid: 0,
      opening: null,
    };
    const people = ctx.roomPeople(rm.room_id, rm.month);
    let parts;
    let row;
    if (reading) {
      parts = meterParts(rm.month, reading.opening, reading.closing, done.cuts);
      row = { room_id: rm.room_id, month: rm.month, cut_date: null, opening: null, reading: null };
    } else if (rm.month === monthOf(D)) {
      const later = done.cuts.find((x) => x.cut_date > D);
      if (later) {
        blocking.push(
          `Room ${rm.room_no} already has a move-out reading on ${later.cut_date}, after this move-out date. Choose that date or later, or add the electricity as a charge.`,
        );
        continue;
      }
      const sameDay = done.cuts.find((x) => x.cut_date === D);
      let opening = done.opening;
      if (opening === null) {
        const { rows: prev } = await c.query(
          'SELECT closing FROM meter_readings WHERE room_id = $1 AND month = $2',
          [rm.room_id, addMonthsYm(rm.month, -1)],
        );
        opening = prev[0]?.closing ?? null;
      }
      const g = given.get(rm.room_id);
      const openingKnown = opening !== null;
      if (!openingKnown && Number.isInteger(g?.opening)) opening = g.opening;
      const last = done.cuts.length ? done.cuts[done.cuts.length - 1].reading : opening;
      const need = {
        room_id: rm.room_id,
        room_no: rm.room_no,
        month: rm.month,
        opening,
        opening_known: openingKnown,
        min: last,
        reading: sameDay ? sameDay.reading : Number.isInteger(g?.reading) ? g.reading : null,
        fixed: Boolean(sameDay),
      };
      needs.push(need);
      if (opening === null || need.reading === null) continue;
      if (need.reading < last || need.reading - last > MAX_UNITS) {
        blocking.push(
          need.reading < last
            ? `Room ${rm.room_no}: the reading can’t be less than ${last}`
            : `Room ${rm.room_no}: more than 1,00,000 units — check the reading`,
        );
        continue;
      }
      const cuts = sameDay ? done.cuts : [...done.cuts, { cut_date: D, reading: need.reading }];
      parts = meterParts(rm.month, opening, null, cuts);
      row = { room_id: rm.room_id, month: rm.month, cut_date: D, opening, reading: need.reading };
    } else {
      blocking.push(
        `Enter the ${monthName(rm.month)} meter reading for room ${rm.room_no} first (Monthly billing page).`,
      );
      continue;
    }
    const shares = meterShares(parts, p.unit_rate, people);
    const share = shares.get(t.id) || { amount: 0, days: 0 };
    const units = parts.reduce((x, y) => x + y.units, 0);
    const bedDays = [...shares.values()].reduce((x, y) => x + y.days, 0);
    meterRows.push({ ...row, amount: share.amount });
    if (share.amount)
      items.push({
        kind: 'electricity',
        label: `Electricity, room ${rm.room_no}, ${row.cut_date ? `up to ${Number(D.slice(8, 10))} ` : ''}${monthName(rm.month)}: ${units} units × ${rs(p.unit_rate)}, ${share.days} of ${bedDays} bed-days`,
        amount: share.amount,
      });
  }

  // 4. Short notice (waivable, with a reason) and the lock-in warning (rule 14).
  const notice = await noticeFigures(c, t, D);
  if (notice.charge > 0)
    items.push({
      kind: 'short_notice',
      label: `Short notice: ${notice.short} of ${notice.notice_days} days × ${rs(notice.rent)} ÷ 30${input.waive_short_notice ? ' — waived' : ''}`,
      amount: input.waive_short_notice ? 0 : notice.charge,
      ...(input.waive_short_notice ? { waived: notice.charge, reason: input.waive_reason || '' } : {}),
    });

  // 5. Damages and other charges, each with a note.
  for (const x of input.charges || []) items.push({ kind: 'damage', label: x.label, amount: x.amount });

  // 6. The deposit pays the final dues first; what's left, and any advance, goes back.
  const bal = await balanceOf(c, t.id);
  const total = items.reduce((s, x) => s + x.amount, 0);
  const finalDues = bal.dues + total;
  const held = Math.max(bal.deposit, 0);
  const adjusted = Math.min(Math.max(finalDues, 0), held);
  return {
    move_out: D,
    notice,
    items,
    needs,
    blocking,
    balance_before: bal.dues,
    final_dues: finalDues,
    deposit_held: held,
    adjusted,
    refund_deposit: held - adjusted,
    refund_advance: Math.max(-finalDues, 0),
    refund: held - adjusted + Math.max(-finalDues, 0),
    still_owed: Math.max(finalDues, 0) - adjusted,
    _meter: meterRows,
  };
}

/** Saves a worked-out settlement: ledger entries, the bed freed, the tenant moved out. Returns its id. */
export async function save(c, user, p, t, w, { refund_mode, refund_reference, checklist, today }) {
  const entries = [];
  const note = (s) => s.slice(0, 300);
  for (const x of w.items)
    if (x.amount)
      entries.push({
        bucket: 'dues',
        kind: x.amount > 0 ? 'charge' : 'credit',
        amount: x.amount,
        entry_date: today,
        note: note(`Move-out: ${x.label}`),
      });
  if (w.adjusted) {
    const n = 'Move-out: deposit used against dues';
    entries.push({ bucket: 'deposit', kind: 'depadj', amount: -w.adjusted, entry_date: today, note: n });
    entries.push({ bucket: 'dues', kind: 'depadj', amount: -w.adjusted, entry_date: today, note: n });
  }
  const how = { mode: refund_mode, reference: refund_reference || null };
  if (w.refund_deposit)
    entries.push({
      bucket: 'deposit',
      kind: 'deprefund',
      amount: -w.refund_deposit,
      entry_date: today,
      note: 'Move-out: deposit refunded',
      ...how,
    });
  if (w.refund_advance)
    entries.push({
      bucket: 'dues',
      kind: 'refund',
      amount: w.refund_advance,
      entry_date: today,
      note: 'Move-out: advance refunded',
      ...how,
    });
  const saved = entries.length ? await addEntries(c, user, p, t.id, entries) : [];

  // Free the bed: the stay ends on the move-out date; a stay starting that day or later is voided.
  const { rows: open } = await c.query(
    `SELECT id, from_date, to_date FROM bed_stays
      WHERE tenant_id = $1 AND NOT voided AND (to_date IS NULL OR to_date > $2)`,
    [t.id, w.move_out],
  );
  const stays = [];
  for (const s of open) {
    stays.push({ id: s.id, to_date: s.to_date, voided: false });
    if (s.from_date >= w.move_out) await c.query('UPDATE bed_stays SET voided = true WHERE id = $1', [s.id]);
    else await c.query('UPDATE bed_stays SET to_date = $2 WHERE id = $1', [s.id, w.move_out]);
  }
  await c.query(
    `UPDATE tenants SET status = 'left', move_out = $2, version = version + 1, updated_at = now() WHERE id = $1`,
    [t.id, w.move_out],
  );
  const { rows } = await c.query(
    `INSERT INTO settlements (account_id, property_id, tenant_id, move_out, notice_date, items, balance_before,
                              final_dues, deposit_held, adjusted, refund_deposit, refund_advance, still_owed,
                              refund_mode, refund_reference, checklist, stays, group_id, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19) RETURNING id`,
    [
      p.account_id,
      p.id,
      t.id,
      w.move_out,
      t.notice_date,
      JSON.stringify(w.items),
      w.balance_before,
      w.final_dues,
      w.deposit_held,
      w.adjusted,
      w.refund_deposit,
      w.refund_advance,
      w.still_owed,
      w.refund ? refund_mode : null,
      w.refund ? refund_reference || null : null,
      JSON.stringify(checklist),
      JSON.stringify(stays),
      saved[0]?.group_id ?? null,
      user.id,
    ],
  );
  for (const m of w._meter)
    await c.query(
      `INSERT INTO settlement_meter (settlement_id, property_id, room_id, tenant_id, month, cut_date, opening, reading, amount)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [rows[0].id, p.id, m.room_id, t.id, m.month, m.cut_date, m.opening, m.reading, m.amount],
    );
  return rows[0].id;
}

/**
 * Undoes a settlement: its entries reversed, the bed and the tenant put back. Refused when a meter
 * reading it used has been billed since (those bills counted on it).
 */
export async function undo(c, user, p, st, reason, today) {
  const { rows: billed } = await c.query(
    `SELECT r.room_no, sm.month FROM settlement_meter sm
       JOIN meter_readings mr ON mr.room_id = sm.room_id AND mr.month = sm.month AND mr.billed
       JOIN rooms r ON r.id = sm.room_id
      WHERE sm.settlement_id = $1 LIMIT 1`,
    [st.id],
  );
  if (billed[0])
    return {
      refused: `Room ${billed[0].room_no}’s ${monthName(billed[0].month)} electricity has been billed since, counting on this settlement. Correct it with a charge or credit instead.`,
    };
  if (st.group_id) {
    const { rows } = await c.query(
      `SELECT l.* FROM ledger l WHERE l.group_id = $1 AND l.kind <> 'reversal'
          AND NOT EXISTS (SELECT 1 FROM ledger r WHERE r.reverses_id = l.id) ORDER BY l.seq`,
      [st.group_id],
    );
    if (rows.length)
      await addEntries(
        c,
        user,
        p,
        st.tenant_id,
        rows.map((g) => ({
          bucket: g.bucket,
          kind: 'reversal',
          amount: -g.amount,
          entry_date: today,
          note: `Settlement undone: ${reason}`.slice(0, 300),
          reverses_id: g.id,
        })),
      );
  }
  for (const s of st.stays)
    await c.query('UPDATE bed_stays SET to_date = $2, voided = $3 WHERE id = $1', [
      s.id,
      s.to_date,
      s.voided,
    ]);
  await c.query(
    `UPDATE tenants SET status = 'active', move_out = NULL, version = version + 1, updated_at = now() WHERE id = $1`,
    [st.tenant_id],
  );
  await c.query('UPDATE settlements SET undone_at = now(), undone_by = $2, undo_reason = $3 WHERE id = $1', [
    st.id,
    user.id,
    reason,
  ]);
  return { refused: null };
}
