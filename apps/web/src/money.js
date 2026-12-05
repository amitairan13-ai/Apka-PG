// Money on screen. The server only ever deals in whole paise; these turn paise into "₹8,000.50"
// and what the owner types ("8,000.50", "₹ 8000") back into paise — with text, never float maths.

/** 800050 → "₹8,000.50"; 800000 → "₹8,000". */
export function formatRupees(paise) {
  if (paise === null || paise === undefined || !Number.isFinite(paise)) return '';
  const abs = Math.abs(paise);
  const rupees = Math.floor(abs / 100).toLocaleString('en-IN');
  const p = abs % 100;
  return `${paise < 0 ? '−' : ''}₹${rupees}${p ? `.${String(p).padStart(2, '0')}` : ''}`;
}

/** "8,000.50" → 800050. Empty → null. Anything else → NaN (show an error). Up to ₹99,99,999.99. */
export function parseRupees(text) {
  const t = String(text ?? '').replace(/[₹,\s]/g, '');
  if (t === '') return null;
  const m = t.match(/^(\d{1,7})(?:\.(\d{1,2}))?$/);
  if (!m) return NaN;
  return Number(m[1]) * 100 + Number((m[2] || '').padEnd(2, '0'));
}

/** 800050 → "8000.50" for an input box; 800000 → "8000". */
export function rupeesInput(paise) {
  if (paise === null || paise === undefined) return '';
  const r = Math.floor(paise / 100);
  const p = paise % 100;
  return p ? `${r}.${String(p).padStart(2, '0')}` : String(r);
}
