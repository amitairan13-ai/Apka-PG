// Notice, move-out settlement, agreements (brief §5 rules 13–14, §6 "Notice and move-out",
// "Agreements"). The sums live in settlement.js; this file checks who may do what, and when.
import { randomBytes } from 'node:crypto';
import express from 'express';
import { z } from 'zod';
import { audit } from '../audit.js';
import { addDays, agreementEnd, todayIndia } from '../dates.js';
import { inOrder, withTransaction } from '../db/tx.js';
import { AppError, conflict, notFound } from '../http/errors.js';
import { validate } from '../http/validate.js';
import { amountInWords, balances } from '../ledger.js';
import { loadProperty, parseId, requirePermission } from '../auth/middleware.js';
import { paise, text } from '../schemas.js';
import { noticeFigures, save, undo, workOut, MAX_UNITS } from '../settlement.js';
import { date } from '../tenantRules.js';
import { checkModeReference, MAX_BACKDATE_DAYS, modeField, referenceField } from './money.js';
import { tenantDetail } from './tenants.js';

const version = z.number({ error: 'Reload and try again' }).int().min(1);
const noticeBody = z.object({
  version,
  notice_date: date('Notice given on'),
  last_day: date('Moving out on'),
  dry_run: z.boolean().optional(),
});
const withdrawBody = z.object({ version, reason: text('Reason', 300) });
const agreementBody = z.object({
  version,
  type: z.enum(['yearly', 'monthly'], { error: 'Choose yearly or monthly' }),
  start: date('Start date').optional(),
  months: z
    .number({ error: 'Months: enter a number' })
    .int('Months: a whole number')
    .min(1, 'Months must be 1 to 36')
    .max(36, 'Months must be 1 to 36')
    .optional(),
  signed: z.boolean().optional(),
});
const units = (label) =>
  z
    .number({ error: `${label}: enter the meter reading` })
    .int(`${label}: whole units only`)
    .min(0, `${label}: whole units only`)
    .max(99_999_999, `${label} is too big`);
const settleBody = z.object({
  version,
  dry_run: z.boolean().optional(),
  move_out: date('Move-out date'),
  waive_short_notice: z.boolean().optional(),
  waive_reason: z.string().max(300, 'Reason is too long').optional(),
  meter: z
    .array(
      z.object({
        room_id: z.uuid('Room'),
        opening: units('Opening').optional(),
        reading: units('Reading').optional(),
      }),
    )
    .max(20)
    .optional(),
  charges: z
    .array(z.object({ label: text('What it is for', 120), amount: paise('Amount', 10_000_000) }))
    .max(20, 'At most 20 charges')
    .optional(),
  refund_mode: modeField.optional(),
  refund_reference: referenceField,
  checklist: z.object({ inspected: z.boolean(), keys: z.boolean(), belongings: z.boolean() }).optional(),
});
const undoBody = z.object({ reason: text('Reason', 300) });

const fieldError = (status, field, message) =>
  new AppError(status, status === 409 ? 'CONFLICT' : 'VALIDATION', message, {
    fields: [{ field: `body.${field}`, message }],
  });
const stale = () =>
  new AppError(409, 'STALE', 'This tenant was changed by someone else meanwhile. Reload, then try again.');

async function lockTenantRow(c, p, id) {
  const { rows } = await c.query('SELECT * FROM tenants WHERE id = $1 AND property_id = $2 FOR UPDATE', [
    parseId(id, 'Tenant'),
    p.id,
  ]);
  if (!rows[0]) throw notFound('Tenant');
  return rows[0];
}

