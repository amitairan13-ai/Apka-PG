// Who is in which bed. Milestone 2 has no tenants yet, so every bed is vacant; milestone 3
// (tenants, bed_stays) fills these in. Every rule that must not touch an occupied bed — shrinking
// a room, removing a room or floor — already asks these functions, so it stays safe then.

/** Ids (from `bedIds`) of beds with a current or booked tenant. */
export async function occupiedBedIds(_db, _bedIds) {
  return new Set();
}

/**
 * Status of every bed of a PG: Map bedId → { status: 'occupied' | 'notice' | 'booked', tenant, dues }.
 * Beds missing from the map are vacant.
 */
export async function bedStatuses(_db, _propertyId) {
  return new Map();
}
