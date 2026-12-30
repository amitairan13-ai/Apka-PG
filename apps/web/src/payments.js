// Words and helpers for money screens: payment modes, the "same Save" key, WhatsApp receipt text.
import { formatRupees } from './money.js';
import { formatDate } from './tenants.js';
import { phoneDigits } from './phone.js';
import { message } from './i18n.js';

export const MODES = [
  ['cash', 'Cash'],
  ['upi', 'UPI'],
  ['bank', 'Bank'],
  ['card', 'Card'],
  ['cheque', 'Cheque'],
];
export const MODE_LABEL = Object.fromEntries(MODES);
export const NEEDS_REFERENCE = new Set(['upi', 'bank', 'cheque']);

export const referenceLabel = (mode) =>
  mode === 'cheque' ? 'Cheque number' : mode === 'card' ? 'Card slip number' : 'UTR / transaction number';

export const moneyPath = (pid) => `/properties/${pid}`;

/**
 * A fresh key for one "Save": the server records the payment once, however many times the same
 * key arrives (double tap, retry on a weak network).
 */
export function newKey() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  const b = new Uint8Array(16);
  globalThis.crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

/** "Owes ₹8,000" / "Paid ₹500 in advance" / "Nothing due". */
export function duesText(dues) {
  if (dues > 0) return `Owes ${formatRupees(dues)}`;
  if (dues < 0) return `${formatRupees(-dues)} paid in advance`;
  return 'Nothing due';
}

/** The WhatsApp message for a receipt, with its private link when there is one. */
export function receiptMessage(r, url) {
  const how = [r.mode_label, r.reference].filter(Boolean).join(' ');
  return [
    `Receipt ${r.receipt_no} — ${r.pg.name}`,
    `Received ${formatRupees(r.amount)} from ${r.tenant.name} on ${formatDate(r.date)} (${how}) towards ${r.for.toLowerCase()}.`,
    url ? `View or download: ${url}` : '',
    'Thank you!',
  ]
    .filter(Boolean)
    .join('\n');
}

/** Opens WhatsApp with the message ready, in the language this person uses the app in. */
export const whatsappUrl = (mobile, text) =>
  `https://wa.me/${phoneDigits(mobile)}?text=${encodeURIComponent(message(text))}`;
