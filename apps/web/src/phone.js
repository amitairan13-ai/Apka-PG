// Phone numbers in the app: the country of a number as it is typed, and showing numbers.
// The server checks every number fully (apps/api/src/phone.js); this file stays small on purpose.
// A number without "+" (or "00") at the start is Indian.
import { CALLING_CODES } from './callingCodes.js';

const INDIAN = /^[6-9]\d{9}$/;
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/[\s\-().]/g, '');
const SHARED = { 1: 'United States, Canada or the Caribbean', 7: 'Russia or Kazakhstan' };

/** Same rule as the server: an Indian mobile in any common form → "+919876543210", else null. */
export function indianMobile(v) {
  const d = clean(v).replace(/^(\+91|0091|91(?=\d{10}$)|0(?=\d{10}$))/, '');
  return INDIAN.test(d) ? `+91${d}` : null;
}

/** The calling code a "+…" number starts with (codes never start with another code). */
function codeOf(digits) {
  for (let n = 1; n <= 3; n++) if (CALLING_CODES[digits.slice(0, n)]) return digits.slice(0, n);
  return null;
}

/** While typing: { country, code, name } or null. Without + it is India. */
export function detectCountry(v) {
  const s = clean(v);
  if (!s) return null;
  if (!/^(\+|00)/.test(s)) return { country: 'IN', code: '91', name: 'India' };
  const code = codeOf(s.replace(/^(\+|00)/, ''));
  if (!code) return null;
  const country = CALLING_CODES[code][0];
  return { country, code, name: SHARED[code] || countryName(country) };
}

/** "+919876543210" → "+91 98765 43210"; "+971501234567" → "+971 501 234 567". */
export function formatPhone(e164) {
  if (!e164) return '';
  if (/^\+91\d{10}$/.test(e164)) return `+91 ${e164.slice(3, 8)} ${e164.slice(8)}`;
  const digits = e164.replace(/\D/g, '');
  const code = codeOf(digits);
  if (!code) return e164;
  const rest = digits.slice(code.length).replace(/(\d{3})(?=\d{4,})/g, '$1 ');
  return `+${code} ${rest}`;
}

/** For a form field: Indian numbers without +91, others in full (they read back the same). */
export function phoneForInput(e164) {
  if (!e164) return '';
  return /^\+91\d{10}$/.test(e164) ? e164.slice(3) : formatPhone(e164);
}

/** Digits only, with the country code: what wa.me links need. */
export const phoneDigits = (e164) => String(e164 || '').replace(/\D/g, '');

/** "IN" → "🇮🇳" (shown as letters where the phone has no flag pictures). */
export const flag = (country) =>
  country && /^[A-Z]{2}$/.test(country)
    ? String.fromCodePoint(...[...country].map((c) => 0x1f1a5 + c.charCodeAt(0)))
    : '';

let names;
/** "AE" → "United Arab Emirates". */
export function countryName(country) {
  if (!country) return '';
  try {
    names ||= new Intl.DisplayNames(['en'], { type: 'region' });
    return names.of(country) || country;
  } catch {
    return country;
  }
}
