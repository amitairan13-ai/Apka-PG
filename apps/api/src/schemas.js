// Shared input rules. Every field is trimmed and checked; messages are written for PG owners.
import { z } from 'zod';
import { anyMobile, indianMobile } from './phone.js';
import { passwordProblem } from './auth/password.js';

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/g;
const clean = (s) => s.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim();

export const text = (label, max, { min = 1 } = {}) =>
  z
    .string({ error: `${label} is required` })
    .transform(clean)
    .pipe(
      z
        .string()
        .min(min, min === 1 ? `${label} is required` : `${label} needs at least ${min} characters`)
        .max(max, `${label} can be at most ${max} characters`),
    );

export const optionalText = (label, max) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined ? undefined : clean(v)))
    .pipe(z.string().max(max, `${label} can be at most ${max} characters`).optional());

/** Indian mobile (sign-in numbers): accepts "98765 43210", "+91 98765-43210", "098765 43210". Stored as +919876543210. */
export const mobile = z
  .string({ error: 'Mobile number is required' })
  .max(30, 'Enter a 10-digit Indian mobile number')
  .transform((v, ctx) => {
    const m = indianMobile(v);
    if (m) return m;
    ctx.addIssue({ code: 'custom', message: 'Enter a 10-digit Indian mobile number' });
    return z.NEVER;
  });

export const ANY_MOBILE_MESSAGE =
  'Enter a 10-digit Indian mobile, or a foreign number starting with + and the country code';

/** A tenant's mobile: Indian by default, any country when it starts with + (or 00). */
export const anyCountryMobile = z
  .string({ error: 'Mobile number is required' })
  .max(30, ANY_MOBILE_MESSAGE)
  .transform((v, ctx) => {
    const m = anyMobile(v);
    if (m) return m.e164;
    ctx.addIssue({ code: 'custom', message: ANY_MOBILE_MESSAGE });
    return z.NEVER;
  });

/**
 * Optional field: missing = leave unchanged (undefined), empty = clear it (null),
 * otherwise `parse` returns the stored value or null when invalid (then `message` is shown).
 */
export const optionalField = (parse, message) =>
  z
    .string()
    .max(300, message)
    .optional()
    .transform((v, ctx) => {
      if (v === undefined) return undefined;
      if (v.trim() === '') return null;
      const out = parse(v);
      if (out === null) {
        ctx.addIssue({ code: 'custom', message });
        return z.NEVER;
      }
      return out;
    });

/** Optional mobile from any country (guardian, emergency contact, visitor, second number). */
export const mobileOrEmpty = optionalField((v) => anyMobile(v)?.e164 ?? null, ANY_MOBILE_MESSAGE);

/** Landline or mobile for a PG's phone (10 digits incl. STD code). */
export const phoneOrEmpty = optionalField((v) => {
  const d = v.replace(/[\s\-().]/g, '').replace(/^(\+91|0091|91(?=\d{10}$)|0(?=\d{10}$))/, '');
  return /^\d{10}$/.test(d) ? `+91${d}` : null;
}, 'Enter a 10-digit phone number (with STD code for landlines)');

export const gstinOrEmpty = optionalField((v) => {
  const g = v.replace(/\s/g, '').toUpperCase();
  return /^[0-9]{2}[A-Z0-9]{13}$/.test(g) ? g : null;
}, 'GSTIN has 15 characters, like 27ABCDE1234F1Z5');

export const upiOrEmpty = optionalField((v) => {
  const u = v.trim();
  return /^[A-Za-z0-9._-]{2,255}@[A-Za-z0-9]{2,64}$/.test(u) ? u : null;
}, 'UPI ID looks like name@bank');

export const newPassword = z.string({ error: 'Password is required' }).superRefine((v, ctx) => {
  const p = passwordProblem(v);
  if (p) ctx.addIssue({ code: 'custom', message: p });
});

export const anyPassword = z
  .string({ error: 'Password is required' })
  .min(1, 'Password is required')
  .max(200);

export const uuid = z.uuid();
export const staffRole = z.enum(['admin', 'manager', 'caretaker', 'custom'], {
  error: 'Choose a role: admin, manager, caretaker or custom',
});

// ── Rooms and beds ────────────────────────────────────────────────────────
/** "101", " g-2 " → "G-2". Up to 10 letters, digits, "-" or "/". */
export const roomNo = z
  .string({ error: 'Room number is required' })
  .max(40, 'Room number: up to 10 letters or digits, like 101 or G-2')
  .transform((v) => v.replace(/\s+/g, '').toUpperCase())
  .pipe(
    z
      .string()
      .min(1, 'Room number is required')
      .regex(/^[A-Z0-9][A-Z0-9/-]{0,9}$/, 'Room number: up to 10 letters or digits, like 101 or G-2'),
  );

/** Whole paise between 0 and `max` (both in paise). */
export const paise = (label, max) =>
  z
    .number({ error: `${label} is required` })
    .int(`${label} must be in whole paise`)
    .min(0, `${label} can’t be negative`)
    .max(max, `${label} can be at most ₹${(max / 100).toLocaleString('en-IN')}`);

export const yesNo = (label) => z.boolean({ error: `Choose yes or no for ${label}` });
