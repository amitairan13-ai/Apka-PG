// Settings → Services (once per PG, brief Part 5, 5.2a) and a tenant's exceptions and choices.
// Bills are never changed here: a change counts from a month not billed yet, and months already
// billed keep what they had. Every change is in the activity log (who, when, old → new).
import express from 'express';
import { z } from 'zod';
import { audit } from '../audit.js';
import { monthOf } from '../dates.js';
import { withTransaction } from '../db/tx.js';
import { AppError, badRequest, conflict, notFound } from '../http/errors.js';
import { validate } from '../http/validate.js';
import { loadProperty, parseId, requirePermission } from '../auth/middleware.js';
import { paise, text } from '../schemas.js';
import {
  BUILTIN_NAMES,
  firstOpenMonth,
  loadExceptions,
  loadServices,
  MAX_CUSTOM,
  MAX_SERVICE,
  monthLabel,
  prevMonth,
  roomElectricity,
  tenantCharge,
  tenantOpenMonth,
  thisMonth,
} from '../services.js';

const fieldError = (field, message, status = 400) =>
  new AppError(status, status === 409 ? 'CONFLICT' : 'VALIDATION', message, {
    fields: [{ field: `body.${field}`, message }],
  });

const amountField = paise('Amount', MAX_SERVICE);
const month = z
  .string({ error: 'Choose a month' })
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Choose a month, like 2027-01');
const reasonField = z.string().trim().max(200, 'Reason: at most 200 characters');
const planField = z
  .array(
    z
      .object({
        code: z
          .string()
          .trim()
          .regex(/^[a-z0-9-]{1,20}$/, 'Plan code: small letters, numbers, dashes')
          .optional(),
        name: text('Plan name', 30),
        amount: amountField,
      })
      .strict(),
  )
  .max(5, 'Up to 5 plans');

const settingBody = {
  mode: z.enum(['off', 'included', 'charged', 'optin', 'meter'], { error: 'Choose how this service works' }),
  amount: amountField.optional(),
  plans: planField.optional(),
  default_plan: z.string().trim().max(30).optional(),
  default_opt_in: z.boolean({ error: 'Choose yes or no' }).optional(),
  from_month: month.optional(),
};
const editBody = z
  .object({
    ...settingBody,
    name: text('Name', 40).optional(),
    version: z.number({ error: 'Reload and try again' }).int().min(1),
  })
  .strict();
const previewBody = z.object(settingBody).strict();
const customBody = z
  .object({
    name: text('Name', 40),
    mode: z.enum(['included', 'charged', 'optin'], { error: 'Choose included or charged' }),
    amount: amountField.optional(),
    default_opt_in: z.boolean().optional(),
  })
  .strict();
const exceptionBody = z
  .object({
    mode: z.enum(['none', 'amount', 'optin', 'plan'], {
      error: 'Choose “doesn’t take it” or “a different amount”',
    }),
    amount: amountField.optional(),
    plan: z.string().trim().max(30).optional(),
    reason: reasonField.default(''),
    from_month: month.optional(),
  })
  .strict();
const backQuery = z.object({ from_month: month.optional() }).strict();
const choicesBody = z
  .object({
    tenant_ids: z
      .array(z.uuid({ error: 'Pick tenants from the list' }), { error: 'Pick at least one tenant' })
      .min(1, 'Pick at least one tenant')
      .max(500, 'At most 500 tenants at a time'),
    take: z.boolean({ error: 'Choose on or off' }),
    from_month: month.optional(),
  })
  .strict();