/** What a settlement statement shows. `full` adds what only signed-in staff see. */
export async function settlementOf(db, st, { full = false } = {}) {
  const [{ rows: pr }, { rows: tr }, { rows: links }, { rows: by }, { rows: bed }] = await inOrder([
    () => db.query('SELECT * FROM properties WHERE id = $1', [st.property_id]),
    () => db.query('SELECT id, name, mobile, move_in FROM tenants WHERE id = $1', [st.tenant_id]),
    () => db.query('SELECT token, disabled_at FROM receipt_links WHERE settlement_id = $1', [st.id]),
    () => db.query('SELECT name FROM users WHERE id = $1', [st.created_by]),
    () =>
      db.query(
        `SELECT r.room_no || '-' || b.bed_no AS label FROM bed_stays s JOIN beds b ON b.id = s.bed_id
           JOIN rooms r ON r.id = b.room_id
          WHERE s.tenant_id = $1 AND NOT s.voided ORDER BY s.from_date DESC LIMIT 1`,
        [st.tenant_id],
      ),
  ]);
  const p = pr[0];
  const t = tr[0];
  const refund = Number(st.refund_deposit) + Number(st.refund_advance);
  return {
    type: 'settlement',
    id: st.id,
    move_out: st.move_out,
    move_in: t.move_in,
    notice_date: st.notice_date,
    bed: bed[0]?.label ?? null,
    items: st.items.map((x) => ({
      kind: x.kind,
      label: x.label,
      amount: x.amount,
      lines: x.lines,
      waived: x.waived,
    })),
    balance_before: Number(st.balance_before),
    final_dues: Number(st.final_dues),
    deposit_held: Number(st.deposit_held),
    adjusted: Number(st.adjusted),
    refund_deposit: Number(st.refund_deposit),
    refund_advance: Number(st.refund_advance),
    refund,
    refund_words: amountInWords(refund),
    still_owed: Number(st.still_owed),
    refund_mode: st.refund_mode,
    refund_reference: full ? st.refund_reference : null,
    date: todayIndia(new Date(st.created_at)),
    settled_by: by[0]?.name ?? '',
    undone: st.undone_at
      ? { at: todayIndia(new Date(st.undone_at)), ...(full ? { reason: st.undo_reason } : {}) }
      : null,
    pg: { name: p.name, address: p.address, city: p.city, phone: p.phone, gstin: p.gstin, upi_id: p.upi_id },
    tenant: full ? { id: t.id, name: t.name, mobile: t.mobile } : { name: t.name },
    ...(full
      ? {
          checklist: st.checklist,
          link: links[0] ? { token: links[0].token, active: !links[0].disabled_at } : null,
        }
      : {}),
  };
}

