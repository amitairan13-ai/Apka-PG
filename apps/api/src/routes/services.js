// Settings → Services (once per PG) and a tenant's exceptions. Bills are never changed here: a
// change counts from the next bill made. Every change is in the activity log.
import express from 'express';
import { z } from 'zod';
import { audit } from '../audit.js';
import { withTransaction } from '../db/tx.js';
import { AppError, badRequest, conflict, notFound } from '../http/errors.js';
import { validate } from '../http/validate.js';
import { loadProperty, parseId, requirePermission } from '../auth/middleware.js';
import { paise, text } from '../schemas.js';
import { loadServices, MAX_CUSTOM, MAX_SERVICE, monthlyAmount, roomElectricity } from '../services.js';

const fieldError = (field, message, status = 400) =>
  new AppError(status, status === 409 ? 'CONFLICT' : 'VALIDATION', message, {
    fields: [{ field: `body.${field}`, message }],
  });

const amountField = paise('Amount', MAX_SERVICE);
const modeField = z.enum(['off', 'included', 'charged', 'meter'], { error: 'Choose how this service works' });

const editBody = z
  .object({
    mode: modeField,
    amount: amountField.optional(),
    name: text('Name', 40).optional(),
    version: z.number({ error: 'Reload and try again' }).int().min(1),
  })
  .strict();
const customBody = z
  .object({
    name: text('Name', 40),
    mode: z.enum(['included', 'charged'], { error: 'Choose included or charged' }),
    amount: amountField.optional(),
  })
  .strict();
const exceptionBody = z
  .object({
    mode: z.enum(['none', 'amount'], { error: 'Choose “doesn’t take it” or “a different amount”' }),
    amount: amountField.optional(),
    reason: z.string().trim().max(200, 'Reason: at most 200 characters').default(''),
  })
  .strict();

/** A service as screens show it, with how many tenants have their own amount. */
const publicService = (s, exceptions = 0) => ({
  id: s.id,
  key: s.key,
  name: s.name,
  mode: s.mode,
  amount: Number(s.amount),
  stopped: Boolean(s.stopped_at),
  version: s.version,
  exceptions,
});

/** Checks mode + amount for a service; returns the amount to save. */
function checkMode(service, mode, amount) {
  if (service.key === 'electricity') {
    if (mode === 'off')
      throw fieldError('mode', 'Electricity can’t be “not offered”: choose included in rent');
  } else if (mode === 'meter') throw fieldError('mode', 'Only electricity can be by meter');
  if (service.key === 'custom' && mode === 'off')
    throw fieldError('mode', 'To take a service of your own away, use “Stop this service”');
  if (mode === 'charged') {
    if (!amount) throw fieldError('amount', 'Enter the amount a month, like 1500');
    return amount;
  }
  return 0;
}

/** A tenant's services: the PG's, with their exception if they have one. */
export async function tenantServices(db, t) {
  const services = (await loadServices(db, t.property_id)).filter((s) => s.mode !== 'off');
  const { rows } = await db.query(
    `SELECT x.id, x.service_id, x.mode, x.amount, x.reason, x.created_at, u.name AS created_by_name
       FROM tenant_service_exceptions x LEFT JOIN users u ON u.id = x.created_by
      WHERE x.tenant_id = $1 AND x.ended_at IS NULL`,
    [t.id],
  );
  const mine = new Map(rows.map((x) => [x.service_id, { ...x, amount: Number(x.amount) }]));
  return services.map((s) => {
    const x = mine.get(s.id) || null;
    return {
      ...publicService(s),
      exception: x,
      // What they pay a month (electricity: only for fixed-per-bed rooms; meter rooms share the reading).
      monthly: s.key === 'electricity' ? null : monthlyAmount(s, x),
    };
  });
}

