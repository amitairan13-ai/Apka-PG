// Tenants of one PG: add (or book), list, view, edit, shift bed, cancel, ID photos.
// Everyone who may open the PG works with tenants; only owner and manager set rent or discounts.
import { createHash, randomUUID } from 'node:crypto';
import express from 'express';
import { z } from 'zod';
import { audit } from '../audit.js';
import { addDays, monthOf, todayIndia } from '../dates.js';
import { inOrder, withTransaction } from '../db/tx.js';
import { AppError, badRequest, conflict, notFound } from '../http/errors.js';
import { validate } from '../http/validate.js';
import { detectImageType, MAX_IMAGE_BYTES, stripJpegMetadata } from '../images.js';
import { allowed, loadProperty, parseId, requirePermission } from '../auth/middleware.js';
import { addEntries, balanceOf, balances, duesStates, lockTenant } from '../ledger.js';
import { paise, text } from '../schemas.js';
import { checkModeReference, modeField, referenceField } from './money.js';
import { lockInUntil } from '../settlement.js';
import { saveMoveInChoices, tenantServices } from './services.js';
import { createSchema, date, editSchema, maskId, resolveTenant } from '../tenantRules.js';

const TABS = {
  staying: "t.status = 'active' AND t.move_in <= $2",
  booked: "t.status = 'active' AND t.move_in > $2",
  left: "t.status = 'left'",
  cancelled: "t.status = 'cancelled'",
  all: 'true',
};
const listQuery = z.object({ tab: z.enum(Object.keys(TABS)).default('staying') });
const shiftBody = z.object({
  version: z.number({ error: 'Reload and try again' }).int().min(1),
  bed_id: z.string({ error: 'Choose a bed' }).uuid('Choose a bed'),
  date: date('Shift date'),
});
const cancelBody = z.object({
  version: z.number({ error: 'Reload and try again' }).int().min(1),
  reason: text('Reason', 300),
  // When a deposit is held: how much goes back; the rest is kept as a cancellation charge.
  deposit_refund: paise('Refund', 100_000_000).optional(),
  refund_mode: modeField.optional(),
  refund_reference: referenceField,
});
const rupees = (p) => `₹${(p / 100).toLocaleString('en-IN')}`;

const fieldError = (status, field, message) =>
  new AppError(status, status === 409 ? 'CONFLICT' : 'VALIDATION', message, {
    fields: [{ field: `body.${field}`, message }],
  });
export const fieldErrors = (errors) =>
  new AppError(400, 'VALIDATION', 'Please check the highlighted fields', {
    fields: errors.map((e) => ({ field: `body.${e.field}`, message: e.message })),
  });

export const bedTaken = () =>
  fieldError(409, 'bed_id', 'This bed is taken on that date. Choose another bed or date.');
const mobileTaken = () =>
  fieldError(409, 'mobile', 'A current tenant of this PG already has this mobile number');
const stale = () =>
  new AppError(409, 'STALE', 'This tenant was changed by someone else meanwhile. Reload, then try again.');

/** A bed of this PG that is in use (not retired), with its room. */
export async function loadBed(c, propertyId, bedId) {
  const { rows } = await c.query(
    `SELECT b.id, b.bed_no, r.room_no, r.rent_per_bed
       FROM beds b JOIN rooms r ON r.id = b.room_id
      WHERE b.id = $1 AND b.property_id = $2 AND NOT b.archived AND NOT r.archived`,
    [bedId, propertyId],
  );
  if (!rows[0]) throw fieldError(400, 'bed_id', 'Choose a bed of this PG');
  return rows[0];
}

/** Caretakers use the room's rent and no discount (brief §4). */
function checkRentRights(req, { rent, roomRent, discount, beforeRent, beforeDiscount }) {
  if (allowed(req, 'tenant.rent')) return;
  const errors = [];
  const allowedRent = beforeRent ?? roomRent;
  if (rent !== undefined && rent !== allowedRent)
    errors.push({ field: 'rent', message: 'Only the owner or manager can set a different rent' });
  if (discount !== undefined && discount !== (beforeDiscount ?? 0))
    errors.push({ field: 'monthly_discount', message: 'Only the owner or manager can give a discount' });
  if (errors.length) throw fieldErrors(errors);
}

