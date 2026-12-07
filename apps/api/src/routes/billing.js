// Monthly billing for one PG: meter readings, preview and generate bills, late fees, the bill page
// (with a private WhatsApp link) and rent revisions.
import { randomBytes } from 'node:crypto';
import express from 'express';
import { z } from 'zod';
import { audit } from '../audit.js';
import { addMonthsYm } from '../billing.js';
import { todayIndia } from '../dates.js';
import { inOrder, withTransaction } from '../db/tx.js';
import { issueBills, monthName, planBills, electricityMonth } from '../generate.js';
import { AppError, badRequest, conflict, notFound } from '../http/errors.js';
import { validate } from '../http/validate.js';
import { duesStates, amountInWords } from '../ledger.js';
import { loadProperty, parseId, requirePermission } from '../auth/middleware.js';
import { paise } from '../schemas.js';
import { MAX_RENT } from '../tenantRules.js';
import { unpricedMessage } from '../services.js';

const MONTH = /^[0-9]{4}-(0[1-9]|1[0-2])$/;
const month = (label = 'Month') =>
  z.string({ error: `${label} is required` }).regex(MONTH, `${label}: choose a month`);
const readingBody = z.object({
  opening: z.number({ error: 'Enter the opening reading' }).int('Whole units only').min(0).max(99_999_999),
  closing: z.number({ error: 'Enter the closing reading' }).int('Whole units only').min(0).max(99_999_999),
});
const runBody = z.object({ dry_run: z.boolean().optional() });
const rentBody = z.object({ from_month: month('From month'), rent: paise('Rent', MAX_RENT) });

const fieldError = (status, field, message) =>
  new AppError(status, status === 409 ? 'CONFLICT' : 'VALIDATION', message, {
    fields: [{ field: `body.${field}`, message }],
  });
const currentMonth = () => todayIndia().slice(0, 7);

function checkMonth(p, ym) {
  if (!MONTH.test(ym)) throw notFound('Month');
  if (ym < p.first_bill_month)
    throw badRequest(
      `Billing starts from ${monthName(p.first_bill_month)} (PG settings). Earlier months are not billed here.`,
    );
  if (ym > addMonthsYm(currentMonth(), 1)) throw badRequest('Bills can be made up to next month');
}

/** Bills (with status) of a set of tenants. */
async function withStatus(db, p, invoices) {
  const ids = [...new Set(invoices.map((i) => i.tenant_id))];
  const st = await duesStates(db, ids, { today: todayIndia(), graceDays: p.grace_days });
  return invoices.map((i) => {
    const s = st.get(i.tenant_id).map.get(i.id) || { status: 'paid', paid: 0, due: 0 };
    return { ...i, status: s.status, paid: s.paid ?? 0, due: s.due ?? 0 };
  });
}

/** What a bill shows. `full` adds what only signed-in staff see. */
export async function invoiceOf(db, inv, { full = false } = {}) {
  const [{ rows: lines }, { rows: pr }, { rows: tr }, { rows: links }] = await inOrder([
    () =>
      db.query(
        'SELECT kind, label, full_month_amount, amount FROM invoice_lines WHERE invoice_id = $1 ORDER BY sort',
        [inv.id],
      ),
    () => db.query('SELECT * FROM properties WHERE id = $1', [inv.property_id]),
    () => db.query('SELECT id, name, mobile FROM tenants WHERE id = $1', [inv.tenant_id]),
    () => db.query('SELECT token, disabled_at FROM receipt_links WHERE invoice_id = $1', [inv.id]),
  ]);
  const p = pr[0];
  const [withS] = await withStatus(db, p, [inv]);
  const t = tr[0];
  return {
    type: 'invoice',
    id: inv.id,
    invoice_no: inv.invoice_no,
    month: inv.month,
    month_name: monthName(inv.month),
    period_start: inv.period_start,
    period_end: inv.period_end,
    bill_date: inv.bill_date,
    due_date: inv.due_date,
    days: inv.days,
    period_days: inv.period_days,
    bed: inv.bed_label,
    total: inv.total,
    total_words: amountInWords(inv.total),
    lines,
    status: withS.status,
    paid: withS.paid,
    due: withS.due,
    pg: { name: p.name, address: p.address, city: p.city, phone: p.phone, gstin: p.gstin, upi_id: p.upi_id },
    tenant: full ? { id: t.id, name: t.name, mobile: t.mobile } : { name: t.name },
    ...(full ? { link: links[0] ? { token: links[0].token, active: !links[0].disabled_at } : null } : {}),
  };
}