export function serviceRoutes({ pool }) {
  const r = express.Router({ mergeParams: true });
  const pg = (db, req) => loadProperty(db, req.user, req.params.propertyId);

  async function loadService(c, propertyId, id, { lock = false } = {}) {
    const { rows } = await c.query(
      `SELECT * FROM property_services WHERE id = $1 AND property_id = $2${lock ? ' FOR UPDATE' : ''}`,
      [parseId(id, 'Service'), propertyId],
    );
    if (!rows[0]) throw notFound('Service');
    return { ...rows[0], amount: Number(rows[0].amount) };
  }

  async function exceptionCounts(db, propertyId) {
    const { rows } = await db.query(
      `SELECT x.service_id, count(*)::int AS n FROM tenant_service_exceptions x
         JOIN tenants t ON t.id = x.tenant_id
        WHERE x.property_id = $1 AND x.ended_at IS NULL AND t.status = 'active'
        GROUP BY x.service_id`,
      [propertyId],
    );
    return new Map(rows.map((x) => [x.service_id, x.n]));
  }

  // Current tenants with their own amount for a service: listed when a change would hit them.
  async function withException(c, serviceId) {
    const { rows } = await c.query(
      `SELECT t.name FROM tenant_service_exceptions x JOIN tenants t ON t.id = x.tenant_id
        WHERE x.service_id = $1 AND x.ended_at IS NULL AND t.status = 'active' ORDER BY lower(t.name)`,
      [serviceId],
    );
    return rows.map((x) => x.name);
  }

  r.get('/services', requirePermission('property.view'), async (req, res) => {
    const p = await pg(pool, req);
    const [services, counts] = [await loadServices(pool, p.id), await exceptionCounts(pool, p.id)];
    const { rows } = await pool.query(
      `SELECT count(*) FILTER (WHERE elec_own)::int AS own, count(*)::int AS rooms
         FROM rooms WHERE property_id = $1 AND NOT archived`,
      [p.id],
    );
    res.json({
      services: services.map((s) => publicService(s, counts.get(s.id) || 0)),
      rooms_with_own_electricity: rows[0].own,
      rooms: rows[0].rooms,
    });
  });

  // Change one service for the whole PG. Counts from the next bill; bills made stay as they are.
  r.patch(
    '/services/:serviceId',
    requirePermission('property.edit'),
    validate({ body: editBody }),
    async (req, res) => {
      const b = req.valid.body;
      const out = await withTransaction(pool, async (c) => {
        const p = await pg(c, req);
        const before = await loadService(c, p.id, req.params.serviceId, { lock: true });
        if (before.stopped_at) throw conflict('This service was stopped. Add it again as a new one.');
        if (before.version !== b.version)
          throw new AppError(409, 'STALE', 'Someone changed this service meanwhile. Reload and try again.');
        const amount = checkMode(before, b.mode, b.amount);
        const name = before.key === 'custom' && b.name ? b.name : before.name;
        // Not offered any more: not while current tenants have their own amount for it (5.4).
        if (b.mode === 'off' && before.mode !== 'off') {
          const names = await withException(c, before.id);
          if (names.length)
            throw new AppError(
              409,
              'PENDING',
              `${names.length === 1 ? '1 tenant has' : `${names.length} tenants have`} their own amount for ${before.name}: ${names.slice(0, 10).join(', ')}${names.length > 10 ? '…' : ''}. Put them back on the PG price first.`,
              { names },
            );
        }
        const { rows } = await c.query(
          `UPDATE property_services SET mode = $2, amount = $3, name = $4, version = version + 1,
                  updated_by = $5, updated_at = now()
            WHERE id = $1 RETURNING *`,
          [before.id, b.mode, amount, name, req.user.id],
        );
        const after = { ...rows[0], amount: Number(rows[0].amount) };
        let roomsChanged = 0;
        if (after.key === 'electricity') {
          // Rooms that follow the PG take the new setting; rooms with their own keep it.
          const e = roomElectricity(after);
          const upd = await c.query(
            `UPDATE rooms SET elec_mode = $2, elec_fixed_per_bed = $3, version = version + 1, updated_at = now()
              WHERE property_id = $1 AND NOT elec_own
                AND (elec_mode, coalesce(elec_fixed_per_bed, -1)) IS DISTINCT FROM ($2::text, coalesce($3::bigint, -1))`,
            [p.id, e.elec_mode, e.elec_fixed_per_bed],
          );
          roomsChanged = upd.rowCount;
        }
        await audit(c, req, 'service.edit', {
          propertyId: p.id,
          detail: {
            service_id: after.id,
            service: after.name,
            from: { mode: before.mode, amount: before.amount, name: before.name },
            to: { mode: after.mode, amount: after.amount, name: after.name },
            ...(after.key === 'electricity' ? { rooms_changed: roomsChanged } : {}),
          },
        });
        return publicService(after, (await exceptionCounts(c, p.id)).get(after.id) || 0);
      });
      res.json(out);
    },
  );

  // A service of the PG's own (housekeeping, gym…).
  r.post(
    '/services',
    requirePermission('property.edit'),
    validate({ body: customBody }),
    async (req, res) => {
      const b = req.valid.body;
      try {
        const out = await withTransaction(pool, async (c) => {
          const p = await pg(c, req);
          await c.query('SELECT id FROM properties WHERE id = $1 FOR UPDATE', [p.id]);
          const { rows: n } = await c.query(
            "SELECT count(*)::int AS n, coalesce(max(sort), 10)::int AS last FROM property_services WHERE property_id = $1 AND key = 'custom' AND stopped_at IS NULL",
            [p.id],
          );
          if (n[0].n >= MAX_CUSTOM) throw badRequest(`Up to ${MAX_CUSTOM} services of your own`);
          const builtin = ['food', 'laundry', 'parking', 'wi-fi', 'wifi', 'electricity'];
          if (builtin.includes(b.name.toLowerCase()))
            throw fieldError('name', `${b.name} is already in the list above`, 409);
          const amount = checkMode({ key: 'custom' }, b.mode, b.amount);
          const { rows } = await c.query(
            `INSERT INTO property_services (account_id, property_id, key, name, mode, amount, sort, updated_by)
           VALUES ($1, $2, 'custom', $3, $4, $5, $6, $7) RETURNING *`,
            [p.account_id, p.id, b.name, b.mode, amount, Math.max(n[0].last, 10) + 1, req.user.id],
          );
          await audit(c, req, 'service.add', {
            propertyId: p.id,
            detail: { service_id: rows[0].id, service: b.name, mode: b.mode, amount },
          });
          return publicService(rows[0]);
        });
        res.status(201).json(out);
      } catch (err) {
        if (err.code === '23505') throw fieldError('name', 'You already have a service with this name', 409);
        throw err;
      }
    },
  );

  // Stop a service of the PG's own: from the next bill. Kept for history, never deleted.
  r.post('/services/:serviceId/stop', requirePermission('property.edit'), async (req, res) => {
    const out = await withTransaction(pool, async (c) => {
      const p = await pg(c, req);
      const s = await loadService(c, p.id, req.params.serviceId, { lock: true });
      if (s.key !== 'custom')
        throw badRequest('Food, laundry, parking and Wi-Fi can’t be removed: choose “not offered”');
      if (s.stopped_at) return publicService(s);
      const names = await withException(c, s.id);
      if (names.length)
        throw new AppError(
          409,
          'PENDING',
          `${names.length === 1 ? '1 tenant has' : `${names.length} tenants have`} their own amount for ${s.name}: ${names.slice(0, 10).join(', ')}. Put them back on the PG price first.`,
          { names },
        );
      const { rows } = await c.query(
        `UPDATE property_services SET stopped_at = now(), version = version + 1, updated_by = $2, updated_at = now()
          WHERE id = $1 RETURNING *`,
        [s.id, req.user.id],
      );
      await audit(c, req, 'service.stop', {
        propertyId: p.id,
        detail: { service_id: s.id, service: s.name },
      });
      return publicService(rows[0]);
    });
    res.json(out);
  });

  // ── A tenant's exception ──────────────────────────────────────────────
  // Same right as giving a discount: it changes what the tenant pays.
  async function tenantAndService(c, req, { lock = true } = {}) {
    const p = await pg(c, req);
    const { rows } = await c.query(
      `SELECT * FROM tenants WHERE id = $1 AND property_id = $2${lock ? ' FOR UPDATE' : ''}`,
      [parseId(req.params.tenantId, 'Tenant'), p.id],
    );
    if (!rows[0]) throw notFound('Tenant');
    const s = await loadService(c, p.id, req.params.serviceId);
    return { p, t: rows[0], s };
  }

  const endException = (c, req, x) =>
    c.query('UPDATE tenant_service_exceptions SET ended_at = now(), ended_by = $2 WHERE id = $1', [
      x.id,
      req.user.id,
    ]);

  r.put(
    '/tenants/:tenantId/services/:serviceId',
    requirePermission('tenant.rent'),
    validate({ body: exceptionBody }),
    async (req, res) => {
      const b = req.valid.body;
      const out = await withTransaction(pool, async (c) => {
        const { p, t, s } = await tenantAndService(c, req);
        if (t.status === 'cancelled') throw conflict('This booking was cancelled');
        if (s.mode === 'off' || s.stopped_at)
          throw conflict(`${s.name} is not offered in this PG. Turn it on in Settings → Services first.`);
        if (s.key === 'electricity' && s.mode !== 'charged')
          throw conflict(
            s.mode === 'meter'
              ? 'Meter electricity is shared by the reading among everyone in the room, so it has no per-tenant amount.'
              : 'Electricity is included in rent in this PG, so there is nothing to change per tenant.',
          );
        if (b.mode === 'amount' && !b.amount)
          throw fieldError('amount', 'Enter the amount a month, like 1500');
        const amount = b.mode === 'amount' ? b.amount : 0;
        const { rows: old } = await c.query(
          'SELECT * FROM tenant_service_exceptions WHERE tenant_id = $1 AND service_id = $2 AND ended_at IS NULL',
          [t.id, s.id],
        );
        const prev = old[0] ? { mode: old[0].mode, amount: Number(old[0].amount) } : null;
        if (prev && prev.mode === b.mode && prev.amount === amount && old[0].reason === b.reason)
          return { changed: false };
        if (old[0]) await endException(c, req, old[0]);
        await c.query(
          `INSERT INTO tenant_service_exceptions (account_id, property_id, tenant_id, service_id, mode, amount, reason, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [p.account_id, p.id, t.id, s.id, b.mode, amount, b.reason, req.user.id],
        );
        await audit(c, req, 'tenant.service_exception', {
          propertyId: p.id,
          detail: {
            tenant_id: t.id,
            name: t.name,
            service: s.name,
            from: prev ?? 'pg',
            to: { mode: b.mode, amount },
            reason: b.reason,
          },
        });
        return { changed: true };
      });
      const { rows } = await pool.query('SELECT * FROM tenants WHERE id = $1', [req.params.tenantId]);
      res.json({ ...out, services: await tenantServices(pool, rows[0]) });
    },
  );

  // Back on the PG price.
  r.delete('/tenants/:tenantId/services/:serviceId', requirePermission('tenant.rent'), async (req, res) => {
    await withTransaction(pool, async (c) => {
      const { p, t, s } = await tenantAndService(c, req);
      const { rows } = await c.query(
        'SELECT * FROM tenant_service_exceptions WHERE tenant_id = $1 AND service_id = $2 AND ended_at IS NULL',
        [t.id, s.id],
      );
      if (!rows[0]) return;
      await endException(c, req, rows[0]);
      await audit(c, req, 'tenant.service_exception', {
        propertyId: p.id,
        detail: {
          tenant_id: t.id,
          name: t.name,
          service: s.name,
          from: { mode: rows[0].mode, amount: Number(rows[0].amount) },
          to: 'pg',
        },
      });
    });
    const { rows } = await pool.query('SELECT * FROM tenants WHERE id = $1', [req.params.tenantId]);
    res.json({ services: await tenantServices(pool, rows[0]) });
  });

  return r;
}