const tenantCols = [
  'name',
  'mobile',
  'occupation',
  'org',
  'permanent_address',
  'guardian_name',
  'guardian_mobile',
  'emergency_name',
  'emergency_mobile',
  'id_type',
  'id_number',
  'kyc_status',
  'police_status',
  'move_in',
  'notice_days',
  'lock_in_months',
  'agreement_type',
  'agreement_start',
  'agreement_end',
  'agreement_signed',
  'monthly_discount',
  'deposit_agreed',
];

/** Saves a new tenant, their stay in the bed and their rent. Shared with the Excel import. */
export async function insertTenant(c, req, p, row, { bed, rent }) {
  const { rows } = await c.query(
    `INSERT INTO tenants (account_id, property_id, created_by, ${tenantCols.join(', ')})
     VALUES ($1, $2, $3, ${tenantCols.map((_, i) => `$${i + 4}`).join(', ')}) RETURNING *`,
    [p.account_id, p.id, req.user.id, ...tenantCols.map((k) => row[k])],
  );
  const t = rows[0];
  await c.query(
    'INSERT INTO bed_stays (property_id, tenant_id, bed_id, from_date, created_by) VALUES ($1, $2, $3, $4, $5)',
    [p.id, t.id, bed.id, t.move_in, req.user.id],
  );
  await c.query(
    'INSERT INTO rent_history (property_id, tenant_id, from_month, rent, created_by) VALUES ($1, $2, $3, $4, $5)',
    [p.id, t.id, monthOf(t.move_in), rent, req.user.id],
  );
  return t;
}

/** Translates database refusals into messages for the screen. */
function friendly(err) {
  if (err.code === '23P01') return bedTaken();
  if (err.code === '23505' && /tenants_mobile_current/.test(err.constraint || '')) return mobileTaken();
  if (err.constraint === 'rent_history_billed')
    return new AppError(
      409,
      'CONFLICT',
      'This tenant already has bills. Change the rent with “Change rent” from a month not yet billed; the move-in date can’t change after billing.',
    );
  return err;
}

async function loadTenant(c, propertyId, tenantId, { lock = false } = {}) {
  const id = parseId(tenantId, 'Tenant');
  const { rows } = await c.query(
    `SELECT * FROM tenants WHERE id = $1 AND property_id = $2${lock ? ' FOR UPDATE' : ''}`,
    [id, propertyId],
  );
  if (!rows[0]) throw notFound('Tenant');
  return rows[0];
}

const rentNow = (rows, today) =>
  rows.filter((x) => x.from_month <= today.slice(0, 7)).pop() || rows[0] || null;

const stateOf = (t, today) =>
  t.status !== 'active' ? t.status : t.move_in > today ? 'booked' : t.notice_date ? 'notice' : 'staying';

export async function tenantDetail(db, t) {
  const today = todayIndia();
  const [stays, rents, files] = await inOrder([
    () =>
      db.query(
        `SELECT s.id, s.bed_id, s.from_date, s.to_date, r.room_no || '-' || b.bed_no AS bed_label, r.id AS room_id
         FROM bed_stays s JOIN beds b ON b.id = s.bed_id JOIN rooms r ON r.id = b.room_id
        WHERE s.tenant_id = $1 AND NOT s.voided ORDER BY s.from_date`,
        [t.id],
      ),
    () =>
      db.query('SELECT from_month, rent FROM rent_history WHERE tenant_id = $1 ORDER BY from_month', [t.id]),
    () =>
      db.query(
        `SELECT id, kind, content_type, size_bytes, created_at FROM tenant_files
        WHERE tenant_id = $1 AND NOT archived ORDER BY kind`,
        [t.id],
      ),
  ]);
  const current = stays.rows.find((s) => !s.to_date) || stays.rows[stays.rows.length - 1] || null;
  const { rows: settled } = await db.query(
    'SELECT id FROM settlements WHERE tenant_id = $1 AND undone_at IS NULL',
    [t.id],
  );
  return {
    ...Object.fromEntries(tenantCols.map((k) => [k, t[k]])),
    id: t.id,
    status: t.status,
    state: stateOf(t, today),
    cancel_reason: t.cancel_reason,
    move_out: t.move_out,
    notice_date: t.notice_date,
    expected_out: t.expected_out,
    id_number_display: maskId(t.id_type, t.id_number),
    version: t.version,
    created_at: t.created_at,
    bed: current ? { id: current.bed_id, label: current.bed_label, room_id: current.room_id } : null,
    stays: stays.rows,
    // The rent in force this month (a revision for a later month shows as next_rent).
    rent: rentNow(rents.rows, today)?.rent ?? null,
    next_rent: rents.rows.find((x) => x.from_month > today.slice(0, 7)) ?? null,
    rent_history: rents.rows,
    files: files.rows,
    lock_in_until: lockInUntil(t),
    services: await tenantServices(db, t),
    settlement_id: settled[0]?.id ?? null,
  };
}