const rs = (p) => `₹${(p / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const MODE_WORDS = {
  off: 'not offered',
  included: 'included in rent',
  charged: 'charged to everyone',
  optin: 'charged, tenant chooses',
  meter: 'by sub-meter',
};
const isCharged = (mode) => mode === 'charged' || mode === 'optin';

/** A setting as screens show it. */
const setting = (s) => ({
  mode: s.mode,
  amount: Number(s.amount),
  plans: s.plans || [],
  default_plan: s.default_plan ?? null,
  default_opt_in: s.default_opt_in ?? true,
});

/** Whether a charged service has its rate (every plan's, if it has plans). */
const rateSet = (s) =>
  !isCharged(s.mode) || (s.plans?.length ? s.plans.every((p) => p.amount > 0) : Number(s.amount) > 0);

/** A service as screens show it, with how many current tenants differ and (tenant chooses) take it. */
const publicService = (s, counts = {}) => ({
  id: s.id,
  key: s.key,
  name: s.name,
  ...setting(s),
  rate_set: rateSet(s),
  stopped: Boolean(s.stopped_at),
  version: s.version,
  from_month: s.from_month ?? null,
  upcoming: (s.upcoming || []).map((x) => ({
    id: x.id,
    from_month: x.from_month,
    ...setting(x),
    rate_set: rateSet(x),
  })),
  exceptions: counts.exceptions || 0,
  takers: counts.takers ?? null,
});

/** Turns plans as typed into stored plans (codes from names), checking the default. */
function cleanPlans(plans, defaultPlan) {
  if (!plans?.length) return { plans: [], default_plan: null };
  const out = [];
  for (const p of plans) {
    const code =
      p.code ||
      p.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 20) ||
      `plan-${out.length + 1}`;
    if (out.some((x) => x.code === code || x.name.toLowerCase() === p.name.toLowerCase()))
      throw fieldError('plans', `Two plans are called “${p.name}”`);
    out.push({ code, name: p.name, amount: p.amount });
  }
  const want = (defaultPlan || out[0].code).toLowerCase();
  const def = out.find((x) => x.code === want || x.name.toLowerCase() === want);
  if (!def) throw fieldError('default_plan', 'Choose which plan new tenants get');
  return { plans: out, default_plan: def.code };
}

/** Checks a new setting for a service; returns the setting to save. */
function checkSetting(service, b) {
  const { mode } = b;
  if (service.key === 'electricity') {
    if (mode === 'off')
      throw fieldError('mode', 'Electricity can’t be “not offered”: choose included in rent');
    if (mode === 'optin') throw fieldError('mode', 'Electricity can’t be left to each tenant');
    if (b.from_month)
      throw fieldError('from_month', 'Electricity changes count from the next bill made (rooms carry it)');
    if (mode === 'charged' && !b.amount)
      throw fieldError('amount', 'Enter the amount per bed a month, like 500');
  } else if (mode === 'meter') throw fieldError('mode', 'Only electricity can be by meter');
  if (service.key === 'custom' && mode === 'off')
    throw fieldError('mode', 'To take a service of your own away, use “Stop this service”');
  if (b.plans?.length && service.key !== 'food') throw fieldError('plans', 'Only food has plans');
  const plans = isCharged(mode) ? cleanPlans(b.plans, b.default_plan) : { plans: [], default_plan: null };
  // No rate yet is fine (5.2a: rates later in Settings); bills wait until it is set.
  let amount = 0;
  if (isCharged(mode))
    amount = plans.plans.length
      ? plans.plans.find((p) => p.code === plans.default_plan).amount
      : (b.amount ?? 0);
  return {
    mode,
    amount,
    ...plans,
    default_opt_in: mode === 'optin' ? (b.default_opt_in ?? service.default_opt_in ?? true) : true,
  };
}

const sameSetting = (a, b) =>
  a.mode === b.mode &&
  Number(a.amount) === Number(b.amount) &&
  JSON.stringify(a.plans || []) === JSON.stringify(b.plans || []) &&
  (a.default_plan ?? null) === (b.default_plan ?? null) &&
  (a.mode !== 'optin' || a.default_opt_in === b.default_opt_in);

/** Plain words for a setting: "charged to everyone, ₹1,500 a month". */
function describe(s) {
  const base = MODE_WORDS[s.mode];
  if (!isCharged(s.mode)) return base;
  if (s.plans?.length) return `${base}, plans ${s.plans.map((p) => `${p.name} ${rs(p.amount)}`).join(' · ')}`;
  return Number(s.amount) ? `${base}, ${rs(Number(s.amount))} a month` : `${base}, rate not set yet`;
}

const pending = (names, service) =>
  new AppError(
    409,
    'PENDING',
    `${names.length === 1 ? '1 tenant has' : `${names.length} tenants have`} their own amount for ${service}: ${names.slice(0, 10).join(', ')}${names.length > 10 ? '…' : ''}. Put them back on the PG price first.`,
    { names },
  );

/** Is this row an exception (5.2a badge) rather than a tenant's own choice? */
const isException = (service, x) =>
  x && (x.mode === 'amount' || (x.mode === 'none' && service.mode !== 'optin'));

function checkFrom(from, min, who = '') {
  if (min && from < min)
    throw fieldError(
      'from_month',
      `Bills up to ${monthLabel(prevMonth(min))} are already made${who ? ` for ${who}` : ''}. Choose ${monthLabel(min)} or later.`,
    );
}

/** The first month a tenant's change may count from (min: nothing billed yet), and the default. */
async function tenantMonths(c, t, firstBillMonth) {
  const min = await tenantOpenMonth(c, t.id);
  return { min, def: min ?? [monthOf(t.move_in), firstBillMonth].sort().pop() };
}

/** A tenant's services: the PG's, with their exception or choice, now and from later months. */
export async function tenantServices(db, t) {
  const now = thisMonth();
  const services = (await loadServices(db, t.property_id)).filter(
    (s) => s.mode !== 'off' || s.upcoming.some((u) => u.mode !== 'off'),
  );
  const live = (await loadExceptions(db, t.property_id, { tenantIds: [t.id] })).get(t.id) || new Map();
  const { rows: all } = await db.query(
    `SELECT x.*, u.name AS created_by_name FROM tenant_service_exceptions x LEFT JOIN users u ON u.id = x.created_by
      WHERE x.tenant_id = $1 AND x.ended_at IS NULL ORDER BY x.from_month NULLS FIRST`,
    [t.id],
  );
  const byId = new Map(all.map((x) => [x.id, x]));
  const shape = (x) =>
    x && {
      id: x.id,
      mode: x.mode,
      amount: Number(x.amount),
      plan: x.plan_code,
      reason: x.reason,
      from_month: x.from_month,
      to_month: x.to_month,
      created_at: x.created_at,
      created_by_name: byId.get(x.id)?.created_by_name ?? null,
    };
  const { rows: p } = await db.query('SELECT first_bill_month FROM properties WHERE id = $1', [
    t.property_id,
  ]);
  const { def } = await tenantMonths(db, t, p[0].first_bill_month);
  return services.map((s) => {
    const x = live.get(s.id) || null;
    const c = tenantCharge(s, x);
    return {
      ...publicService(s),
      exception: shape(x),
      is_exception: Boolean(isException(s, x)),
      later: all.filter((l) => l.service_id === s.id && l.from_month > now).map(shape),
      take: s.key === 'electricity' ? null : c.take,
      plan: c.plan ?? null,
      why: c.why,
      // What they pay a month (electricity: only for fixed-per-bed rooms; meter rooms share the reading).
      monthly: s.key === 'electricity' ? null : c.amount,
      open_month: def,
    };
  });
}

/**
 * Puts a tenant's exception or choice for one service in place from month `from` (row = null: back
 * on the PG setting). Rows from `from` on are cancelled; a row running past it ends the month
 * before. Nothing is deleted. Returns { changed }.
 */
export async function setTenantService(c, req, { p, t, s, from, row }) {
  const { rows: live } = await c.query(
    `SELECT * FROM tenant_service_exceptions WHERE tenant_id = $1 AND service_id = $2 AND ended_at IS NULL
      ORDER BY from_month NULLS FIRST FOR UPDATE`,
    [t.id, s.id],
  );
  const start = (x) => x.from_month ?? '0000-00';
  const before = live.filter((x) => start(x) <= from && (!x.to_month || x.to_month >= from)).pop() || null;
  const laterRows = live.filter((x) => start(x) > from);
  const same =
    (!before && !row) ||
    (before &&
      row &&
      before.mode === row.mode &&
      Number(before.amount) === (row.amount ?? 0) &&
      (before.plan_code ?? null) === (row.plan_code ?? null) &&
      before.reason === row.reason &&
      !before.to_month);
  if (same && !laterRows.length) return { changed: false };
  for (const x of live) {
    if (start(x) >= from)
      await c.query('UPDATE tenant_service_exceptions SET ended_at = now(), ended_by = $2 WHERE id = $1', [
        x.id,
        req.user.id,
      ]);
    else if (!x.to_month || x.to_month >= from)
      await c.query(
        'UPDATE tenant_service_exceptions SET to_month = $2, to_set_by = $3, to_set_at = now() WHERE id = $1',
        [x.id, prevMonth(from), req.user.id],
      );
  }
  if (row)
    await c.query(
      `INSERT INTO tenant_service_exceptions
         (account_id, property_id, tenant_id, service_id, mode, amount, plan_code, reason, from_month, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        p.account_id,
        p.id,
        t.id,
        s.id,
        row.mode,
        row.amount ?? 0,
        row.plan_code ?? null,
        row.reason,
        from,
        req.user.id,
      ],
    );
  await audit(c, req, 'tenant.service_exception', {
    propertyId: p.id,
    detail: {
      tenant_id: t.id,
      name: t.name,
      service: s.name,
      from_month: from,
      from: before ? { mode: before.mode, amount: Number(before.amount), plan: before.plan_code } : 'pg',
      to: row ? { mode: row.mode, amount: row.amount ?? 0, plan: row.plan_code ?? null } : 'pg',
      reason: row?.reason ?? '',
    },
  });
  return { changed: true };
}