export function moveOutRoutes({ pool }) {
  const r = express.Router({ mergeParams: true });
  const pg = (db, req) => loadProperty(db, req.user, req.params.propertyId);
  const tx = (fn) => withTransaction(pool, fn, { isolation: 'read committed' });

  // ── Give notice (with the short-notice and lock-in warnings) ──────────
  r.post(
    '/tenants/:tenantId/notice',
    requirePermission('tenant.manage'),
    validate({ body: noticeBody }),
    async (req, res) => {
      const b = req.valid.body;
      const today = todayIndia();
      const out = await tx(async (c) => {
        const p = await pg(c, req);
        const t = await lockTenantRow(c, p, req.params.tenantId);
        if (t.version !== b.version) throw stale();
        if (t.status !== 'active') throw conflict('Only a current tenant can give notice');
        if (t.move_in > today) throw conflict('This is a booking. Cancel the booking instead.');
        if (b.notice_date > today)
          throw fieldError(400, 'notice_date', 'Notice can’t be given on a future date');
        if (b.notice_date < t.move_in)
          throw fieldError(400, 'notice_date', 'Notice can’t be before the move-in date');
        if (b.notice_date < addDays(today, -MAX_BACKDATE_DAYS))
          throw fieldError(400, 'notice_date', `Choose a date within the last ${MAX_BACKDATE_DAYS} days`);
        if (b.last_day < b.notice_date)
          throw fieldError(400, 'last_day', 'The move-out date can’t be before the notice date');
        if (b.last_day > addDays(today, 365))
          throw fieldError(400, 'last_day', 'Choose a move-out date within a year');
        const figures = await noticeFigures(c, { ...t, notice_date: b.notice_date }, b.last_day);
        if (b.dry_run) return { warnings: figures };
        const { rows } = await c.query(
          `UPDATE tenants SET notice_date = $2, expected_out = $3, version = version + 1, updated_at = now()
            WHERE id = $1 RETURNING *`,
          [t.id, b.notice_date, b.last_day],
        );
        await audit(c, req, 'tenant.notice', {
          propertyId: p.id,
          detail: {
            tenant_id: t.id,
            name: t.name,
            notice_date: b.notice_date,
            last_day: b.last_day,
            short_days: figures.short,
            ...(t.notice_date ? { was: { notice_date: t.notice_date, last_day: t.expected_out } } : {}),
          },
        });
        return { tenant: await tenantDetail(c, rows[0]), warnings: figures };
      });
      res.json(out);
    },
  );

  r.post(
    '/tenants/:tenantId/notice/withdraw',
    requirePermission('tenant.manage'),
    validate({ body: withdrawBody }),
    async (req, res) => {
      const b = req.valid.body;
      const out = await tx(async (c) => {
        const p = await pg(c, req);
        const t = await lockTenantRow(c, p, req.params.tenantId);
        if (t.version !== b.version) throw stale();
        if (t.status !== 'active' || !t.notice_date) throw conflict('This tenant has no notice to withdraw');
        const { rows } = await c.query(
          `UPDATE tenants SET notice_date = NULL, expected_out = NULL, version = version + 1, updated_at = now()
            WHERE id = $1 RETURNING *`,
          [t.id],
        );
        await audit(c, req, 'tenant.notice_withdrawn', {
          propertyId: p.id,
          detail: {
            tenant_id: t.id,
            name: t.name,
            notice_date: t.notice_date,
            last_day: t.expected_out,
            reason: b.reason,
          },
        });
        return tenantDetail(c, rows[0]);
      });
      res.json(out);
    },
  );

  // ── Renew or change the agreement ─────────────────────────────────────
  r.post(
    '/tenants/:tenantId/agreement',
    requirePermission('tenant.agreement'),
    validate({ body: agreementBody }),
    async (req, res) => {
      const b = req.valid.body;
      const today = todayIndia();
      const out = await tx(async (c) => {
        const p = await pg(c, req);
        const t = await lockTenantRow(c, p, req.params.tenantId);
        if (t.version !== b.version) throw stale();
        if (t.status !== 'active') throw conflict('Only a current tenant’s agreement can change');
        let start = null;
        let end = null;
        if (b.type === 'yearly') {
          start = b.start || (t.agreement_end ? addDays(t.agreement_end, 1) : today);
          if (start < t.move_in)
            throw fieldError(400, 'start', 'The agreement can’t start before the move-in date');
          if (start > addDays(today, 365)) throw fieldError(400, 'start', 'Choose a start within a year');
          end = agreementEnd(start, b.months ?? p.default_agreement_months);
        }
        const { rows } = await c.query(
          `UPDATE tenants SET agreement_type = $2, agreement_start = $3, agreement_end = $4,
                  agreement_signed = $5, version = version + 1, updated_at = now()
            WHERE id = $1 RETURNING *`,
          [t.id, b.type, start, end, b.type === 'yearly' ? Boolean(b.signed) : false],
        );
        await audit(c, req, 'tenant.agreement', {
          propertyId: p.id,
          detail: {
            tenant_id: t.id,
            name: t.name,
            to: { type: b.type, start, end, signed: Boolean(b.signed) },
            was: { type: t.agreement_type, start: t.agreement_start, end: t.agreement_end },
          },
        });
        return tenantDetail(c, rows[0]);
      });
      res.json(out);
    },
  );

  // ── Move out and settle (preview with dry_run) ────────────────────────
  r.post(
    '/tenants/:tenantId/settlement',
    requirePermission('tenant.settle'),
    validate({ body: settleBody }),
    async (req, res) => {
      const b = req.valid.body;
      const today = todayIndia();
      const out = await tx(async (c) => {
        const p = await pg(c, req);
        // One settlement or bill run at a time in a PG: meter shares and bills must see each other.
        await c.query('SELECT id FROM properties WHERE id = $1 FOR UPDATE', [p.id]);
        const t = await lockTenantRow(c, p, req.params.tenantId);
        if (t.status === 'left') throw conflict('This tenant has already moved out and been settled');
        if (t.status !== 'active') throw conflict('Only a current tenant can move out');
        if (t.version !== b.version) throw stale();
        if (t.move_in > today) throw conflict('This is a booking. Cancel the booking instead.');
        const D = b.move_out;
        if (D > today)
          throw fieldError(400, 'move_out', 'Settle on the day they leave or after — not before');
        if (D < t.move_in)
          throw fieldError(400, 'move_out', 'The move-out date can’t be before the move-in date');
        if (D < addDays(today, -MAX_BACKDATE_DAYS))
          throw fieldError(400, 'move_out', `Choose a date within the last ${MAX_BACKDATE_DAYS} days`);
        if (b.waive_short_notice && !b.waive_reason?.trim())
          throw fieldError(400, 'waive_reason', 'Say why the short-notice charge is waived');
        for (const m of b.meter || [])
          if (m.reading !== undefined && m.opening !== undefined && m.reading - m.opening > MAX_UNITS)
            throw fieldError(400, 'meter', 'More than 1,00,000 units — check the reading');
        const w = await workOut(c, p, t, {
          move_out: D,
          waive_short_notice: Boolean(b.waive_short_notice),
          waive_reason: b.waive_reason?.trim(),
          meter: b.meter,
          charges: b.charges,
        });
        const view = {
          ...w,
          _meter: undefined,
          ready: !w.blocking.length && w.needs.every((n) => n.reading !== null && n.opening !== null),
        };
        if (b.dry_run) return { status: 200, body: view };
        if (w.blocking.length) throw new AppError(409, 'CONFLICT', w.blocking[0], { problems: w.blocking });
        const missing = w.needs.find((n) => n.reading === null || n.opening === null);
        if (missing)
          throw fieldError(400, 'meter', `Enter room ${missing.room_no}’s meter reading on the move-out day`);
        const cl = b.checklist || {};
        if (!cl.inspected || !cl.keys || !cl.belongings)
          throw fieldError(
            400,
            'checklist',
            'Tick all three: room inspected, keys returned, belongings removed',
          );
        let ref = null;
        if (w.refund > 0)
          ref = checkModeReference(b.refund_mode, b.refund_reference, {
            modeField: 'refund_mode',
            refField: 'refund_reference',
          });
        const id = await save(c, req.user, p, t, w, {
          refund_mode: b.refund_mode,
          refund_reference: ref,
          checklist: { inspected: true, keys: true, belongings: true },
          today,
        });
        await audit(c, req, 'tenant.settle', {
          propertyId: p.id,
          detail: {
            tenant_id: t.id,
            name: t.name,
            settlement_id: id,
            move_out: D,
            final_dues: w.final_dues,
            deposit_used: w.adjusted,
            refund: w.refund,
            still_owed: w.still_owed,
            short_notice_waived: Boolean(b.waive_short_notice),
            ...(b.waive_short_notice ? { waive_reason: b.waive_reason } : {}),
          },
        });
        const { rows } = await c.query('SELECT * FROM settlements WHERE id = $1', [id]);
        return { status: 201, body: await settlementOf(c, rows[0], { full: true }) };
      });
      res.status(out.status).json(out.body);
    },
  );

  // ── A settlement statement ────────────────────────────────────────────
  const loadSettlement = async (db, req, { lock = false } = {}) => {
    const p = await pg(db, req);
    const { rows } = await db.query(
      `SELECT * FROM settlements WHERE id = $1 AND property_id = $2${lock ? ' FOR UPDATE' : ''}`,
      [parseId(req.params.settlementId, 'Settlement'), p.id],
    );
    if (!rows[0]) throw notFound('Settlement');
    return { p, st: rows[0] };
  };

  r.get('/settlements/:settlementId', requirePermission('tenant.view'), async (req, res) => {
    const { st } = await loadSettlement(pool, req);
    res.json(await settlementOf(pool, st, { full: true }));
  });

  r.post('/settlements/:settlementId/link', requirePermission('money.collect'), async (req, res) => {
    const token = await withTransaction(pool, async (c) => {
      const { p, st } = await loadSettlement(c, req);
      if (st.undone_at) throw conflict('This settlement was undone');
      const { rows } = await c.query('SELECT * FROM receipt_links WHERE settlement_id = $1 FOR UPDATE', [
        st.id,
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
          'INSERT INTO receipt_links (property_id, settlement_id, token, created_by) VALUES ($1, $2, $3, $4)',
          [p.id, st.id, fresh, req.user.id],
        );
      await audit(c, req, 'settlement.link_on', { propertyId: p.id, detail: { settlement_id: st.id } });
      return fresh;
    });
    res.json({ token, active: true });
  });

  r.post('/settlements/:settlementId/link/off', requirePermission('money.adjust'), async (req, res) => {
    await withTransaction(pool, async (c) => {
      const { p, st } = await loadSettlement(c, req);
      const { rowCount } = await c.query(
        'UPDATE receipt_links SET disabled_at = now() WHERE settlement_id = $1 AND disabled_at IS NULL',
        [st.id],
      );
      if (rowCount)
        await audit(c, req, 'settlement.link_off', { propertyId: p.id, detail: { settlement_id: st.id } });
    });
    res.json({ active: false });
  });

  // ── Undo a settlement made by mistake (owner only, bed still free) ────
  r.post(
    '/settlements/:settlementId/undo',
    requirePermission('tenant.unsettle'),
    validate({ body: undoBody }),
    async (req, res) => {
      const reason = req.valid.body.reason;
      try {
        const out = await tx(async (c) => {
          const { p, st } = await loadSettlement(c, req, { lock: true });
          await c.query('SELECT id FROM properties WHERE id = $1 FOR UPDATE', [p.id]);
          if (st.undone_at) throw conflict('This settlement is already undone');
          await c.query('SELECT id FROM tenants WHERE id = $1 FOR UPDATE', [st.tenant_id]);
          const r2 = await undo(c, req.user, p, st, reason, todayIndia());
          if (r2.refused) throw conflict(r2.refused);
          await c.query(
            'UPDATE receipt_links SET disabled_at = now() WHERE settlement_id = $1 AND disabled_at IS NULL',
            [st.id],
          );
          await audit(c, req, 'tenant.settle_undone', {
            propertyId: p.id,
            detail: { tenant_id: st.tenant_id, settlement_id: st.id, reason },
          });
          const { rows } = await c.query('SELECT * FROM settlements WHERE id = $1', [st.id]);
          return settlementOf(c, rows[0], { full: true });
        });
        res.json(out);
      } catch (err) {
        if (err.code === '23P01')
          throw conflict(
            'Their bed has been given to someone else since. Free it first, or shift them to another bed after undoing.',
          );
        if (err.code === '23505' && /tenants_mobile_current/.test(err.constraint || ''))
          throw conflict('Another current tenant now has this mobile number');
        throw err;
      }
    },
  );

  // ── Move-out page: on notice, agreements ending, recently left, left with dues ──
  r.get('/move-out', requirePermission('tenant.view'), async (req, res) => {
    const p = await pg(pool, req);
    const today = todayIndia();
    const { rows: notice } = await pool.query(
      `SELECT * FROM tenants WHERE property_id = $1 AND status = 'active' AND notice_date IS NOT NULL
        ORDER BY expected_out, name`,
      [p.id],
    );
    const { rows: agreements } = await pool.query(
      `SELECT id, name, agreement_type, agreement_start, agreement_end, agreement_signed, move_in, notice_date
         FROM tenants WHERE property_id = $1 AND status = 'active' AND move_in <= $2 ORDER BY agreement_end NULLS LAST, name`,
      [p.id, today],
    );
    const { rows: left } = await pool.query(
      `SELECT s.id, s.tenant_id, s.move_out, s.refund_deposit, s.refund_advance, s.still_owed, t.name
         FROM settlements s JOIN tenants t ON t.id = s.tenant_id
        WHERE s.property_id = $1 AND s.undone_at IS NULL ORDER BY s.move_out DESC, s.created_at DESC LIMIT 200`,
      [p.id],
    );
    const bal = await balances(
      pool,
      left.map((x) => x.tenant_id),
    );
    const soon = addDays(today, 45);
    const onNotice = [];
    for (const t of notice) {
      const f = await noticeFigures(pool, t, t.expected_out);
      onNotice.push({
        id: t.id,
        name: t.name,
        notice_date: t.notice_date,
        last_day: t.expected_out,
        short: f.short,
        short_charge: f.charge,
        lock_in_until: f.lock_in_until,
        lock_in_broken: f.lock_in_broken,
      });
    }
    res.json({
      today,
      on_notice: onNotice,
      agreements_ending: agreements
        .filter((a) => a.agreement_type === 'yearly' && a.agreement_end <= soon)
        .map((a) => ({ ...a, ended: a.agreement_end < today })),
      counts: {
        monthly: agreements.filter((a) => a.agreement_type === 'monthly').length,
        yearly: agreements.filter((a) => a.agreement_type === 'yearly').length,
        unsigned: agreements.filter((a) => a.agreement_type === 'yearly' && !a.agreement_signed).length,
      },
      agreements,
      left: left
        .filter((x) => x.move_out >= addDays(today, -90))
        .map((x) => ({ ...x, dues_now: bal.get(x.tenant_id).dues })),
      left_with_dues: left
        .map((x) => ({ ...x, dues_now: bal.get(x.tenant_id).dues }))
        .filter((x) => x.dues_now > 0),
    });
  });

  return r;
}