export function tenantRoutes({ pool, storage }) {
  const r = express.Router({ mergeParams: true });
  const pg = (db, req) => loadProperty(db, req.user, req.params.propertyId);

  r.get('/tenants', requirePermission('tenant.view'), validate({ query: listQuery }), async (req, res) => {
    const p = await pg(pool, req);
    const today = todayIndia();
    const { rows } = await pool.query(
      `SELECT t.id, t.name, t.mobile, t.status, t.move_in, t.move_out, t.notice_date, t.agreement_type,
              st.bed_id, st.bed_label, rh.rent
         FROM tenants t
         LEFT JOIN LATERAL (
           SELECT s.bed_id, r.room_no || '-' || b.bed_no AS bed_label
             FROM bed_stays s JOIN beds b ON b.id = s.bed_id JOIN rooms r ON r.id = b.room_id
            WHERE s.tenant_id = t.id AND NOT s.voided
            ORDER BY s.from_date DESC LIMIT 1) st ON true
         LEFT JOIN LATERAL (
           SELECT rent FROM rent_history WHERE tenant_id = t.id
            ORDER BY (from_month <= to_char($2::date, 'YYYY-MM')) DESC,
                     CASE WHEN from_month <= to_char($2::date, 'YYYY-MM') THEN from_month END DESC,
                     from_month
            LIMIT 1) rh ON true
        WHERE t.property_id = $1 AND $2::date IS NOT NULL AND ${TABS[req.valid.query.tab]}
        ORDER BY lower(t.name), t.created_at
        LIMIT 5000`,
      [p.id, today],
    );
    const late = await duesStates(
      pool,
      rows.map((t) => t.id),
      { today, graceDays: p.grace_days },
    );
    const bal = await balances(
      pool,
      rows.map((t) => t.id),
    );
    res.json(
      rows.map((t) => ({
        ...t,
        state: stateOf(t, today),
        dues: bal.get(t.id).dues,
        overdue: late.get(t.id).overdue,
        deposit_held: bal.get(t.id).deposit,
      })),
    );
  });

  r.get('/tenants/:tenantId', requirePermission('tenant.view'), async (req, res) => {
    const p = await pg(pool, req);
    res.json(await tenantDetail(pool, await loadTenant(pool, p.id, req.params.tenantId)));
  });

  // ── Add a tenant (a future move-in date = a booking) ──────────────────
  r.post(
    '/tenants',
    requirePermission('tenant.manage'),
    validate({ body: createSchema }),
    async (req, res) => {
      const b = req.valid.body;
      try {
        const t = await withTransaction(pool, async (c) => {
          const p = await pg(c, req);
          const bed = await loadBed(c, p.id, b.bed_id);
          checkRentRights(req, {
            rent: b.rent,
            roomRent: bed.rent_per_bed,
            discount: b.monthly_discount,
          });
          const { row, errors } = resolveTenant(b, { pg: p });
          if (errors.length) throw fieldErrors(errors);
          const rent = b.rent ?? bed.rent_per_bed;
          const saved = await insertTenant(c, req, p, row, { bed, rent });
          await saveMoveInChoices(c, req, p, saved, b.services);
          await audit(c, req, 'tenant.create', {
            propertyId: p.id,
            detail: {
              tenant_id: saved.id,
              name: saved.name,
              bed: `${bed.room_no}-${bed.bed_no}`,
              move_in: saved.move_in,
              rent,
            },
          });
          return tenantDetail(c, saved);
        });
        res.status(201).json(t);
      } catch (err) {
        throw friendly(err);
      }
    },
  );

  // ── Edit details ──────────────────────────────────────────────────────
  r.patch(
    '/tenants/:tenantId',
    requirePermission('tenant.manage'),
    validate({ body: editSchema }),
    async (req, res) => {
      const { version, ...b } = req.valid.body;
      const changes = Object.fromEntries(Object.entries(b).filter(([, v]) => v !== undefined));
      if (!Object.keys(changes).length) throw badRequest('Nothing to change');
      try {
        const t = await withTransaction(pool, async (c) => {
          const p = await pg(c, req);
          const before = await loadTenant(c, p.id, req.params.tenantId, { lock: true });
          if (before.version !== version) throw stale();
          if (before.status !== 'active') throw conflict('Only current tenants and bookings can be edited');
          const { rows: rentRows } = await c.query(
            'SELECT id, from_month, rent FROM rent_history WHERE tenant_id = $1 ORDER BY from_month',
            [before.id],
          );
          checkRentRights(req, {
            rent: changes.rent,
            discount: changes.monthly_discount,
            beforeRent: rentRows[0].rent,
            beforeDiscount: before.monthly_discount,
          });
          const { row, errors } = resolveTenant(changes, { before, pg: p });
          if (errors.length) throw fieldErrors(errors);

          const { rows: billRows } = await c.query('SELECT 1 FROM invoices WHERE tenant_id = $1 LIMIT 1', [
            before.id,
          ]);
          const hasBills = billRows.length > 0;
          if (row.move_in !== before.move_in) {
            if (hasBills)
              throw fieldError(
                409,
                'move_in',
                'This tenant already has bills, so the move-in date can’t change',
              );
            const { rows: stays } = await c.query(
              'SELECT id FROM bed_stays WHERE tenant_id = $1 AND NOT voided ORDER BY from_date',
              [before.id],
            );
            if (stays.length !== 1 || rentRows.length !== 1)
              throw fieldError(409, 'move_in', 'The move-in date can’t change after a bed shift');
            await c.query('UPDATE bed_stays SET from_date = $2 WHERE id = $1', [stays[0].id, row.move_in]);
            await c.query('UPDATE rent_history SET from_month = $2 WHERE id = $1', [
              rentRows[0].id,
              monthOf(row.move_in),
            ]);
          }
          const diff = {};
          if (changes.rent !== undefined && changes.rent !== rentRows[rentRows.length - 1].rent) {
            // Once billed, rent changes go through “Change rent” (from a month not yet billed).
            if (hasBills || rentRows.length !== 1)
              throw fieldError(
                409,
                'rent',
                'This tenant already has bills. Use “Change rent” to set a new rent from a month not yet billed',
              );
            await c.query('UPDATE rent_history SET rent = $2 WHERE id = $1', [rentRows[0].id, changes.rent]);
            diff.rent = { from: rentRows[0].rent, to: changes.rent };
          }
          const { rows } = await c.query(
            `UPDATE tenants SET ${tenantCols.map((k, i) => `${k} = $${i + 2}`).join(', ')},
                    version = version + 1, updated_at = now()
              WHERE id = $1 RETURNING *`,
            [before.id, ...tenantCols.map((k) => row[k])],
          );
          for (const k of tenantCols)
            if (before[k] !== rows[0][k]) diff[k] = { from: before[k], to: rows[0][k] };
          await audit(c, req, 'tenant.edit', { propertyId: p.id, detail: { tenant_id: before.id, ...diff } });
          return tenantDetail(c, rows[0]);
        });
        res.json(t);
      } catch (err) {
        throw friendly(err);
      }
    },
  );

  // ── Bed shift ─────────────────────────────────────────────────────────
  r.post(
    '/tenants/:tenantId/shift',
    requirePermission('tenant.manage'),
    validate({ body: shiftBody }),
    async (req, res) => {
      const b = req.valid.body;
      try {
        const t = await withTransaction(pool, async (c) => {
          const p = await pg(c, req);
          const before = await loadTenant(c, p.id, req.params.tenantId, { lock: true });
          if (before.version !== b.version) throw stale();
          if (before.status !== 'active') throw conflict('Only current tenants and bookings can change bed');
          const { rows: open } = await c.query(
            `SELECT s.*, r.room_no || '-' || bd.bed_no AS label FROM bed_stays s
               JOIN beds bd ON bd.id = s.bed_id JOIN rooms r ON r.id = bd.room_id
              WHERE s.tenant_id = $1 AND NOT s.voided AND s.to_date IS NULL`,
            [before.id],
          );
          const stay = open[0];
          if (!stay) throw conflict('This tenant has no current bed');
          const bed = await loadBed(c, p.id, b.bed_id);
          if (bed.id === stay.bed_id) throw fieldError(400, 'bed_id', 'They are already in this bed');
          if (b.date < stay.from_date)
            throw fieldError(
              400,
              'date',
              `The shift can’t be before they moved into ${stay.label} (${stay.from_date})`,
            );
          if (b.date > addDays(todayIndia(), 365))
            throw fieldError(400, 'date', 'The shift date must be within a year from today');
          // Shifting on the first day of a stay replaces it; otherwise the old stay ends that day.
          if (b.date === stay.from_date)
            await c.query('UPDATE bed_stays SET voided = true WHERE id = $1', [stay.id]);
          else await c.query('UPDATE bed_stays SET to_date = $2 WHERE id = $1', [stay.id, b.date]);
          await c.query(
            'INSERT INTO bed_stays (property_id, tenant_id, bed_id, from_date, created_by) VALUES ($1, $2, $3, $4, $5)',
            [p.id, before.id, bed.id, b.date, req.user.id],
          );
          const { rows } = await c.query(
            'UPDATE tenants SET version = version + 1, updated_at = now() WHERE id = $1 RETURNING *',
            [before.id],
          );
          await audit(c, req, 'tenant.shift', {
            propertyId: p.id,
            detail: {
              tenant_id: before.id,
              from_bed: stay.label,
              to_bed: `${bed.room_no}-${bed.bed_no}`,
              date: b.date,
            },
          });
          return tenantDetail(c, rows[0]);
        });
        res.json(t);
      } catch (err) {
        throw friendly(err);
      }
    },
  );

  // ── Cancel (a booking, or an entry made by mistake) ───────────────────
  r.post(
    '/tenants/:tenantId/cancel',
    requirePermission('tenant.manage'),
    validate({ body: cancelBody }),
    async (req, res) => {
      const b = req.valid.body;
      const t = await withTransaction(pool, async (c) => {
        const p = await pg(c, req);
        const before = await loadTenant(c, p.id, req.params.tenantId, { lock: true });
        if (before.version !== b.version) throw stale();
        if (before.status !== 'active') throw conflict('This tenant is not current');
        await lockTenant(c, before.id);
        const bal = await balanceOf(c, before.id);
        if (bal.dues > 0)
          throw conflict(
            `${before.name} owes ${rupees(bal.dues)}. Collect it, or give a credit, before cancelling.`,
          );
        if (bal.dues < 0)
          throw conflict(
            `${before.name} has paid ${rupees(-bal.dues)} in advance. Refund the advance before cancelling.`,
          );
        let refund = 0;
        let keep = 0;
        if (bal.deposit > 0) {
          if (!allowed(req, 'money.adjust'))
            throw new AppError(
              403,
              'NOT_ALLOWED',
              `A deposit of ${rupees(bal.deposit)} is held. Only the owner or manager can cancel and refund or keep it.`,
            );
          if (b.deposit_refund === undefined)
            throw fieldError(
              400,
              'deposit_refund',
              `Say how much of the ${rupees(bal.deposit)} deposit to refund (₹0 keeps it all)`,
            );
          if (b.deposit_refund > bal.deposit)
            throw fieldError(
              400,
              'deposit_refund',
              `The deposit held is ${rupees(bal.deposit)}; refund up to that`,
            );
          refund = b.deposit_refund;
          keep = bal.deposit - refund;
          const today = todayIndia();
          if (refund > 0) {
            const reference = checkModeReference(b.refund_mode, b.refund_reference, {
              modeField: 'refund_mode',
              refField: 'refund_reference',
            });
            await addEntries(c, req.user, p, before.id, [
              {
                bucket: 'deposit',
                kind: 'deprefund',
                amount: -refund,
                entry_date: today,
                mode: b.refund_mode,
                reference,
                note: 'Booking cancelled: deposit refunded',
              },
            ]);
          }
          if (keep > 0) {
            const note = 'Booking cancelled: kept from the deposit as a cancellation charge';
            await addEntries(c, req.user, p, before.id, [
              {
                bucket: 'dues',
                kind: 'charge',
                amount: keep,
                entry_date: today,
                note: 'Cancellation charge',
              },
              { bucket: 'deposit', kind: 'depadj', amount: -keep, entry_date: today, note },
              { bucket: 'dues', kind: 'depadj', amount: -keep, entry_date: today, note },
            ]);
          }
        }
        await c.query('UPDATE bed_stays SET voided = true WHERE tenant_id = $1 AND NOT voided', [before.id]);
        const { rows } = await c.query(
          `UPDATE tenants SET status = 'cancelled', cancel_reason = $2, version = version + 1, updated_at = now()
            WHERE id = $1 RETURNING *`,
          [before.id, b.reason],
        );
        await audit(c, req, 'tenant.cancel', {
          propertyId: p.id,
          detail: {
            tenant_id: before.id,
            name: before.name,
            reason: b.reason,
            deposit_refund: refund,
            deposit_kept: keep,
          },
        });
        return tenantDetail(c, rows[0]);
      });
      res.json(t);
    },
  );

  // ── ID photos ─────────────────────────────────────────────────────────
  r.post(
    '/tenants/:tenantId/files/:kind',
    requirePermission('tenant.manage'),
    express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: MAX_IMAGE_BYTES }),
    async (req, res) => {
      const kind = req.params.kind;
      if (!['id_front', 'id_back'].includes(kind)) throw notFound('Photo type');
      const p = await pg(pool, req);
      const tenant = await loadTenant(pool, p.id, req.params.tenantId);
      let bytes = Buffer.isBuffer(req.body) ? req.body : null;
      const type = detectImageType(bytes);
      if (!type) throw badRequest('This file is not a photo. Upload a JPEG, PNG or WebP picture.');
      if (type !== req.get('content-type')?.split(';')[0].trim())
        throw badRequest('The photo type doesn’t match its contents. Try taking the photo again.');
      if (type === 'image/jpeg') bytes = stripJpegMetadata(bytes);
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      const key = `${p.account_id}/${p.id}/${tenant.id}/${kind}-${randomUUID()}`;
      const stored = await storage.put(key, bytes, type);
      const file = await withTransaction(pool, async (c) => {
        await c.query('SELECT id FROM tenants WHERE id = $1 FOR UPDATE', [tenant.id]);
        await c.query(
          'UPDATE tenant_files SET archived = true WHERE tenant_id = $1 AND kind = $2 AND NOT archived',
          [tenant.id, kind],
        );
        const { rows } = await c.query(
          `INSERT INTO tenant_files (property_id, tenant_id, kind, content_type, size_bytes, sha256, storage,
                                     storage_key, data, uploaded_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           RETURNING id, kind, content_type, size_bytes, created_at`,
          [
            p.id,
            tenant.id,
            kind,
            type,
            bytes.length,
            sha256,
            stored.storage,
            stored.storage_key,
            stored.data,
            req.user.id,
          ],
        );
        await audit(c, req, 'tenant.file_upload', {
          propertyId: p.id,
          detail: { tenant_id: tenant.id, kind, size_bytes: bytes.length },
        });
        return rows[0];
      });
      res.status(201).json(file);
    },
  );

  r.get('/tenants/:tenantId/files/:fileId', requirePermission('tenant.kyc'), async (req, res) => {
    const p = await pg(pool, req);
    const tenant = await loadTenant(pool, p.id, req.params.tenantId);
    const { rows } = await pool.query('SELECT * FROM tenant_files WHERE id = $1 AND tenant_id = $2', [
      parseId(req.params.fileId, 'Photo'),
      tenant.id,
    ]);
    if (!rows[0]) throw notFound('Photo');
    const bytes = await storage.get(rows[0]);
    await audit(pool, req, 'tenant.file_view', {
      propertyId: p.id,
      detail: { tenant_id: tenant.id, file_id: rows[0].id, kind: rows[0].kind },
    });
    res.set({
      'Content-Type': rows[0].content_type,
      'Content-Length': String(bytes.length),
      'Cache-Control': 'private, no-store',
      'Content-Disposition': 'inline',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(bytes);
  });

  return r;
}
