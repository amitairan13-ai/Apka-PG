// The fixed lists of room amenities and PG facilities. db/migrations/0009_amenities.sql checks the
// same keys, and apps/web/src/rooms.js shows them with labels (a test keeps all three the same).
import { z } from 'zod';

export const ROOM_AMENITIES = [
  'geyser',
  'wardrobe',
  'study_table',
  'tv',
  'fridge',
  'cooler',
  'window',
  'kitchenette',
];

export const PG_FACILITIES = [
  'wifi',
  'laundry',
  'washing_machine',
  'meals',
  'housekeeping',
  'power_backup',
  'ro_water',
  'hot_water',
  'cctv',
  'security',
  'bike_parking',
  'car_parking',
  'lift',
  'gym',
  'common_tv',
  'common_fridge',
  'study_area',
  'iron',
];

/** A list of keys from `allowed`: repeats dropped, stored in the list's own order. */
export const pickList = (allowed, what) =>
  z
    .array(z.enum(allowed, { error: `Choose ${what} from the list` }), {
      error: `Choose ${what} from the list`,
    })
    .max(allowed.length, `Choose ${what} from the list`)
    .transform((v) => allowed.filter((k) => v.includes(k)));

/** Same list, same order → same value (for "did it change?" in the activity log). */
export const sameList = (a, b) => JSON.stringify(a ?? []) === JSON.stringify(b ?? []);
