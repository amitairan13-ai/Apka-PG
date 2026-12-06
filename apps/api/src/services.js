// Services a PG offers (food, laundry, parking, Wi-Fi, electricity, and its own custom ones). Set
// once per PG; every tenant follows the PG unless they have an exception ("doesn't take it" or "a
// different amount"). The bill works a tenant's charges out from here at the moment it is made.
// db/migrations/0015_pg_services.sql has the tables and moved the old per-tenant amounts over.

/** Built-in services, in bill order. Electricity is always there (never "not offered"). */
export const BUILTIN = [
  { key: 'food', name: 'Food', sort: 1 },
  { key: 'laundry', name: 'Laundry', sort: 2 },
  { key: 'parking', name: 'Parking', sort: 3 },
  { key: 'wifi', name: 'Wi-Fi', sort: 4 },
];
export const ELECTRICITY = { key: 'electricity', name: 'Electricity', sort: 0 };
export const MAX_SERVICE = 5_000_000; // ₹50,000 a month
export const MAX_CUSTOM = 10;

/** The bill line kind of a service. */
export const lineKind = (s) => (s.key === 'custom' ? 'service' : s.key);

/** Defaults for a new PG: nothing offered, electricity by sub-meter (brief Part 5, 5.2). */
export async function addDefaultServices(c, property) {
  for (const s of [ELECTRICITY, ...BUILTIN])
    await c.query(
      `INSERT INTO property_services (account_id, property_id, key, name, mode, amount, sort)
       VALUES ($1, $2, $3, $4, $5, 0, $6)`,
      [property.account_id, property.id, s.key, s.name, s.key === 'electricity' ? 'meter' : 'off', s.sort],
    );
}

/** A new PG takes another PG's services (custom ones in use included); never its exceptions. */
export async function copyServices(c, property, fromId) {
  await c.query(
    `INSERT INTO property_services (account_id, property_id, key, name, mode, amount, sort)
     SELECT $1, $2, key, name, mode, amount, sort FROM property_services
      WHERE property_id = $3 AND stopped_at IS NULL ORDER BY sort, created_at`,
    [property.account_id, property.id, fromId],
  );
}

/** A PG's services, electricity first, then in bill order. Stopped custom ones only if asked. */
export async function loadServices(c, propertyId, { stopped = false } = {}) {
  const { rows } = await c.query(
    `SELECT * FROM property_services WHERE property_id = $1 ${stopped ? '' : 'AND stopped_at IS NULL'}
      ORDER BY sort, created_at, id`,
    [propertyId],
  );
  return rows.map((s) => ({ ...s, amount: Number(s.amount) }));
}

/** Live exceptions of a PG (or of some tenants): Map tenantId → Map serviceId → exception. */
export async function loadExceptions(c, propertyId, tenantIds = null) {
  const { rows } = await c.query(
    `SELECT * FROM tenant_service_exceptions
      WHERE property_id = $1 AND ended_at IS NULL ${tenantIds ? 'AND tenant_id = ANY ($2)' : ''}`,
    tenantIds ? [propertyId, tenantIds] : [propertyId],
  );
  const out = new Map();
  for (const x of rows) {
    if (!out.has(x.tenant_id)) out.set(x.tenant_id, new Map());
    out.get(x.tenant_id).set(x.service_id, { ...x, amount: Number(x.amount) });
  }
  return out;
}

/** What one tenant pays a month for one (non-electricity) service. */
export function monthlyAmount(service, exception) {
  if (service.mode === 'off' || service.stopped_at) return 0;
  if (exception) return exception.mode === 'none' ? 0 : exception.amount;
  return service.mode === 'charged' ? service.amount : 0;
}

/** The service charges on one tenant's bill, in bill order: [{ kind, label, full }]. */
export function serviceCharges(services, mine = new Map()) {
  return services
    .filter((s) => s.key !== 'electricity')
    .map((s) => ({ kind: lineKind(s), label: s.name, full: monthlyAmount(s, mine.get(s.id)) }))
    .filter((x) => x.full > 0);
}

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