export function billingRoutes({ pool }) {
  const r = express.Router({ mergeParams: true });
  const pg = (db, req) => loadProperty(db, req.user, req.params.propertyId);
  const tx = (fn) => withTransaction(pool, fn, { isolation: 'read committed' });

  // ── The billing screen of a month ─────────────────────────────────────
  r.get('/billing/:month', requirePermission('billing.view'), async (req, res) => {
    const p = await pg(pool, req);
    const ym = req.params.month;
    if (!MONTH.test(ym)) throw notFound('Month');
    const em = electricityMonth(ym);
    const [{ rows: rooms }, { rows: invoices }] = await Promise.all([
      pool.query(
        `SELECT r.id, r.room_no, f.name AS floor, m.opening, m.closing, m.billed, m.unit_rate,
                prev.closing AS last_closing
           FROM rooms r JOIN floors f ON f.id = r.floor_id
           LEFT JOIN meter_readings m ON m.room_id = r.id AND m.month = $2
           LEFT JOIN meter_readings prev ON prev.room_id = r.id AND prev.month = $3
          WHERE r.property_id = $1 AND r.elec_mode = 'meter' AND NOT r.archived
          ORDER BY f.sort_order, r.room_no`,
        [p.id, em, addMonthsYm(em, -1)],
      ),
      pool.query(
        `SELECT i.id, i.tenant_id, i.invoice_no, i.month, i.total, i.due_date, i.bed_label, i.days, i.period_days,
                t.name AS tenant_name
           FROM invoices i JOIN tenants t ON t.id = i.tenant_id
          WHERE i.property_id = $1 AND i.month = $2 ORDER BY i.bed_label, t.name`,
        [p.id, ym],
      ),
    ]);
    const bills = await withStatus(pool, p, invoices);
    res.json({
      month: ym,
      month_name: monthName(ym),
      electricity_month: em,
      electricity_month_name: monthName(em),
      electricity_billed: em >= p.first_bill_month,
      first_bill_month: p.first_bill_month,
      can_bill: ym >= p.first_bill_month && ym <= addMonthsYm(currentMonth(), 1),
      settings: {
        billing_cycle: p.billing_cycle,
        due_day: p.due_day,
        grace_days: p.grace_days,
        late_fee: p.late_fee,
        unit_rate: p.unit_rate,
        gst_pct: p.gst_pct,
      },
      readings: rooms.map((x) => ({
        room_id: x.id,
        room_no: x.room_no,
        floor: x.floor,
        opening: x.opening ?? x.last_closing ?? null,
        closing: x.closing ?? null,
        saved: x.closing !== null,
        billed: Boolean(x.billed),
        units: x.closing !== null ? x.closing - x.opening : null,
        amount: x.closing !== null ? (x.closing - x.opening) * (x.unit_rate ?? p.unit_rate) : null,
      })),
      bills,
      totals: {
        count: bills.length,
        billed: bills.filter((b) => b.status !== 'cancelled').reduce((s, b) => s + b.total, 0),
        paid: bills.reduce((s, b) => s + b.paid, 0),
        due: bills.reduce((s, b) => s + b.due, 0),
        overdue: bills.filter((b) => b.status === 'overdue').length,
      },
    });
  });

  // ── Meter reading of a room for a month of use ────────────────────────
  r.put(
    '/meter-readings/:month/:roomId',
    requirePermission('billing.meter'),
    validate({ body: readingBody }),
    async (req, res) => {
      const { opening, closing } = req.valid.body;
      const em = req.params.month;
      if (!MONTH.test(em)) throw notFound('Month');
      if (em > currentMonth()) throw badRequest('Readings can be entered for this month or earlier');
      if (closing < opening)
        throw fieldError(400, 'closing', 'The closing reading can’t be less than the opening reading');
      if (closing - opening > 100_000)
        throw fieldError(400, 'closing', 'More than 1,00,000 units in a month — check the reading');
      const out = await tx(async (c) => {
        const p = await pg(c, req);
        const { rows: room } = await c.query(
          "SELECT id, room_no FROM rooms WHERE id = $1 AND property_id = $2 AND elec_mode = 'meter'",
          [parseId(req.params.roomId, 'Room'), p.id],
        );
        if (!room[0]) throw notFound('Meter room');
        const { rows: before } = await c.query(
          'SELECT * FROM meter_readings WHERE room_id = $1 AND month = $2 FOR UPDATE',
          [room[0].id, em],
        );
        if (before[0]?.billed)
          throw conflict(`Room ${room[0].room_no}’s ${monthName(em)} reading is already billed and locked`);
        // A move-out settlement used this month: its figures must stay true.
        const { rows: used } = await c.query(
          `SELECT sm.cut_date, sm.opening, sm.reading, t.name FROM settlement_meter sm
             JOIN settlements st ON st.id = sm.settlement_id AND st.undone_at IS NULL
             JOIN tenants t ON t.id = sm.tenant_id
            WHERE sm.room_id = $1 AND sm.month = $2 ORDER BY sm.cut_date NULLS FIRST`,
          [room[0].id, em],
        );
        const whole = used.find((u) => !u.cut_date);
        if (whole)
          throw conflict(
            `Room ${room[0].room_no}’s ${monthName(em)} reading was used in ${whole.name}’s move-out settlement and can’t change`,
          );
        const cuts = used.filter((u) => u.cut_date);
        if (cuts.length) {
          if (opening !== cuts[0].opening)
            throw fieldError(
              400,
              'opening',
              `The opening must be ${cuts[0].opening}, as used at ${cuts[0].name}’s move-out`,
            );
          const top = cuts[cuts.length - 1];
          if (closing < top.reading)
            throw fieldError(
              400,
              'closing',
              `The closing can’t be less than ${top.reading}, read at ${top.name}’s move-out on ${top.cut_date}`,
            );
        }
        await c.query(
          `INSERT INTO meter_readings (property_id, room_id, month, opening, closing, entered_by)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (room_id, month) DO UPDATE
             SET opening = EXCLUDED.opening, closing = EXCLUDED.closing, entered_by = EXCLUDED.entered_by,
                 updated_at = now()`,
          [p.id, room[0].id, em, opening, closing, req.user.id],
        );
        await audit(c, req, 'billing.meter_reading', {
          propertyId: p.id,
          detail: {
            room: room[0].room_no,
            month: em,
            opening,
            closing,
            ...(before[0] ? { was: { opening: before[0].opening, closing: before[0].closing } } : {}),
          },
        });
        return { room_id: room[0].id, month: em, opening, closing, units: closing - opening };
      });
      res.json(out);
    },
  );

  // ── Generate a month's bills (preview with dry_run) ───────────────────
  r.post(
    '/billing/:month/generate',
    requirePermission('billing.generate'),
    validate({ body: runBody }),
    async (req, res) => {
      const ym = req.params.month;
      const dry = Boolean(req.valid.body.dry_run);
      const out = await tx(async (c) => {
        const p = await pg(c, req);
        checkMonth(p, ym);
        await c.query('SELECT id FROM properties WHERE id = $1 FOR UPDATE', [p.id]); // one run at a time
        const plan = await planBills(c, p, ym);
        const summary = {
          month: ym,
          month_name: monthName(ym),
          count: plan.bills.length,
          skipped: plan.skipped,
          total: plan.bills.reduce((s, b) => s + b.total, 0),
          missing: plan.missing,
          unpriced: plan.unpriced,
          electricity_month_name: monthName(plan.electricity_month),
          bills: plan.bills.map((b) => ({
            tenant: { id: b.tenant.id, name: b.tenant.name },
            bed: b.bed_label,
            period: b.period,
            days: b.days,
            period_days: b.len,
            due_date: b.due_date,
            lines: b.lines,
            total: b.total,
          })),
        };
        // Charged but no rate set yet (5.2a): never bill ₹0 by mistake. Nothing is made.
        if (plan.unpriced.length) {
          const message = unpricedMessage(plan.unpriced);
          if (dry) return { status: 200, body: { ...summary, ok: false, message } };
          throw new AppError(409, 'RATE_NOT_SET', message, { services: plan.unpriced });
        }
        if (plan.missing.length) {
          if (dry) return { status: 200, body: { ...summary, ok: false } };
          throw new AppError(
            409,
            'MISSING_READINGS',
            `Enter ${monthName(plan.electricity_month)} meter readings first for room ${plan.missing.join(', ')}. No bills were made.`,
            { rooms: plan.missing },
          );
        }
        if (dry) return { status: 200, body: { ...summary, ok: true } };
        if (!plan.bills.length)
          return {
            status: 200,
            body: {
              ...summary,
              ok: true,
              created: 0,
              message: plan.skipped
                ? `All ${plan.skipped} bills for ${monthName(ym)} already exist. Nothing new was made.`
                : `Nobody stays in ${monthName(ym)}, so there is nothing to bill.`,
            },
          };
        const saved = await issueBills(c, req.user, p, ym, plan);
        await audit(c, req, 'billing.generate', {
          propertyId: p.id,
          detail: {
            month: ym,
            count: saved.length,
            total: summary.total,
            skipped: plan.skipped,
            first: saved[0].invoice_no,
            last: saved[saved.length - 1].invoice_no,
            readings: plan.readings.map((x) => x.room_no),
          },
        });
        return {
          status: 201,
          body: {
            ...summary,
            ok: true,
            created: saved.length,
            message: `${saved.length} bills made for ${monthName(ym)}${plan.skipped ? `; ${plan.skipped} already existed and were left as they are` : ''}.`,
          },
        };
      });
      res.status(out.status).json(out.body);
    },
  );

  // ── Late fees: once per bill, after due date + grace, while unpaid ────
  r.post(
    '/billing/:month/late-fees',
    requirePermission('billing.generate'),
    validate({ body: runBody }),
    async (req, res) => {
      const ym = req.params.month;
      if (!MONTH.test(ym)) throw notFound('Month');
      const dry = Boolean(req.valid.body.dry_run);
      const out = await tx(async (c) => {
        const p = await pg(c, req);
        await c.query('SELECT id FROM properties WHERE id = $1 FOR UPDATE', [p.id]);
        if (!p.late_fee) return { count: 0, fees: [], message: 'Late fee is ₹0 in PG settings' };
        const { rows: invoices } = await c.query(
          `SELECT i.*, t.name AS tenant_name FROM invoices i JOIN tenants t ON t.id = i.tenant_id
            WHERE i.property_id = $1 AND i.month = $2
              AND NOT EXISTS (SELECT 1 FROM ledger l WHERE l.invoice_id = i.id AND l.kind = 'latefee')
              AND NOT EXISTS (SELECT 1 FROM settlements st WHERE st.tenant_id = i.tenant_id AND st.undone_at IS NULL)
            ORDER BY i.invoice_no`,
          [p.id, ym],
        );
        const today = todayIndia();
        const st = await duesStates(c, [...new Set(invoices.map((i) => i.tenant_id))], {
          today,
          graceDays: p.grace_days,
        });
        const due = invoices.filter((i) => st.get(i.tenant_id).map.get(i.id)?.status === 'overdue');
        const fees = due.map((i) => ({
          invoice_id: i.id,
          invoice_no: i.invoice_no,
          tenant: { id: i.tenant_id, name: i.tenant_name },
          unpaid: st.get(i.tenant_id).map.get(i.id).due,
          due_date: i.due_date,
          fee: p.late_fee,
        }));
        if (dry || !fees.length)
          return {
            count: fees.length,
            fees,
            message: fees.length ? null : 'No bill of this month is overdue without a late fee.',
          };
        for (const f of fees) {
          await c.query('SELECT id FROM tenants WHERE id = $1 FOR UPDATE', [f.tenant.id]);
          await c.query(
            `INSERT INTO ledger (account_id, property_id, tenant_id, group_id, bucket, kind, amount, entry_date,
                                 note, invoice_id, created_by)
             VALUES ($1, $2, $3, gen_random_uuid(), 'dues', 'latefee', $4, $5, $6, $7, $8)`,
            [
              p.account_id,
              p.id,
              f.tenant.id,
              p.late_fee,
              today,
              `Paid after ${f.due_date} + ${p.grace_days} grace days`,
              f.invoice_id,
              req.user.id,
            ],
          );
        }
        await audit(c, req, 'billing.late_fees', {
          propertyId: p.id,
          detail: { month: ym, count: fees.length, fee: p.late_fee, bills: fees.map((f) => f.invoice_no) },
        });
        return { count: fees.length, fees, applied: true, message: `${fees.length} late fees added.` };
      });
      res.json(out);
    },
  );

  // ── A bill ────────────────────────────────────────────────────────────
  const loadInvoice = async (db, req) => {
    const p = await pg(db, req);
    const { rows } = await db.query('SELECT * FROM invoices WHERE id = $1 AND property_id = $2', [
      parseId(req.params.invoiceId, 'Bill'),
      p.id,
    ]);
    if (!rows[0]) throw notFound('Bill');
    return { p, inv: rows[0] };
  };

  r.get('/invoices/:invoiceId', requirePermission('billing.view'), async (req, res) => {
    const { inv } = await loadInvoice(pool, req);
    const out = await invoiceOf(pool, inv, { full: true });
    const { rows } = await pool.query("SELECT id FROM ledger WHERE invoice_id = $1 AND kind = 'invoice'", [
      inv.id,
    ]);
    res.json({ ...out, ledger_id: rows[0]?.id ?? null });
  });

  r.post('/invoices/:invoiceId/link', requirePermission('money.collect'), async (req, res) => {
    const token = await withTransaction(pool, async (c) => {
      const { p, inv } = await loadInvoice(c, req);
      const { rows } = await c.query('SELECT * FROM receipt_links WHERE invoice_id = $1 FOR UPDATE', [
        inv.id,
      ]);
      if (rows[0] && !rows[0].disabled_at) return rows[0].token;
      const fresh = randomBytes(32).toString('base64url');
      if (rows[0])
        await c.query('UPDATE receipt_links SET token = $2, disabled_at = NULL WHERE id = $1', [
          rows[0].id,
          fresh,
        ]);
      else
        await c.query(
          'INSERT INTO receipt_links (property_id, invoice_id, token, created_by) VALUES ($1, $2, $3, $4)',
          [p.id, inv.id, fresh, req.user.id],
        );
      await audit(c, req, 'invoice.link_on', {
        propertyId: p.id,
        detail: { invoice_id: inv.id, invoice_no: inv.invoice_no },
      });
      return fresh;
    });
    res.json({ token, active: true });
  });

  r.post('/invoices/:invoiceId/link/off', requirePermission('money.adjust'), async (req, res) => {
    await withTransaction(pool, async (c) => {
      const { p, inv } = await loadInvoice(c, req);
      const { rowCount } = await c.query(
        'UPDATE receipt_links SET disabled_at = now() WHERE invoice_id = $1 AND disabled_at IS NULL',
        [inv.id],
      );
      if (rowCount)
        await audit(c, req, 'invoice.link_off', {
          propertyId: p.id,
          detail: { invoice_id: inv.id, invoice_no: inv.invoice_no },
        });
    });
    res.json({ active: false });
  });

  // ── Rent revision: only months not yet billed (rule 3) ────────────────
  r.post(
    '/tenants/:tenantId/rent',
    requirePermission('tenant.rent'),
    validate({ body: rentBody }),
    async (req, res) => {
      const { from_month: fm, rent } = req.valid.body;
      try {
        const out = await tx(async (c) => {
          const p = await pg(c, req);
          const { rows } = await c.query(
            'SELECT * FROM tenants WHERE id = $1 AND property_id = $2 FOR UPDATE',
            [parseId(req.params.tenantId, 'Tenant'), p.id],
          );
          const t = rows[0];
          if (!t) throw notFound('Tenant');
          if (t.status !== 'active') throw conflict('Rent can only change for a current tenant or booking');
          const { rows: last } = await c.query('SELECT max(month) AS m FROM invoices WHERE tenant_id = $1', [
            t.id,
          ]);
          if (last[0].m && fm <= last[0].m)
            throw fieldError(
              409,
              'from_month',
              `${monthName(last[0].m)} is already billed. Choose ${monthName(addMonthsYm(last[0].m, 1))} or later; for a billed month give a credit or add a charge.`,
            );
          if (fm < t.move_in.slice(0, 7))
            throw fieldError(400, 'from_month', 'Choose a month from the move-in date on');
          if (fm > addMonthsYm(currentMonth(), 12))
            throw fieldError(400, 'from_month', 'Choose a month within the next year');
          const { rows: hist } = await c.query(
            'SELECT from_month, rent FROM rent_history WHERE tenant_id = $1 ORDER BY from_month',
            [t.id],
          );
          const before = (hist.filter((h) => h.from_month <= fm).pop() || hist[0]).rent;
          await c.query(
            `INSERT INTO rent_history (property_id, tenant_id, from_month, rent, created_by)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (tenant_id, from_month) DO UPDATE SET rent = EXCLUDED.rent`,
            [p.id, t.id, fm, rent, req.user.id],
          );
          await c.query('UPDATE tenants SET version = version + 1, updated_at = now() WHERE id = $1', [t.id]);
          await audit(c, req, 'tenant.rent_revision', {
            propertyId: p.id,
            detail: { tenant_id: t.id, name: t.name, from_month: fm, from: before, to: rent },
          });
          const { rows: all } = await c.query(
            'SELECT from_month, rent FROM rent_history WHERE tenant_id = $1 ORDER BY from_month',
            [t.id],
          );
          return { rent_history: all };
        });
        res.json(out);
      } catch (err) {
        if (err.constraint === 'rent_history_billed')
          throw fieldError(409, 'from_month', 'That month is already billed. Choose a later month.');
        throw err;
      }
    },
  );

  return r;
}
