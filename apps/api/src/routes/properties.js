// PGs of an account. Everyone sees the PGs they may open; only the owner adds or edits.
import express from 'express';
import { z } from 'zod';
import { PG_FACILITIES, pickList, sameList } from '../amenities.js';
import { audit } from '../audit.js';
import { addMonths, todayIndia } from '../dates.js';
import { withTransaction } from '../db/tx.js';
import { badRequest, conflict } from '../http/errors.js';
import { validate } from '../http/validate.js';
import { listProperties, loadProperty, requirePermission } from '../auth/middleware.js';
import { gstinOrEmpty, optionalText, paise, phoneOrEmpty, text, upiOrEmpty } from '../schemas.js';
import { publicProperty } from './auth.js';

export const MAX_PROPERTIES = 50;

const fields = {
  name: text('PG name', 120),
  address: optionalText('Address', 300),
  city: optionalText('City', 60),
  phone: phoneOrEmpty,
  gstin: gstinOrEmpty,
  upi_id: upiOrEmpty,
};
const whole = (label, min, max) =>
  z
    .number({ error: `${label}: enter a number` })
    .int(`${label}: enter a whole number`)
    .min(min, `${label} must be ${min} to ${max}`)
    .max(max, `${label} must be ${min} to ${max}`);
const createBody = z.object(fields);
const editBody = z.object({
  ...fields,
  name: fields.name.optional(),
  default_notice_days: whole('Notice period', 0, 180).optional(),
  default_agreement_months: whole('Agreement length', 1, 60).optional(),
  default_lock_in_months: whole('Lock-in', 0, 60).optional(),
  receipt_code: z
    .string()
    .max(20, 'Receipt code: 2 to 5 letters, like OSP')
    .transform((v) => v.replace(/\s+/g, '').toUpperCase())
    .pipe(z.string().regex(/^[A-Z]{2,5}$/, 'Receipt code: 2 to 5 letters, like OSP'))
    .optional(),
  billing_cycle: z.enum(['calendar', 'anniversary'], { error: 'Choose a billing cycle' }).optional(),
  due_day: whole('Due day', 1, 28).optional(),
  grace_days: whole('Grace days', 0, 60).optional(),
  late_fee: paise('Late fee', 5_000_000).optional(),
  unit_rate: paise('Electricity rate', 10_000).optional(),
  gst_pct: z
    .union(
      [0, 5, 12, 18, 28].map((n) => z.literal(n)),
      { error: 'GST is 0, 5, 12, 18 or 28%' },
    )
    .optional(),
  facilities: pickList(PG_FACILITIES, 'facilities').optional(),
  facilities_note: optionalText('Other facilities', 300),
  first_bill_month: z
    .string()
    .regex(/^[0-9]{4}-(0[1-9]|1[0-2])$/, 'Choose a month')
    .refine((m) => m >= '2000-01', 'Choose a month')
    .optional(),
});

const nameTaken = () => {
  const message = 'You already have a PG with this name';
  return conflict(message, { fields: [{ field: 'body.name', message }] });
};

export function propertyRoutes({ pool }) {
  const r = express.Router();

  r.get('/', requirePermission('property.view'), async (req, res) => {
    res.json((await listProperties(pool, req.user)).map(publicProperty));
  });

  r.get('/:id', requirePermission('property.view'), async (req, res) => {
    res.json(publicProperty(await loadProperty(pool, req.user, req.params.id)));
  });

  r.post('/', requirePermission('property.create'), validate({ body: createBody }), async (req, res) => {
    const b = req.valid.body;
    try {
      const p = await withTransaction(pool, async (c) => {
        // Lock the account row so two "add PG" taps can't both slip under the limit.
        await c.query('SELECT id FROM accounts WHERE id = $1 FOR UPDATE', [req.user.accountId]);
        const n = await c.query('SELECT count(*)::int AS n FROM properties WHERE account_id = $1', [
          req.user.accountId,
        ]);
        if (n.rows[0].n >= MAX_PROPERTIES) throw badRequest(`You can have up to ${MAX_PROPERTIES} PGs`);
        const { rows } = await c.query(
          `INSERT INTO properties (account_id, name, address, city, phone, gstin, upi_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
          [
            req.user.accountId,
            b.name,
            b.address ?? '',
            b.city ?? '',
            b.phone ?? null,
            b.gstin ?? null,
            b.upi_id ?? null,
          ],
        );
        await audit(c, req, 'property.create', { propertyId: rows[0].id, detail: { name: b.name } });
        return rows[0];
      });
      res.status(201).json(publicProperty(p));
    } catch (err) {
      if (err.code === '23505') throw nameTaken();
      throw err;
    }
  });

  r.patch('/:id', requirePermission('property.edit'), validate({ body: editBody }), async (req, res) => {
    const b = req.valid.body;
    const changes = Object.fromEntries(Object.entries(b).filter(([, v]) => v !== undefined));
    if (!Object.keys(changes).length) throw badRequest('Nothing to change');
    const nextMonth = addMonths(`${todayIndia().slice(0, 7)}-01`, 1).slice(0, 7);
    if (changes.first_bill_month && changes.first_bill_month > nextMonth) {
      const message = 'Choose this month, next month or an earlier one';
      throw badRequest(message, { fields: [{ field: 'body.first_bill_month', message }] });
    }
    try {
      const p = await withTransaction(pool, async (c) => {
        const before = await loadProperty(c, req.user, req.params.id);
        const cols = Object.keys(changes);
        const values = cols.map((k) =>
          changes[k] === null && ['address', 'city', 'facilities_note'].includes(k) ? '' : changes[k],
        );
        const set = cols.map((k, i) => `${k} = $${i + 2}`).join(', ');
        const { rows } = await c.query(
          `UPDATE properties SET ${set}, updated_at = now() WHERE id = $1 RETURNING *`,
          [before.id, ...values],
        );
        const diff = {};
        for (const k of cols)
          if (Array.isArray(before[k]) ? !sameList(before[k], rows[0][k]) : before[k] !== rows[0][k])
            diff[k] = { from: before[k], to: rows[0][k] };
        if (Object.keys(diff).length)
          await audit(c, req, 'property.edit', { propertyId: before.id, detail: diff });
        return rows[0];
      });
      res.json(publicProperty(p));
    } catch (err) {
      if (err.code === '23505') throw nameTaken();
      if (err.constraint === 'properties_cycle_locked') {
        const message = 'The billing cycle can’t change after the first bill';
        throw conflict(message, { fields: [{ field: 'body.billing_cycle', message }] });
      }
      throw err;
    }
  });

  return r;
}
