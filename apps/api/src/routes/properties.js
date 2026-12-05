// PGs of an account. Everyone sees the PGs they may open; only the owner adds or edits.
import express from 'express';
import { z } from 'zod';
import { audit } from '../audit.js';
import { withTransaction } from '../db/tx.js';
import { badRequest, conflict } from '../http/errors.js';
import { validate } from '../http/validate.js';
import { listProperties, loadProperty, requirePermission } from '../auth/middleware.js';
import { gstinOrEmpty, optionalText, phoneOrEmpty, text, upiOrEmpty } from '../schemas.js';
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
    try {
      const p = await withTransaction(pool, async (c) => {
        const before = await loadProperty(c, req.user, req.params.id);
        const cols = Object.keys(changes);
        const values = cols.map((k) =>
          changes[k] === null && ['address', 'city'].includes(k) ? '' : changes[k],
        );
        const set = cols.map((k, i) => `${k} = $${i + 2}`).join(', ');
        const { rows } = await c.query(
          `UPDATE properties SET ${set}, updated_at = now() WHERE id = $1 RETURNING *`,
          [before.id, ...values],
        );
        const diff = {};
        for (const k of cols) if (before[k] !== rows[0][k]) diff[k] = { from: before[k], to: rows[0][k] };
        if (Object.keys(diff).length)
          await audit(c, req, 'property.edit', { propertyId: before.id, detail: diff });
        return rows[0];
      });
      res.json(publicProperty(p));
    } catch (err) {
      if (err.code === '23505') throw nameTaken();
      throw err;
    }
  });

  return r;
}