/**
 * A new tenant's answers at move-in (5.2a): for "tenant chooses" services, takes it or not; for
 * food with plans, which plan. choices: [{ service_id, take, plan }]. Unanswered: the PG default.
 */
export async function saveMoveInChoices(c, req, p, t, choices = []) {
  if (!choices.length) return;
  const from = [monthOf(t.move_in), p.first_bill_month].sort().pop();
  const services = await loadServices(c, p.id, { month: from });
  const seen = new Set();
  for (const ch of choices) {
    if (seen.has(ch.service_id)) throw badRequest('Each service once, please');
    seen.add(ch.service_id);
    const s = services.find((x) => x.id === ch.service_id);
    if (!s || s.key === 'electricity' || s.mode === 'off')
      throw badRequest('That service is not offered in this PG. Reload and try again.');
    let row = null;
    if (ch.take === false) {
      if (s.mode !== 'optin') throw badRequest(`Everyone gets ${s.name} here; set an exception instead.`);
      row = { mode: 'none', amount: 0, reason: 'Chosen at move-in' };
    } else if (ch.plan && s.plans.length && ch.plan !== s.default_plan) {
      const plan = s.plans.find((x) => x.code === ch.plan);
      if (!plan) throw badRequest(`Choose one of the ${s.name} plans`);
      row = { mode: 'plan', amount: 0, plan_code: plan.code, reason: 'Chosen at move-in' };
    } else if (s.mode === 'optin') row = { mode: 'optin', amount: 0, reason: 'Chosen at move-in' };
    if (row) await setTenantService(c, req, { p, t, s, from, row });
  }
}

