// Services a PG offers (food, laundry, parking, Wi-Fi, housekeeping, electricity, and its own custom
// ones). Set once per PG (brief Part 5, 5.2a); every tenant follows the PG. A tenant differs only
// through an exception ("doesn't take it", "a different amount") or, where the PG lets tenants
// choose, their choice. Both the PG setting and a tenant's exception count from a month, so months
// already billed keep what they had. The bill works a tenant's charges out from here.
// Tables: db/migrations/0015_pg_services.sql and 0016_services_modes.sql.
import { todayIndia } from './dates.js';

/** Built-in services, in bill order. Electricity is always there (never "not offered"). */
export const BUILTIN = [
  { key: 'food', name: 'Food', sort: 1 },
  { key: 'laundry', name: 'Laundry', sort: 2 },
  { key: 'parking', name: 'Parking', sort: 3 },
  { key: 'wifi', name: 'Wi-Fi', sort: 4 },
  { key: 'housekeeping', name: 'Housekeeping', sort: 5 },
];
export const ELECTRICITY = { key: 'electricity', name: 'Electricity', sort: 0 };
export const BUILTIN_NAMES = ['food', 'laundry', 'parking', 'wi-fi', 'wifi', 'housekeeping', 'electricity'];
export const MAX_SERVICE = 5_000_000; // ₹50,000 a month
export const MAX_CUSTOM = 10;

/** The bill line kind of a service. */
export const lineKind = (s) => (s.key === 'custom' || s.key === 'housekeeping' ? 'service' : s.key);

/** Defaults for a new PG (5.2): nothing offered, electricity included in rent. */
export async function addDefaultServices(c, property, chosen = new Map()) {
  for (const s of [ELECTRICITY, ...BUILTIN]) {
    const mode = chosen.get(s.key) ?? (s.key === 'electricity' ? 'included' : 'off');
    await c.query(
      `INSERT INTO property_services (account_id, property_id, key, name, mode, amount, sort)
       VALUES ($1, $2, $3, $4, $5, 0, $6)`,
      [property.account_id, property.id, s.key, s.name, mode, s.sort],
    );
  }
}

