// The rules for a tenant's details, shared by "add tenant", "edit tenant" and the Excel import,
// so the three can never disagree.
import { z } from 'zod';
import { addDays, agreementEnd, isRealDate, todayIndia } from './dates.js';
import { anyCountryMobile, mobileOrEmpty, optionalText, paise, text } from './schemas.js';

export const ID_TYPES = ['aadhaar', 'pan', 'driving_licence', 'passport', 'voter_id', 'college_id'];
export const MAX_CHARGE = 5_000_000; // ₹50,000 a month for food / laundry / parking
export const MAX_RENT = 50_000_000; // ₹5,00,000
export const MAX_DEPOSIT = 100_000_000; // ₹10,00,000
export const EARLIEST = '2000-01-01';

export const date = (label) =>
  z.string({ error: `${label} is required` }).refine(isRealDate, `${label}: choose a real date`);

const whole = (label, min, max) =>
  z
    .number({ error: `${label}: enter a number` })
    .int(`${label}: enter a whole number`)
    .min(min, `${label} must be ${min} to ${max}`)
    .max(max, `${label} must be ${min} to ${max}`);

/** Every field a tenant has; all optional here (create adds what's required). */
export const tenantFields = {
  name: text('Name', 80),
  mobile: anyCountryMobile,
  occupation: optionalText('Occupation', 60),
  org: optionalText('College or company', 120),
  permanent_address: optionalText('Permanent address', 300),
  guardian_name: optionalText('Guardian’s name', 80),
  guardian_mobile: mobileOrEmpty,
  emergency_name: optionalText('Emergency contact name', 80),
  emergency_mobile: mobileOrEmpty,
  id_type: z
    .enum([...ID_TYPES, ''], { error: 'Choose an ID type' })
    .transform((v) => v || null)
    .optional(),
  id_number: z.string().max(40, 'ID number is too long').optional(),
  kyc_status: z.enum(['pending', 'verified'], { error: 'Choose a KYC status' }).optional(),
  police_status: z
    .enum(['not_started', 'submitted', 'verified'], { error: 'Choose a police verification status' })
    .optional(),
  move_in: date('Move-in date'),
  notice_days: whole('Notice period (days)', 0, 180),
  lock_in_months: whole('Lock-in (months)', 0, 60),
  agreement_type: z.enum(['monthly', 'yearly'], { error: 'Choose monthly or yearly' }),
  agreement_start: date('Agreement start').nullable(),
  agreement_end: date('Agreement end').nullable(),
  agreement_signed: z.boolean({ error: 'Choose yes or no' }),
  rent: paise('Rent', MAX_RENT),
  monthly_discount: paise('Monthly discount', MAX_RENT),
  deposit_agreed: paise('Deposit', MAX_DEPOSIT),
};

// Food, laundry and parking are no longer typed per tenant: the PG sets them once (Settings →
// Services) and a tenant who differs gets an exception. An old screen still sending them is told so
// instead of having the amount quietly dropped.
const MOVED = 'Food, laundry and parking are now set once for the PG (Settings → Services). Reload the app.';
const moved = z.never({ error: MOVED }).optional();
const movedFields = { food_charge: moved, laundry_charge: moved, parking_charge: moved };

const optional = Object.fromEntries(Object.entries(tenantFields).map(([k, v]) => [k, v.optional()]));

export const createSchema = z.object({
  ...optional,
  ...movedFields,
  name: tenantFields.name,
  mobile: tenantFields.mobile,
  move_in: tenantFields.move_in,
  bed_id: z.string({ error: 'Choose a bed' }).uuid('Choose a bed'),
  // Services where the tenant chooses (5.2a), asked once at move-in. Unanswered: the PG default.
  services: z
    .array(
      z
        .object({
          service_id: z.uuid({ error: 'Reload the app and try again' }),
          take: z.boolean({ error: 'Choose yes or no' }).optional(),
          plan: z.string().trim().max(20).optional(),
        })
        .strict(),
    )
    .max(20)
    .optional(),
});