export function serviceRoutes({ pool }) {
  const r = express.Router({ mergeParams: true });
  const pg = (db, req) => loadProperty(db, req.user, req.params.propertyId);

  /** One service as it is in `month` (default: this month). */
  async function loadService(c, propertyId, id, { lock = false, month: m } = {}) {
    const sid = parseId(id, 'Service');
    if (lock)
      await c.query('SELECT id FROM property_services WHERE id = $1 AND property_id = $2 FOR UPDATE', [
        sid,
        propertyId,
      ]);
    const s = (await loadServices(c, propertyId, { stopped: true, month: m })).find((x) => x.id === sid);
    if (!s) throw notFound('Service');
    return s;
  }

  // Current tenants who differ (exceptions) and, where tenants choose, how many take it.
  async function counts(db, propertyId, services) {
    const live = await loadExceptions(db, propertyId);
    const { rows: tenants } = await db.query(
      "SELECT id FROM tenants WHERE property_id = $1 AND status = 'active'",
      [propertyId],
    );
    const out = new Map();
    for (const s of services) {
      const n = { exceptions: 0, takers: s.mode === 'optin' ? 0 : null };
      for (const t of tenants) {
        const x = live.get(t.id)?.get(s.id);
        if (isException(s, x)) n.exceptions++;
        if (s.mode === 'optin' && tenantCharge(s, x).take) n.takers++;
      }
      out.set(s.id, n);
    }
    return out;
  }

  // Current tenants with their own amount for a service from `from` on.
  async function withException(c, serviceId, from) {
    const { rows } = await c.query(
      `SELECT DISTINCT t.name FROM tenant_service_exceptions x JOIN tenants t ON t.id = x.tenant_id
        WHERE x.service_id = $1 AND x.ended_at IS NULL AND x.mode = 'amount' AND t.status = 'active'
          AND (x.to_month IS NULL OR x.to_month >= $2)
        ORDER BY t.name`,
      [serviceId, from],
    );
    return rows.map((x) => x.name);
  }

  r.get('/services', requirePermission('property.view'), async (req, res) => {
    const p = await pg(pool, req);
    const services = await loadServices(pool, p.id);
    const n = await counts(pool, p.id, services);
    const { rows } = await pool.query(
      `SELECT count(*) FILTER (WHERE elec_own)::int AS own, count(*)::int AS rooms
         FROM rooms WHERE property_id = $1 AND NOT archived`,
      [p.id],
    );
    res.json({
      month: thisMonth(),
      first_open_month: await firstOpenMonth(pool, p),
      services: services.map((s) => publicService(s, n.get(s.id))),
      rooms_with_own_electricity: rows[0].own,
      rooms: rows[0].rooms,
    });
  });

  // Tenants with exceptions (5.2a): own amount, not taking it, another plan — now or from later.
  r.get('/services/exceptions', requirePermission('property.view'), async (req, res) => {
    const p = await pg(pool, req);
    const services = new Map((await loadServices(pool, p.id)).map((s) => [s.id, s]));
    const { rows } = await pool.query(
      `SELECT x.*, t.name AS tenant_name FROM tenant_service_exceptions x JOIN tenants t ON t.id = x.tenant_id
        WHERE x.property_id = $1 AND x.ended_at IS NULL AND x.mode IN ('none', 'amount', 'plan')
          AND t.status = 'active' AND (x.to_month IS NULL OR x.to_month >= $2)
        ORDER BY lower(t.name), x.from_month NULLS FIRST`,
      [p.id, thisMonth()],
    );
    const list = rows
      .filter(
        (x) =>
          services.has(x.service_id) && (x.mode === 'plan' || isException(services.get(x.service_id), x)),
      )
      .map((x) => {
        const s = services.get(x.service_id);
        return {
          id: x.id,
          tenant: { id: x.tenant_id, name: x.tenant_name },
          service: { id: s.id, name: s.name },
          mode: x.mode,
          amount: Number(x.amount),
          plan: x.plan_code ? (s.plans.find((pl) => pl.code === x.plan_code)?.name ?? x.plan_code) : null,
          reason: x.reason,
          from_month: x.from_month,
          to_month: x.to_month,
        };
      })
      .sort((a, b) => services.get(a.service.id).sort - services.get(b.service.id).sort);
    res.json({ exceptions: list });
  });

  /**
   * What a change would do (5.2a bulk change): "From January 2027: adds ₹3,000 a month for 87
   * tenants; 4 tenants with exceptions are not changed."
   */
  async function previewChange(c, p, before, next, from) {
    if (before.key === 'electricity') {
      const e = roomElectricity(next);
      const { rows } = await c.query(
        `SELECT count(*) FILTER (WHERE NOT elec_own AND (elec_mode, coalesce(elec_fixed_per_bed, -1))
                  IS DISTINCT FROM ($2::text, coalesce($3::bigint, -1)))::int AS change,
                count(*) FILTER (WHERE elec_own)::int AS own
           FROM rooms WHERE property_id = $1 AND NOT archived`,
        [p.id, e.elec_mode, e.elec_fixed_per_bed],
      );
      const { change, own } = rows[0];
      const rooms = (n) => `${n} room${n === 1 ? '' : 's'}`;
      return {
        from_month: null,
        rooms_changed: change,
        rooms_own: own,
        message:
          (change ? `${rooms(change)} change from the next bill made` : 'No room changes') +
          (own ? `; ${rooms(own)} with their own setting ${own === 1 ? 'is' : 'are'} not changed.` : '.'),
      };
    }
    const at = await loadService(c, p.id, before.id, { month: from });
    const after = { ...at, ...next };
    const live = await loadExceptions(c, p.id, { month: from });
    const { rows: tenants } = await c.query(
      `SELECT id FROM tenants WHERE property_id = $1 AND status = 'active'
          AND (move_out IS NULL OR move_out >= $2::date)`,
      [p.id, `${from}-01`],
    );
    const n = { up: 0, down: 0, added: 0, removed: 0, kept: 0, unpriced: 0, gain: 0, lose: 0 };
    const ups = new Set();
    const downs = new Set();
    for (const t of tenants) {
      const x = live.get(t.id)?.get(before.id);
      const a = tenantCharge(at, x);
      const b = tenantCharge(after, x);
      if (isException(after, x)) n.kept++;
      if (b.take && !a.take) n.gain++;
      if (a.take && !b.take) n.lose++;
      if (b.take && b.unpriced) n.unpriced++;
      if (b.amount > a.amount) {
        n.up++;
        n.added += b.amount - a.amount;
        ups.add(b.amount - a.amount);
      } else if (b.amount < a.amount) {
        n.down++;
        n.removed += a.amount - b.amount;
        downs.add(a.amount - b.amount);
      }
    }
    const who = (k) => `${k} tenant${k === 1 ? '' : 's'}`;
    const parts = [];
    // The same for everyone: per tenant ("adds ₹3,000 a month for 87 tenants"); else the total.
    const sum = (set, total) =>
      set.size === 1 ? `${rs([...set][0])} a month` : `${rs(total)} a month in all`;
    if (n.up) parts.push(`adds ${sum(ups, n.added)} for ${who(n.up)}`);
    if (n.down) parts.push(`takes off ${sum(downs, n.removed)} for ${who(n.down)}`);
    if (!n.up && !n.down && n.gain) parts.push(`${who(n.gain)} get ${before.name} included in rent`);
    if (!n.up && !n.down && n.lose) parts.push(`${who(n.lose)} stop getting ${before.name}`);
    let message = `From ${monthLabel(from)}: ${parts.length ? parts.join(', and ') : 'no tenant’s bill changes'}`;
    if (n.kept) message += `; ${who(n.kept)} with exceptions ${n.kept === 1 ? 'is' : 'are'} not changed`;
    message += '. Bills already made stay as they are.';
    if (n.unpriced) message += ' The rate is not set yet: bills wait until you set it.';
    return {
      from_month: from,
      from_label: monthLabel(from),
      tenants_up: n.up,
      tenants_down: n.down,
      added: n.added,
      removed: n.removed,
      exceptions_kept: n.kept,
      unpriced: n.unpriced,
      message,
    };
  }

  async function plannedChange(c, req, b, { lock }) {
    const p = await pg(c, req);
    const service = await loadService(c, p.id, req.params.serviceId, { lock });
    if (service.stopped_at) throw conflict('This service was stopped. Add it again as a new one.');
    const next = checkSetting(service, b);
    let from = null;
    if (service.key !== 'electricity') {
      const min = await firstOpenMonth(c, p);
      from = b.from_month ?? min;
      checkFrom(from, min);
    }
    return { p, service, next, from };
  }

  r.post(
    '/services/:serviceId/preview',
    requirePermission('property.view'),
    validate({ body: previewBody }),
    async (req, res) => {
      const out = await withTransaction(pool, async (c) => {
        const { p, service, next, from } = await plannedChange(c, req, req.valid.body, { lock: false });
        return previewChange(c, p, service, next, from);
      });
      res.json(out);
    },
  );

  // Change one service for the whole PG, from a month not billed yet. Bills made stay as they are.
  r.patch(
    '/services/:serviceId',
    requirePermission('property.edit'),
    validate({ body: editBody }),
    async (req, res) => {
      const b = req.valid.body;
      const out = await withTransaction(pool, async (c) => {
        const { p, service: before, next, from } = await plannedChange(c, req, b, { lock: true });
        if (before.version !== b.version)
          throw new AppError(409, 'STALE', 'Someone changed this service meanwhile. Reload and try again.');
        const name = before.key === 'custom' && b.name ? b.name : before.name;
        const preview = await previewChange(c, p, before, next, from);

        if (before.key === 'electricity') {
          await c.query(
            `UPDATE property_services SET mode = $2, amount = $3, version = version + 1, updated_by = $4, updated_at = now()
              WHERE id = $1`,
            [before.id, next.mode, next.amount, req.user.id],
          );
          // Rooms that follow the PG take the new setting; rooms with their own keep it.
          const e = roomElectricity(next);
          const upd = await c.query(
            `UPDATE rooms SET elec_mode = $2, elec_fixed_per_bed = $3, version = version + 1, updated_at = now()
              WHERE property_id = $1 AND NOT elec_own
                AND (elec_mode, coalesce(elec_fixed_per_bed, -1)) IS DISTINCT FROM ($2::text, coalesce($3::bigint, -1))`,
            [p.id, e.elec_mode, e.elec_fixed_per_bed],
          );
          await audit(c, req, 'service.edit', {
            propertyId: p.id,
            detail: {
              service_id: before.id,
              service: before.name,
              from: { ...setting(before), words: describe(before) },
              to: { ...setting(next), words: describe(next) },
              rooms_changed: upd.rowCount,
            },
          });
        } else {
          const at = await loadService(c, p.id, before.id, { month: from });
          // Not offered any more: not while current tenants have their own amount for it (5.4).
          if (next.mode === 'off' && at.mode !== 'off') {
            const names = await withException(c, before.id, from);
            if (names.length) throw pending(names, before.name);
          }
          const nameChanged = name !== before.name;
          const settingChanged = !sameSetting(at, next) || at.upcoming.length > 0;
          if (!settingChanged && !nameChanged) return { ...publicService(before), changed: false, preview };
          if (settingChanged) {
            // A change already set for this month or later is replaced (cancelled, kept).
            await c.query(
              `UPDATE property_service_changes SET cancelled_at = now(), cancelled_by = $3
                WHERE service_id = $1 AND from_month >= $2 AND cancelled_at IS NULL`,
              [before.id, from, req.user.id],
            );
            await c.query(
              `INSERT INTO property_service_changes
                 (account_id, property_id, service_id, from_month, mode, amount, plans, default_plan, default_opt_in, created_by)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
              [
                p.account_id,
                p.id,
                before.id,
                from,
                next.mode,
                next.amount,
                JSON.stringify(next.plans),
                next.default_plan,
                next.default_opt_in,
                req.user.id,
              ],
            );
          }
          await c.query(
            'UPDATE property_services SET name = $2, version = version + 1, updated_by = $3, updated_at = now() WHERE id = $1',
            [before.id, name, req.user.id],
          );
          await audit(c, req, 'service.edit', {
            propertyId: p.id,
            detail: {
              service_id: before.id,
              service: name,
              from_month: from,
              from: { ...setting(at), name: before.name, words: describe(at) },
              to: { ...setting(next), name, words: describe(next) },
              preview: preview.message,
            },
          });
        }
        const now = await loadService(c, p.id, before.id);
        return { ...publicService(now, (await counts(c, p.id, [now])).get(now.id)), changed: true, preview };
      });
      res.json(out);
    },
  );

  // Cancel a change set for a month not billed yet (kept, marked cancelled).
  r.delete('/services/:serviceId/changes/:changeId', requirePermission('property.edit'), async (req, res) => {
    await withTransaction(pool, async (c) => {
      const p = await pg(c, req);
      const s = await loadService(c, p.id, req.params.serviceId, { lock: true });
      const { rows } = await c.query(
        'SELECT * FROM property_service_changes WHERE id = $1 AND service_id = $2 AND cancelled_at IS NULL',
        [parseId(req.params.changeId, 'Change'), s.id],
      );
      if (!rows[0]) throw notFound('Change');
      if (rows[0].from_month < (await firstOpenMonth(c, p)))
        throw conflict('Bills for that month are already made, so it stays.');
      await c.query(
        'UPDATE property_service_changes SET cancelled_at = now(), cancelled_by = $2 WHERE id = $1',
        [rows[0].id, req.user.id],
      );
      await c.query('UPDATE property_services SET version = version + 1, updated_at = now() WHERE id = $1', [
        s.id,
      ]);
      await audit(c, req, 'service.change_cancelled', {
        propertyId: p.id,
        detail: { service_id: s.id, service: s.name, from_month: rows[0].from_month, was: describe(rows[0]) },
      });
    });
    res.json({ ok: true });
  });

  // A service of the PG's own (gym, AC charge…).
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
          if (BUILTIN_NAMES.includes(b.name.toLowerCase()))
            throw fieldError('name', `${b.name} is already in the list above`, 409);
          const next = checkSetting({ key: 'custom' }, b);
          const { rows } = await c.query(
            `INSERT INTO property_services (account_id, property_id, key, name, mode, amount, sort, default_opt_in, updated_by)
             VALUES ($1, $2, 'custom', $3, $4, $5, $6, $7, $8) RETURNING *`,
            [
              p.account_id,
              p.id,
              b.name,
              next.mode,
              next.amount,
              Math.max(n[0].last, 10) + 1,
              next.default_opt_in,
              req.user.id,
            ],
          );
          await audit(c, req, 'service.add', {
            propertyId: p.id,
            detail: { service_id: rows[0].id, service: b.name, words: describe(next) },
          });
          return publicService({ ...rows[0], amount: Number(rows[0].amount) });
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
      if (s.key !== 'custom') throw badRequest('Built-in services can’t be removed: choose “not offered”');
      if (s.stopped_at) return publicService(s);
      const names = await withException(c, s.id, thisMonth());
      if (names.length) throw pending(names, s.name);
      await c.query(
        `UPDATE property_services SET stopped_at = now(), version = version + 1, updated_by = $2, updated_at = now()
          WHERE id = $1`,
        [s.id, req.user.id],
      );
      await audit(c, req, 'service.stop', {
        propertyId: p.id,
        detail: { service_id: s.id, service: s.name },
      });
      return publicService({ ...s, stopped_at: new Date(), version: s.version + 1 });
    });
    res.json(out);
  });

  // "Charged — tenant chooses": turn it on or off for many tenants at once, from a month (5.2a).
  r.post(
    '/services/:serviceId/choices',
    requirePermission('tenant.rent'),
    validate({ body: choicesBody }),
    async (req, res) => {
      const b = req.valid.body;
      const out = await withTransaction(pool, async (c) => {
        const p = await pg(c, req);
        const base = await loadService(c, p.id, req.params.serviceId, { lock: true });
        const ids = [...new Set(b.tenant_ids)];
        const { rows: tenants } = await c.query(
          `SELECT * FROM tenants WHERE property_id = $1 AND id = ANY ($2) AND status <> 'cancelled'
            ORDER BY id FOR UPDATE`,
          [p.id, ids],
        );
        if (tenants.length !== ids.length) throw notFound('Tenant');
        const from = b.from_month ?? (await firstOpenMonth(c, p));
        const s = await loadService(c, p.id, base.id, { month: from });
        if (s.mode !== 'optin')
          throw conflict(
            `${s.name} is not “tenant chooses” in ${monthLabel(from)}. Change it in Settings → Services first.`,
          );
        // All or nothing: check every tenant's month before changing any.
        for (const t of tenants) checkFrom(from, (await tenantMonths(c, t, p.first_bill_month)).min, t.name);
        let changed = 0;
        let unchanged = 0;
        for (const t of tenants) {
          const x = (await loadExceptions(c, p.id, { tenantIds: [t.id], month: from })).get(t.id)?.get(s.id);
          // Turning on keeps a special amount or plan; turning off replaces anything.
          if (b.take && x && x.mode !== 'none') {
            unchanged++;
            continue;
          }
          const row = b.take
            ? { mode: 'optin', amount: 0, reason: 'Turned on for several tenants' }
            : { mode: 'none', amount: 0, reason: 'Turned off for several tenants' };
          if ((await setTenantService(c, req, { p, t, s, from, row })).changed) changed++;
          else unchanged++;
        }
        return {
          from_month: from,
          changed,
          unchanged,
          message: `${s.name} ${b.take ? 'on' : 'off'} from ${monthLabel(from)} for ${changed} tenant${changed === 1 ? '' : 's'}${unchanged ? ` (${unchanged} already so)` : ''}.`,
        };
      });
      res.json(out);
    },
  );

  // ── A tenant's exception or choice ───────────────────────────────────
  // Same right as giving a discount: it changes what the tenant pays.
  async function tenantAndService(c, req) {
    const p = await pg(c, req);
    const { rows } = await c.query('SELECT * FROM tenants WHERE id = $1 AND property_id = $2 FOR UPDATE', [
      parseId(req.params.tenantId, 'Tenant'),
      p.id,
    ]);
    if (!rows[0]) throw notFound('Tenant');
    const base = await loadService(c, p.id, req.params.serviceId);
    return { p, t: rows[0], base };
  }

  const reload = async (id) => {
    const { rows } = await pool.query('SELECT * FROM tenants WHERE id = $1', [id]);
    return tenantServices(pool, rows[0]);
  };

  r.put(
    '/tenants/:tenantId/services/:serviceId',
    requirePermission('tenant.rent'),
    validate({ body: exceptionBody }),
    async (req, res) => {
      const b = req.valid.body;
      const out = await withTransaction(pool, async (c) => {
        const { p, t, base } = await tenantAndService(c, req);
        if (t.status === 'cancelled') throw conflict('This booking was cancelled');
        const { min, def } = await tenantMonths(c, t, p.first_bill_month);
        const from = base.key === 'electricity' ? def : (b.from_month ?? def);
        checkFrom(from, min);
        const s = await loadService(c, p.id, base.id, { month: from });
        if (s.mode === 'off' || s.stopped_at)
          throw conflict(`${s.name} is not offered in this PG. Turn it on in Settings → Services first.`);
        if (s.key === 'electricity' && s.mode !== 'charged')
          throw conflict(
            s.mode === 'meter'
              ? 'Meter electricity is shared by the reading among everyone in the room, so it has no per-tenant amount.'
              : 'Electricity is included in rent in this PG, so there is nothing to change per tenant.',
          );
        let row;
        if (b.mode === 'none' || b.mode === 'amount') {
          // An exception needs a reason (5.2a); a tenant's own choice of "not taking it" doesn't.
          if (!b.reason && !(b.mode === 'none' && s.mode === 'optin'))
            throw fieldError('reason', 'Give a reason, like “eats outside” or “agreed at move-in”');
          if (b.mode === 'amount' && !b.amount)
            throw fieldError('amount', 'Enter the amount a month, like 1500');
          row = {
            mode: b.mode,
            amount: b.mode === 'amount' ? b.amount : 0,
            reason: b.reason || 'Tenant’s choice',
          };
        } else if (b.mode === 'optin') {
          if (s.mode !== 'optin')
            throw conflict(`Everyone gets ${s.name} in this PG; there is nothing to choose.`);
          row = { mode: 'optin', amount: 0, reason: b.reason || 'Tenant’s choice' };
        } else {
          if (s.mode === 'included') throw conflict(`${s.name} is included in rent in this PG.`);
          const plan = (s.plans || []).find((x) => x.code === b.plan || x.name === b.plan);
          if (!plan) throw fieldError('plan', `Choose one of the ${s.name} plans`);
          row = { mode: 'plan', amount: 0, plan_code: plan.code, reason: b.reason || 'Tenant’s choice' };
        }
        return setTenantService(c, req, { p, t, s, from, row });
      });
      res.json({ changed: out.changed, services: await reload(req.params.tenantId) });
    },
  );

  // Back on the PG setting, from a month (default: the first one not billed yet).
  r.delete(
    '/tenants/:tenantId/services/:serviceId',
    requirePermission('tenant.rent'),
    validate({ query: backQuery }),
    async (req, res) => {
      await withTransaction(pool, async (c) => {
        const { p, t, base } = await tenantAndService(c, req);
        const { min, def } = await tenantMonths(c, t, p.first_bill_month);
        const from = base.key === 'electricity' ? def : (req.valid.query.from_month ?? def);
        checkFrom(from, min);
        await setTenantService(c, req, { p, t, s: base, from, row: null });
      });
      res.json({ services: await reload(req.params.tenantId) });
    },
  );

  return r;
}
