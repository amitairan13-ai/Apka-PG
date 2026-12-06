// The rule for phone numbers. The server checks every number with the full phone-number library;
// the app (apps/web/src/phone.js) only shows the country while typing. A test keeps the two agreeing.
//
// - Sign-in numbers (owners, staff) are Indian mobiles only.
// - Tenants, their guardian and emergency contact, visitors and anyone's second number may be from
//   any country. A number without "+" (or "00") at the start is read as Indian, so nothing changes
//   for the usual case; a foreign number starts with + and its country code, and the country is
//   worked out from that.
// - Stored in international form: "+919876543210", "+447911123456".
import { parsePhoneNumberFromString } from 'libphonenumber-js/min';

const INDIAN = /^[6-9]\d{9}$/;
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/[\s\-().]/g, '');
const plusForm = (s) => (s.startsWith('00') ? `+${s.slice(2)}` : s);

/** Indian mobile: "98765 43210", "+91 98765-43210", "098765 43210", "0091…" → "+919876543210", else null. */
export function indianMobile(v) {
  const d = clean(v).replace(/^(\+91|0091|91(?=\d{10}$)|0(?=\d{10}$))/, '');
  return INDIAN.test(d) ? `+91${d}` : null;
}

/** A mobile from any country → { e164, country } or null. No "+"/"00" at the start means India. */
export function anyMobile(v) {
  const s = clean(v);
  if (!/^(\+|00)/.test(s)) {
    const m = indianMobile(s);
    return m ? { e164: m, country: 'IN' } : null;
  }
  const intl = plusForm(s);
  if (!/^\+[1-9]\d{5,14}$/.test(intl)) return null;
  if (intl.startsWith('+91')) {
    const m = indianMobile(intl);
    return m ? { e164: m, country: 'IN' } : null;
  }
  const p = parsePhoneNumberFromString(intl);
  if (!p || !p.isValid() || p.number.startsWith('+91')) return null;
  return { e164: p.number, country: p.country || null };
}
