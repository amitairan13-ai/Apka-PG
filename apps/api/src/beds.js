// Who is in which bed. A bed is taken from a stay's first day until the day the tenant leaves it.
// Every rule that must not touch a taken bed (shrinking or removing a room, giving the bed to
// someone else) asks these functions; the database's exclusion constraint is the final guard.
import { todayIndia } from './dates.js';
import { balances } from './ledger.js';

/** Ids (from `bedIds`) with a current or future stay — someone staying, or booked in. */
export async function occupiedBedIds(db, bedIds, today = todayIndia()) {
  if (!bedIds.length) return new Set();
  const { rows } = await db.query(
    `SELECT DISTINCT s.bed_id FROM bed_stays s
      WHERE s.bed_id = ANY($1::uuid[]) AND NOT s.voided AND (s.to_date IS NULL OR s.to_date > $2)`,
    [bedIds, today],
  );
  return new Set(rows.map((r) => r.bed_id));
}

/**
 * Status of every bed of a PG: Map bedId → { status, tenant: { id, name }, dues }.
 * status: 'occupied' (staying today), 'notice' (staying, has given notice), 'booked' (moves in later).
 * Beds missing from the map are vacant today.
 */
export async function bedStatuses(db, propertyId, today = todayIndia()) {
  const { rows } = await db.query(
    `SELECT s.bed_id, s.from_date, t.id, t.name, t.notice_date
       FROM bed_stays s JOIN tenants t ON t.id = s.tenant_id
      WHERE s.property_id = $1 AND NOT s.voided AND t.status = 'active'
        AND (s.to_date IS NULL OR s.to_date > $2)
      ORDER BY s.from_date`,
    [propertyId, today],
  );
  const map = new Map();
  for (const r of rows) {
    const here = r.from_date <= today;
    const status = here ? (r.notice_date ? 'notice' : 'occupied') : 'booked';
    if (map.has(r.bed_id)) continue; // ordered by date: whoever is there first (today) wins
    map.set(r.bed_id, { status, tenant: { id: r.id, name: r.name }, dues: false, from: r.from_date });
  }
  // The red dues corner: the tenant in the bed owes money (money rule 1: always worked out from the ledger).
  const owed = await balances(db, [...new Set([...map.values()].map((v) => v.tenant.id))]);
  for (const v of map.values()) v.dues = owed.get(v.tenant.id).dues > 0;
  return map;
}
