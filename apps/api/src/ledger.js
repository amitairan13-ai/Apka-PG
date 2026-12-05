// The money ledger (brief §5). Every rupee in or out is one row here; balances are always sums of
// rows, never stored. These helpers are the only code that writes ledger rows, so the rules live
// in one place: right sign per kind, receipt numbers without gaps, one tenant locked at a time.
import { randomUUID } from 'node:crypto';
import { billStatuses } from './billing.js';

/** What a row means, for statements and receipts. */
export const KIND_LABEL = {
  invoice: 'Bill',
  payment: 'Payment',
  latefee: 'Late fee',
  charge: 'Charge',
  credit: 'Credit',
  depin: 'Deposit received',
  depadj: 'Deposit used against dues',
  deprefund: 'Deposit refunded',
  refund: 'Advance refunded',
  reversal: 'Reversal',
};
export const MODES = ['cash', 'upi', 'bank', 'card', 'cheque'];
export const MODE_LABEL = { cash: 'Cash', upi: 'UPI', bank: 'Bank transfer', card: 'Card', cheque: 'Cheque' };
export const MAX_AMOUNT = 100_000_000; // ₹10,00,000 in one entry: catches an extra zero

/** India's financial year (April–March) of a date: '2026-04-01' → '26-27', '2027-03-31' → '26-27'. */
export function financialYear(date) {
  const y = Number(date.slice(0, 4));
  const start = Number(date.slice(5, 7)) >= 4 ? y : y - 1;
  return `${String(start % 100).padStart(2, '0')}-${String((start + 1) % 100).padStart(2, '0')}`;
}

/**
 * Next receipt number for this PG, e.g. 'OSP/26-27/0007'. Must run inside the transaction that
 * saves the payment: the counter row stays locked until it commits, and a rollback gives the
 * number back — so numbers never skip and never repeat, however many staff collect at once.
 */
export async function nextReceiptNo(c, property, date) {
  const fy = financialYear(date);
  const { rows } = await c.query(
    `INSERT INTO receipt_counters (property_id, fy, last_no) VALUES ($1, $2, 1)
     ON CONFLICT (property_id, fy) DO UPDATE SET last_no = receipt_counters.last_no + 1
     RETURNING last_no`,
    [property.id, fy],
  );
  return `${property.receipt_code}/${fy}/${String(rows[0].last_no).padStart(4, '0')}`;
}

/** Locks the tenant's row: every money change for one tenant happens one after another. */
export async function lockTenant(c, tenantId) {
  await c.query('SELECT id FROM tenants WHERE id = $1 FOR UPDATE', [tenantId]);
}

/** { dues, deposit, depositReceived } for each tenant id (0 when they have no entries). */
export async function balances(db, tenantIds) {
  const out = new Map(tenantIds.map((id) => [id, { dues: 0, deposit: 0, depositReceived: 0 }]));
  if (!tenantIds.length) return out;
  const { rows } = await db.query(
    `SELECT l.tenant_id,
            coalesce(sum(l.amount) FILTER (WHERE l.bucket = 'dues'), 0)::bigint AS dues,
            coalesce(sum(l.amount) FILTER (WHERE l.bucket = 'deposit'), 0)::bigint AS deposit,
            coalesce(sum(l.amount) FILTER (WHERE l.kind = 'depin' OR o.kind = 'depin'), 0)::bigint AS received
       FROM ledger l LEFT JOIN ledger o ON o.id = l.reverses_id
      WHERE l.tenant_id = ANY($1::uuid[])
      GROUP BY l.tenant_id`,
    [tenantIds],
  );
  for (const r of rows)
    out.set(r.tenant_id, { dues: r.dues, deposit: r.deposit, depositReceived: r.received });
  return out;
}

export async function balanceOf(db, tenantId) {
  return (await balances(db, [tenantId])).get(tenantId);
}

/**
 * Saves entries made together (one group). Each entry: { bucket, kind, amount, entry_date, note,
 * mode, reference, opening, receipt, idempotency_key, reverses_id }. `receipt: true` takes the
 * next receipt number. Returns the saved rows.
 */
