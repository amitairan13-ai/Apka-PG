// Words and small helpers for tenants, shared by the tenant screens and the bed map.
export const STATE = {
  staying: ['Staying', 'tag-ok'],
  booked: ['Booked', ''],
  notice: ['On notice', 'tag-bad'],
  left: ['Left', ''],
  cancelled: ['Cancelled', 'tag-bad'],
};

export const ID_TYPES = {
  aadhaar: 'Aadhaar',
  pan: 'PAN card',
  driving_licence: 'Driving licence',
  passport: 'Passport',
  voter_id: 'Voter ID',
  college_id: 'College / company ID',
};
export const KYC = { pending: 'Pending', verified: 'Verified' };
export const POLICE = { not_started: 'Not started', submitted: 'Submitted', verified: 'Verified' };

export const tenantsPath = (pid) => `/properties/${pid}/tenants`;

/** "2026-01-31" → "31 Jan 2026" */
export function formatDate(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/** Today's date in India as "YYYY-MM-DD". */
export const todayIndia = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

export function addMonths(s, n) {
  const [y, m, d] = s.split('-').map(Number);
  const total = y * 12 + (m - 1) + n;
  const ny = Math.floor(total / 12);
  const nm = total % 12;
  const last = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
  return new Date(Date.UTC(ny, nm, Math.min(d, last))).toISOString().slice(0, 10);
}
export function addDays(s, n) {
  const d = new Date(`${s}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export const agreementEnd = (start, months) => addDays(addMonths(start, months), -1);

/** "+919876543210" → "9876543210" for an Indian number in a form; foreign numbers in full. */
export { phoneForInput as digits10 } from './phone.js';