export const editSchema = z.object({
  ...optional,
  ...movedFields,
  version: z.number({ error: 'Reload and try again' }).int().min(1),
});

/** Aadhaar keeps only its last 4 digits; other IDs are tidied (capitals, no spaces). */
export function normalizeId(type, number) {
  if (!type) return { value: null };
  const raw = String(number ?? '').trim();
  if (!raw) return { error: 'Enter the ID number' };
  if (type === 'aadhaar') {
    const d = raw.replace(/[\s-]/g, '');
    if (/^\d{12}$/.test(d)) return { value: d.slice(-4) };
    if (/^\d{4}$/.test(d)) return { value: d };
    if (/^[Xx*]{8}\d{4}$/.test(d)) return { value: d.slice(-4) };
    return { error: 'Enter the 12-digit Aadhaar number (only the last 4 digits are kept)' };
  }
  const v = raw.replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z0-9/-]{3,30}$/.test(v)) return { error: 'ID number: 3 to 30 letters or digits' };
  return { value: v };
}

export const maskId = (type, number) =>
  !number ? null : type === 'aadhaar' ? `XXXX XXXX ${number}` : number;

/**
 * Combines `input` with the tenant as it was (`before`, for edits) and the PG's defaults into the
 * row to save. Returns { row, errors } — errors as [{ field, message }].
 */
export function resolveTenant(input, { before = null, pg, today = todayIndia() }) {
  const errors = [];
  const err = (field, message) => errors.push({ field, message });
  const pick = (k, fallback) => (input[k] !== undefined ? input[k] : before ? before[k] : fallback);

  const row = {
    name: pick('name'),
    mobile: pick('mobile'),
    occupation: pick('occupation', '') ?? '',
    org: pick('org', '') ?? '',
    permanent_address: pick('permanent_address', '') ?? '',
    guardian_name: pick('guardian_name', '') ?? '',
    guardian_mobile: pick('guardian_mobile', null),
    emergency_name: pick('emergency_name', '') ?? '',
    emergency_mobile: pick('emergency_mobile', null),
    kyc_status: pick('kyc_status', 'pending'),
    police_status: pick('police_status', 'not_started'),
    move_in: pick('move_in'),
    notice_days: pick('notice_days', pg.default_notice_days),
    lock_in_months: pick('lock_in_months', pg.default_lock_in_months),
    agreement_type: pick('agreement_type', 'monthly'),
    agreement_signed: pick('agreement_signed', false),
    monthly_discount: pick('monthly_discount', 0),
    deposit_agreed: pick('deposit_agreed', 0),
  };

  // ID: a new number is needed whenever the type changes.
  const idType = pick('id_type', null);
  const typeChanged = input.id_type !== undefined && input.id_type !== before?.id_type;
  if (input.id_number !== undefined || typeChanged || !before) {
    const id = normalizeId(idType, input.id_number ?? (typeChanged ? '' : before?.id_number));
    if (id.error) err('id_number', id.error);
    row.id_type = idType;
    row.id_number = id.value ?? null;
  } else {
    row.id_type = before.id_type;
    row.id_number = before.id_number;
  }

  if (row.move_in && (row.move_in < EARLIEST || row.move_in > addDays(today, 365))) {
    err('move_in', 'Move-in date must be between 2000 and one year from today');
  }

  if (row.agreement_type === 'yearly') {
    const start = pick('agreement_start', null) || row.move_in;
    const typeNow = before && before.agreement_type !== 'yearly';
    const end =
      (input.agreement_end !== undefined ? input.agreement_end : typeNow ? null : before?.agreement_end) ||
      (start ? agreementEnd(start, pg.default_agreement_months) : null);
    row.agreement_start = start;
    row.agreement_end = end;
    if (start && end && end <= start) err('agreement_end', 'Agreement end must be after its start');
    if (start && (start < EARLIEST || start > addDays(today, 365)))
      err('agreement_start', 'Agreement start must be between 2000 and one year from today');
  } else {
    row.agreement_start = null;
    row.agreement_end = null;
  }
  return { row, errors };
}