export async function addEntries(c, user, property, tenantId, entries) {
  const groupId = randomUUID();
  const saved = [];
  for (const e of entries) {
    const receiptNo = e.receipt ? await nextReceiptNo(c, property, e.entry_date) : null;
    const { rows } = await c.query(
      `INSERT INTO ledger (account_id, property_id, tenant_id, group_id, bucket, kind, amount, entry_date,
                           opening, note, mode, reference, receipt_no, reverses_id, idempotency_key, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16) RETURNING *`,
      [
        property.account_id,
        property.id,
        tenantId,
        groupId,
        e.bucket,
        e.kind,
        e.amount,
        e.entry_date,
        e.opening ?? false,
        e.note ?? '',
        e.mode ?? null,
        e.reference ?? null,
        receiptNo,
        e.reverses_id ?? null,
        e.idempotency_key ?? null,
        user.id,
      ],
    );
    saved.push(rows[0]);
  }
  return saved;
}

// ── Amount in words, Indian style: "Rupees Twelve Lakh Five Thousand and Fifty Paise only" ──
const ONES = [
  '',
  'One',
  'Two',
  'Three',
  'Four',
  'Five',
  'Six',
  'Seven',
  'Eight',
  'Nine',
  'Ten',
  'Eleven',
  'Twelve',
  'Thirteen',
  'Fourteen',
  'Fifteen',
  'Sixteen',
  'Seventeen',
  'Eighteen',
  'Nineteen',
];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

function below100(n) {
  if (n < 20) return ONES[n];
  return TENS[Math.floor(n / 10)] + (n % 10 ? ` ${ONES[n % 10]}` : '');
}

function below1000(n) {
  const h = Math.floor(n / 100);
  const rest = n % 100;
  return [h ? `${ONES[h]} Hundred` : '', rest ? below100(rest) : ''].filter(Boolean).join(' ');
}

/** Whole rupees in words, Indian grouping (crore, lakh, thousand). 0 → 'Zero'. */
export function rupeesInWords(n) {
  if (!Number.isSafeInteger(n) || n < 0) throw new RangeError('rupeesInWords needs a whole number ≥ 0');
  if (n === 0) return 'Zero';
  const parts = [];
  const crore = Math.floor(n / 10_000_000);
  const lakh = Math.floor((n % 10_000_000) / 100_000);
  const thousand = Math.floor((n % 100_000) / 1000);
  const rest = n % 1000;
  if (crore) parts.push(`${rupeesInWords(crore)} Crore`);
  if (lakh) parts.push(`${below100(lakh)} Lakh`);
  if (thousand) parts.push(`${below100(thousand)} Thousand`);
  if (rest) parts.push(below1000(rest));
  return parts.join(' ');
}

/** 805050 → 'Rupees Eight Thousand Fifty and Fifty Paise only'. */
export function amountInWords(paise) {
  const abs = Math.abs(paise);
  const r = Math.floor(abs / 100);
  const p = abs % 100;
  const rupees = `Rupees ${rupeesInWords(r)}`;
  return p ? `${rupees} and ${below100(p)} Paise only` : `${rupees} only`;
}

/**
 * Oldest-due-first state of each tenant's dues (rule 10): Map tenantId → allocate() result, with the
 * status of every bill. graceDays: the PG's grace days.
 */
export async function duesStates(db, tenantIds, { today, graceDays }) {
  const by = new Map(tenantIds.map((id) => [id, []]));
  if (tenantIds.length) {
    const { rows } = await db.query(
      `SELECT l.id, l.tenant_id, l.kind, l.amount, l.entry_date, l.seq, l.reverses_id, l.invoice_id, l.opening,
              CASE WHEN l.kind = 'invoice' THEN i.due_date END AS due_date
         FROM ledger l LEFT JOIN invoices i ON i.id = l.invoice_id
        WHERE l.tenant_id = ANY($1::uuid[]) AND l.bucket = 'dues'`,
      [tenantIds],
    );
    for (const r of rows) by.get(r.tenant_id).push(r);
  }
  const out = new Map();
  for (const [id, rows] of by) out.set(id, billStatuses(rows, { today, graceDays }));
  return out;
}