/** A new PG takes another PG's services as they are now (custom ones in use included); never exceptions. */
export async function copyServices(c, property, fromId) {
  const now = await loadServices(c, fromId);
  for (const s of now)
    await c.query(
      `INSERT INTO property_services (account_id, property_id, key, name, mode, amount, sort, default_opt_in, plans, default_plan)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        property.account_id,
        property.id,
        s.key,
        s.name,
        s.mode,
        s.amount,
        s.sort,
        s.default_opt_in,
        JSON.stringify(s.plans),
        s.default_plan,
      ],
    );
  // Built-in services the other PG doesn't have (it may predate one): the defaults.
  const have = new Set(now.map((s) => s.key));
  for (const s of [ELECTRICITY, ...BUILTIN])
    if (!have.has(s.key))
      await c.query(
        `INSERT INTO property_services (account_id, property_id, key, name, mode, amount, sort)
         VALUES ($1, $2, $3, $4, $5, 0, $6)`,
        [
          property.account_id,
          property.id,
          s.key,
          s.name,
          s.key === 'electricity' ? 'included' : 'off',
          s.sort,
        ],
      );
}

/** 'YYYY-MM' of today in India. */
export const thisMonth = (now = new Date()) => todayIndia(now).slice(0, 7);

const SETTING = ['mode', 'amount', 'plans', 'default_plan', 'default_opt_in'];
const clean = (s) => ({
  ...s,
  amount: Number(s.amount),
  plans: (s.plans || []).map((p) => ({ ...p, amount: Number(p.amount) })),
});

/**
 * A PG's services as they are in month `month` (default: this month), electricity first, then in
 * bill order. Each has `upcoming`: changes from a later month. Stopped custom ones only if asked.
 */
export async function loadServices(c, propertyId, { stopped = false, month = thisMonth() } = {}) {
  const { rows } = await c.query(
    `SELECT * FROM property_services WHERE property_id = $1 ${stopped ? '' : 'AND stopped_at IS NULL'}
      ORDER BY sort, created_at, id`,
    [propertyId],
  );
  const { rows: changes } = await c.query(
    `SELECT * FROM property_service_changes WHERE property_id = $1 AND cancelled_at IS NULL
      ORDER BY from_month`,
    [propertyId],
  );
  return rows.map((base) => {
    const mine = changes.filter((x) => x.service_id === base.id);
    const now = mine.filter((x) => x.from_month <= month).pop();
    const s = clean(base);
    if (now) for (const k of SETTING) s[k] = now[k];
    return {
      ...clean(s),
      from_month: now?.from_month ?? null,
      upcoming: mine.filter((x) => x.from_month > month).map((x) => clean({ ...x, id: x.id })),
    };
  });
}

/**
 * Exceptions and choices in force in month `month` (default: this month):
 * Map tenantId → Map serviceId → exception. tenantIds narrows it to some tenants.
 */
export async function loadExceptions(c, propertyId, { tenantIds = null, month = thisMonth() } = {}) {
  const { rows } = await c.query(
    `SELECT * FROM tenant_service_exceptions
      WHERE property_id = $1 AND ended_at IS NULL
        AND (from_month IS NULL OR from_month <= $2) AND (to_month IS NULL OR to_month >= $2)
        ${tenantIds ? 'AND tenant_id = ANY ($3)' : ''}
      ORDER BY from_month NULLS FIRST, created_at`,
    tenantIds ? [propertyId, month, tenantIds] : [propertyId, month],
  );
  const out = new Map();
  for (const x of rows) {
    if (!out.has(x.tenant_id)) out.set(x.tenant_id, new Map());
    out.get(x.tenant_id).set(x.service_id, { ...x, amount: Number(x.amount) });
  }
  return out;
}

/** The plan a tenant is on (their own, else the PG default), or null when the service has no plans. */
export function planOf(service, exception) {
  if (!service.plans?.length) return null;
  const want = exception?.mode === 'plan' ? exception.plan_code : service.default_plan;
  return (
    service.plans.find((p) => p.code === want) ??
    service.plans.find((p) => p.code === service.default_plan) ??
    service.plans[0]
  );
}

/** The PG's monthly price of a service (the default plan's when it has plans). */
export const priceOf = (service, exception = null) => planOf(service, exception)?.amount ?? service.amount;

/**
 * The one rule (5.2a): PG mode → tenant exception → tenant choice. What one tenant gets of one
 * (non-electricity) service in a month: { take, amount, included, plan, unpriced, why }.
 *  take: they get it · amount: a month · included: in the rent (₹0 line) · unpriced: the PG
 *  charges for it but hasn't set the rate yet (bills must wait) · why: for screens.
 */
export function tenantCharge(service, exception) {
  const x = exception || null;
  if (service.mode === 'off' || service.stopped_at) return { take: false, amount: 0, why: 'not offered' };
  if (x?.mode === 'none') return { take: false, amount: 0, why: 'doesn’t take it' };
  if (x?.mode === 'amount') return { take: true, amount: x.amount, why: 'own amount' };
  if (service.mode === 'included') return { take: true, amount: 0, included: true, why: 'included' };
  if (service.mode === 'optin' && !x && !service.default_opt_in)
    return { take: false, amount: 0, why: 'not chosen' };
  const plan = planOf(service, x);
  const amount = plan ? plan.amount : service.amount;
  return {
    take: true,
    amount,
    plan: plan?.name ?? null,
    unpriced: amount === 0,
    why: service.mode === 'optin' ? (x ? 'chose it' : 'PG default') : 'PG price',
  };
}

/** What one tenant pays a month for one (non-electricity) service. */
export const monthlyAmount = (service, exception) => tenantCharge(service, exception).amount;

/**
 * The service lines on one tenant's bill, in bill order: [{ kind, label, full, included }], and
 * the services the PG charges for without a rate yet (`unpriced`, names).
 */
export function serviceLines(services, mine = new Map()) {
  const lines = [];
  const unpriced = [];
  for (const s of services) {
    if (s.key === 'electricity') continue;
    const c = tenantCharge(s, mine.get(s.id));
    if (!c.take) continue;
    if (c.included)
      lines.push({ kind: lineKind(s), label: `${s.name} — included in rent`, full: 0, included: true });
    else if (c.unpriced) unpriced.push(s.name);
    else lines.push({ kind: lineKind(s), label: c.plan ? `${s.name} (${c.plan})` : s.name, full: c.amount });
  }
  return { lines, unpriced };
}

/** The service charges on one tenant's bill (no ₹0 lines): [{ kind, label, full }]. */
export const serviceCharges = (services, mine) =>
  serviceLines(services, mine).lines.filter((x) => !x.included);

/** A fixed-electricity room's monthly amount for one tenant: their exception, else the room's. */
export function fixedElectricity(roomFixed, exception) {
  if (!exception) return roomFixed ?? 0;
  return exception.mode === 'none' ? 0 : exception.amount;
}

/** The room setting that the PG's electricity stands for. */
export const roomElectricity = (s) =>
  s.mode === 'meter'
    ? { elec_mode: 'meter', elec_fixed_per_bed: null }
    : s.mode === 'charged'
      ? { elec_mode: 'fixed', elec_fixed_per_bed: s.amount }
      : { elec_mode: 'none', elec_fixed_per_bed: null };

/** Whether a room setting is the same as the PG's electricity (then the room follows the PG). */
export function sameAsPg(room, elec) {
  const pg = roomElectricity(elec);
  return room.elec_mode === pg.elec_mode && (room.elec_fixed_per_bed ?? null) === pg.elec_fixed_per_bed;
}

/** "2027-01" → "January 2027". */
export const monthLabel = (ym) =>
  new Date(`${ym}-01T00:00:00Z`).toLocaleString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });

/** The first month not billed yet for a PG (changes count from there), never before billing starts. */
export async function firstOpenMonth(c, p) {
  const { rows } = await c.query('SELECT max(month) AS m FROM invoices WHERE property_id = $1', [p.id]);
  const after = rows[0].m ? nextMonth(rows[0].m) : null;
  return [after, p.first_bill_month].filter(Boolean).sort().pop();
}

/** The first month not billed yet for one tenant (null: nothing billed yet, any month will do). */
export async function tenantOpenMonth(c, tenantId) {
  const { rows } = await c.query('SELECT max(month) AS m FROM invoices WHERE tenant_id = $1', [tenantId]);
  return rows[0].m ? nextMonth(rows[0].m) : null;
}

export function nextMonth(ym) {
  const [y, m] = ym.split('-').map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
}
export function prevMonth(ym) {
  const [y, m] = ym.split('-').map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}

/** "Set the Food rate in Settings → Services. No bills were made." */
export const unpricedMessage = (names) =>
  `Set the ${names.join(' and ')} rate${names.length > 1 ? 's' : ''} in Settings → Services first. No bills were made.`;
