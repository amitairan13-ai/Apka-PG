// Money for one PG: collect payments and deposits, charges, credits, refunds of an advance, opening
// balances, reversals, receipts (with a private WhatsApp link), the payments list and the deposit
// register. Every write locks the tenant, follows the ledger rules and is written to the activity log.
import { randomBytes } from 'node:crypto';
import express from 'express';
import { z } from 'zod';
import { audit } from '../audit.js';
import { addDays, isRealDate, todayIndia } from '../dates.js';
import { inOrder, withTransaction } from '../db/tx.js';
import { AppError, badRequest, conflict, notFound } from '../http/errors.js';
import { validate } from '../http/validate.js';
import { loadProperty, parseId, requirePermission } from '../auth/middleware.js';
import { can } from '../auth/permissions.js';
import {
  addEntries,
  duesStates,
  amountInWords,
  balanceOf,
  balances,
  KIND_LABEL,
  lockTenant,
  MAX_AMOUNT,
  MODE_LABEL,
  MODES,
} from '../ledger.js';
import { optionalText, text } from '../schemas.js';
import { invoiceOf } from './billing.js';
import { date } from '../tenantRules.js';

// What staff can enter, and how each becomes a ledger row.
export const TYPES = {
  payment: { bucket: 'dues', kind: 'payment', sign: -1, perm: 'money.collect', mode: true, receipt: true },
  deposit: { bucket: 'deposit', kind: 'depin', sign: 1, perm: 'money.collect', mode: true, receipt: true },
  charge: { bucket: 'dues', kind: 'charge', sign: 1, perm: 'money.adjust', note: true },
  credit: { bucket: 'dues', kind: 'credit', sign: -1, perm: 'money.adjust', note: true },
  refund: { bucket: 'dues', kind: 'refund', sign: 1, perm: 'money.adjust', mode: true },
  opening_dues: { bucket: 'dues', kind: 'charge', sign: 1, perm: 'money.adjust', opening: true },
  opening_deposit: { bucket: 'deposit', kind: 'depin', sign: 1, perm: 'money.adjust', opening: true },
};
const NEEDS_REFERENCE = new Set(['upi', 'bank', 'cheque']);
export const MAX_BACKDATE_DAYS = 60; // owner and manager
export const CARETAKER_BACKDATE_DAYS = 1; // today or yesterday

export const idempotencyKey = z
  .string({ error: 'Reload and try again' })
  .regex(/^[A-Za-z0-9_-]{16,64}$/, 'Reload and try again');
export const amount = z
  .number({ error: 'Enter the amount' })
  .int('Amount must be in whole paise')
  .min(1, 'Enter an amount above ₹0')
  .max(MAX_AMOUNT, `Amount can be at most ₹${(MAX_AMOUNT / 100).toLocaleString('en-IN')}`);
export const modeField = z.enum(MODES, { error: 'Choose how the money was paid' });
export const referenceField = z.string().max(60, 'Reference is too long').optional();

const entryBody = z.object({
  type: z.enum(Object.keys(TYPES), { error: 'Choose what to record' }),
  amount,
  date: date('Date'),
  mode: modeField.optional(),
  reference: referenceField,
  note: optionalText('Note', 300),
  idempotency_key: idempotencyKey,
});
const reverseBody = z.object({ reason: text('Reason', 300) });
const listQuery = z.object({
  from: z.string().refine(isRealDate, 'Choose a real date').optional(),
  to: z.string().refine(isRealDate, 'Choose a real date').optional(),
  q: z.string().max(60).optional(),
});

const fieldError = (status, field, message) =>
  new AppError(status, status === 409 ? 'CONFLICT' : 'VALIDATION', message, {
    fields: [{ field: `body.${field}`, message }],
  });

/** "utr 4123 9876" → "UTR41239876". Empty → null. Unreadable → undefined. */
export function cleanReference(v) {
  if (v === undefined || v === null) return null;
  const s = String(v).replace(/\s+/g, '').toUpperCase();
  if (s === '') return null;
  return /^[A-Z0-9./_-]{1,40}$/.test(s) ? s : undefined;
}

/** Checks mode and reference together; returns the cleaned reference. */
export function checkModeReference(mode, reference, { modeField: mf = 'mode', refField = 'reference' } = {}) {
  if (!mode) throw fieldError(400, mf, 'Choose how the money was paid');
  const ref = cleanReference(reference);
  if (ref === undefined)
    throw fieldError(400, refField, 'Reference: letters, digits and - / . only, up to 40');
  if (NEEDS_REFERENCE.has(mode) && !ref)
    throw fieldError(
      400,
      refField,
      mode === 'cheque' ? 'Enter the cheque number' : 'Enter the UTR / transaction number',
    );
  return ref;
}

/** No future dates; caretakers today or yesterday; owner and manager up to 60 days back. */
export function checkEntryDate(role, d, { opening = false, today = todayIndia() } = {}) {
  if (d > today) throw fieldError(400, 'date', 'The date can’t be in the future');
  if (opening) {
    if (d < '2000-01-01') throw fieldError(400, 'date', 'Choose a date from 2000 on');
    return;
  }
  const days = role === 'caretaker' ? CARETAKER_BACKDATE_DAYS : MAX_BACKDATE_DAYS;
  if (d < addDays(today, -days))
    throw fieldError(
      400,
      'date',
      role === 'caretaker'
        ? 'Caretakers can enter today’s or yesterday’s payments. Ask the owner for older ones.'
        : `The date can be at most ${MAX_BACKDATE_DAYS} days back`,
    );
}

/** A receipt number already used for this transfer / cheque (and not reversed), if any. */
async function findReference(c, propertyId, reference) {
  // Two staff typing the same UTR at the same moment: the second waits here, then sees the first.
  await c.query("SELECT pg_advisory_xact_lock(hashtext('ref:' || $1 || ':' || $2))", [propertyId, reference]);
  const { rows } = await c.query(
    `SELECT l.receipt_no, l.amount, t.name FROM ledger l JOIN tenants t ON t.id = l.tenant_id
      WHERE l.property_id = $1 AND l.reference = $2 AND l.receipt_no IS NOT NULL AND l.mode <> 'cash'
        AND NOT EXISTS (SELECT 1 FROM ledger r WHERE r.reverses_id = l.id)
      LIMIT 1`,
    [propertyId, reference],
  );
  return rows[0] || null;
}

export async function refuseDuplicateReference(c, propertyId, mode, reference, field = 'reference') {
  if (!reference || mode === 'cash') return;
  const dup = await findReference(c, propertyId, reference);
  if (dup)
    throw fieldError(
      409,
      field,
      `This reference is already on receipt ${dup.receipt_no} (${dup.name}). The same payment can’t be entered twice.`,
    );
}

export async function loadTenantRow(c, propertyId, tenantId) {
  const id = parseId(tenantId, 'Tenant');
  const { rows } = await c.query('SELECT * FROM tenants WHERE id = $1 AND property_id = $2', [
    id,
    propertyId,
  ]);
  if (!rows[0]) throw notFound('Tenant');
  return rows[0];
}

const ENTRY_COLS = `l.id, l.seq, l.group_id, l.bucket, l.kind, l.amount, l.entry_date, l.opening, l.note, l.mode,
  l.reference, l.receipt_no, l.reverses_id, l.created_at, u.name AS created_by_name,
  o.kind AS reverses_kind, o.receipt_no AS reverses_receipt, o.entry_date AS reverses_date,
  r.id AS reversed_by, r.entry_date AS reversed_on, r.note AS reversed_reason,
  l.invoice_id, bi.invoice_no, oi.invoice_no AS reverses_invoice`;
const ENTRY_JOINS = `JOIN users u ON u.id = l.created_by
  LEFT JOIN ledger o ON o.id = l.reverses_id
  LEFT JOIN ledger r ON r.reverses_id = l.id
  LEFT JOIN invoices bi ON bi.id = l.invoice_id
  LEFT JOIN invoices oi ON oi.id = o.invoice_id`;

function describe(e) {
  let label = KIND_LABEL[e.kind];
  if (e.opening) label = e.bucket === 'deposit' ? 'Deposit already held' : 'Opening dues';
  if (e.kind === 'invoice') label = `Bill ${e.invoice_no}`;
  if (e.kind === 'latefee') label = `Late fee · ${e.invoice_no}`;
  if (e.kind === 'reversal') {
    const what =
      e.reverses_receipt ||
      (e.reverses_kind === 'invoice' ? `bill ${e.reverses_invoice}` : null) ||
      (e.reverses_kind === 'latefee' ? `late fee · ${e.reverses_invoice}` : null) ||
      KIND_LABEL[e.reverses_kind].toLowerCase();
    label = `Reversal of ${what}`;
  }
  return {
    id: e.id,
    group_id: e.group_id,
    bucket: e.bucket,
    kind: e.kind,
    label,
    amount: e.amount,
    date: e.entry_date,
    opening: e.opening,
    note: e.note,
    mode: e.mode,
    mode_label: e.mode ? MODE_LABEL[e.mode] : null,
    reference: e.reference,
    receipt_no: e.receipt_no,
    invoice_id: e.invoice_id,
    reverses_id: e.reverses_id,
    reversed: e.reversed_by ? { id: e.reversed_by, date: e.reversed_on, reason: e.reversed_reason } : null,
    created_by: e.created_by_name,
    created_at: e.created_at,
  };
}

/** Everything on a tenant's account: balances and the statement with running balances. */
export async function accountOf(db, tenant) {
  const { rows } = await db.query(
    `SELECT ${ENTRY_COLS} FROM ledger l ${ENTRY_JOINS}
      WHERE l.tenant_id = $1 ORDER BY l.entry_date, l.seq`,
    [tenant.id],
  );
  const run = { dues: 0, deposit: 0 };
  const entries = rows.map((e) => {
    run[e.bucket] += e.amount;
    return { ...describe(e), balance: run[e.bucket] };
  });
  const b = await balanceOf(db, tenant.id);
  const { rows: pr } = await db.query('SELECT grace_days FROM properties WHERE id = $1', [
    tenant.property_id,
  ]);
  const st = (await duesStates(db, [tenant.id], { today: todayIndia(), graceDays: pr[0].grace_days })).get(
    tenant.id,
  );
  const { rows: bills } = await db.query(
    `SELECT id, invoice_no, month, period_start, period_end, due_date, total FROM invoices
      WHERE tenant_id = $1 ORDER BY month DESC`,
    [tenant.id],
  );
  return {
    tenant_id: tenant.id,
    dues: b.dues,
    overdue: st.overdue,
    oldest_due: st.oldest_due,
    bills: bills.map((x) => {
      const s = st.map.get(x.id) || { status: 'paid', paid: 0, due: 0 }; // a ₹0 bill has no ledger row
      return { ...x, status: s.status, paid: s.paid ?? 0, due: s.due ?? 0 };
    }),
    deposit_held: b.deposit,
    deposit_agreed: tenant.deposit_agreed,
    deposit_received: b.depositReceived,
    deposit_due: Math.max(tenant.deposit_agreed - b.depositReceived, 0),
    entries: entries.reverse(), // newest first on screen
  };
}

async function loadEntry(c, propertyId, entryId) {
  const id = parseId(entryId, 'Entry');
  const { rows } = await c.query(
    `SELECT ${ENTRY_COLS}, l.tenant_id FROM ledger l ${ENTRY_JOINS}
    WHERE l.id = $1 AND l.property_id = $2`,
    [id, propertyId],
  );
  if (!rows[0]) throw notFound('Entry');
  return rows[0];
}

/** Bed the tenant was in on a date (or their last bed). */
async function bedOn(db, tenantId, day) {
  const { rows } = await db.query(
    `SELECT r.room_no || '-' || b.bed_no AS label FROM bed_stays s
       JOIN beds b ON b.id = s.bed_id JOIN rooms r ON r.id = b.room_id
      WHERE s.tenant_id = $1 AND NOT s.voided
      ORDER BY (s.from_date <= $2) DESC, s.from_date DESC LIMIT 1`,
    [tenantId, day],
  );
  return rows[0]?.label ?? null;
}

/** What a receipt shows. `full` adds what only signed-in staff see (tenant's mobile, share link). */
export async function receiptOf(db, entry, { full = false } = {}) {
  const [{ rows: pr }, { rows: tr }, { rows: links }] = await inOrder([
    () =>
      db.query(
        'SELECT name, address, city, phone, gstin FROM properties p JOIN ledger l ON l.property_id = p.id WHERE l.id = $1',
        [entry.id],
      ),
    () =>
      db.query(
        'SELECT t.id, t.name, t.mobile FROM tenants t JOIN ledger l ON l.tenant_id = t.id WHERE l.id = $1',
        [entry.id],
      ),
    () => db.query('SELECT token, disabled_at FROM receipt_links WHERE ledger_id = $1', [entry.id]),
  ]);
  const t = tr[0];
  const d = describe(entry);
  return {
    id: entry.id,
    receipt_no: entry.receipt_no,
    date: entry.entry_date,
    pg: pr[0],
    tenant: full ? { id: t.id, name: t.name, mobile: t.mobile } : { name: t.name },
    bed: await bedOn(db, t.id, entry.entry_date),
    for: entry.bucket === 'deposit' ? 'Security deposit' : 'Rent and charges',
    amount: Math.abs(entry.amount),
    amount_words: amountInWords(entry.amount),
    mode: entry.mode,
    mode_label: d.mode_label,
    reference: entry.reference,
    note: entry.note,
    received_by: entry.created_by_name,
    reversed: d.reversed ? { date: d.reversed.date, reason: full ? d.reversed.reason : null } : null,
    ...(full ? { link: links[0] ? { token: links[0].token, active: !links[0].disabled_at } : null } : {}),
  };
}

export function moneyRoutes({ pool }) {
  const r = express.Router({ mergeParams: true });
  const pg = (db, req) => loadProperty(db, req.user, req.params.propertyId);
  // Money writes run in READ COMMITTED with explicit locks (the tenant row, the receipt counter, the
  // reference): staff collecting at the same moment wait their turn instead of failing.
  const money = (fn) => withTransaction(pool, fn, { isolation: 'read committed' });

  r.get('/tenants/:tenantId/account', requirePermission('money.view'), async (req, res) => {
    const p = await pg(pool, req);
    res.json(await accountOf(pool, await loadTenantRow(pool, p.id, req.params.tenantId)));
  });

  // ── Record money: payment, deposit, charge, credit, refund, opening balances ──
  r.post(
    '/tenants/:tenantId/entries',
    requirePermission('money.view'),
    validate({ body: entryBody }),
    async (req, res) => {
      const b = req.valid.body;
      const type = TYPES[b.type];
      if (!can(req.user.role, type.perm))
        throw new AppError(
          403,
          'NOT_ALLOWED',
          'Only the owner or manager can do this. You can collect payments and deposits.',
        );
      const today = todayIndia();
      checkEntryDate(req.user.role, b.date, { opening: type.opening, today });
      const reference = type.mode ? checkModeReference(b.mode, b.reference) : null;
      if (!type.mode && (b.mode || b.reference)) throw badRequest('This entry has no payment mode');
      if (type.note && !b.note) throw fieldError(400, 'note', 'Say what this is for');

      try {
        const out = await money(async (c) => {
          const p = await pg(c, req);
          const tenant = await loadTenantRow(c, p.id, req.params.tenantId);
          await lockTenant(c, tenant.id);

          // The same "Save" sent twice (double tap, weak network): answer with what was saved.
          const { rows: seen } = await c.query(
            'SELECT * FROM ledger WHERE property_id = $1 AND idempotency_key = $2',
            [p.id, b.idempotency_key],
          );
          if (seen[0]) {
            const same =
              seen[0].tenant_id === tenant.id &&
              seen[0].kind === type.kind &&
              seen[0].amount === type.sign * b.amount;
            if (!same) throw conflict('This form was already used for another entry. Reload and try again.');
            return { status: 200, entry: seen[0], repeat: true };
          }

          if (tenant.status === 'cancelled') throw conflict('This tenant’s entry was cancelled');
          const bal = await balanceOf(c, tenant.id);
          if (type.bucket === 'deposit') {
            const left = tenant.deposit_agreed - bal.depositReceived;
            if (b.amount > left)
              throw fieldError(
                400,
                'amount',
                left > 0
                  ? `That’s more than the deposit still due (₹${(left / 100).toLocaleString('en-IN')}). To take more, change the agreed deposit on the tenant’s details first.`
                  : 'The agreed deposit is fully received. To take more, change the agreed deposit on the tenant’s details first.',
              );
          }
          if (b.type === 'refund' && b.amount > -bal.dues)
            throw fieldError(
              400,
              'amount',
              bal.dues < 0
                ? `The advance paid is ₹${(-bal.dues / 100).toLocaleString('en-IN')}; you can refund up to that`
                : 'This tenant has no advance to refund',
            );
          await refuseDuplicateReference(c, p.id, b.mode, reference);

          const [entry] = await addEntries(c, req.user, p, tenant.id, [
            {
              bucket: type.bucket,
              kind: type.kind,
              amount: type.sign * b.amount,
              entry_date: b.date,
              opening: Boolean(type.opening),
              note: b.note || (type.opening ? 'Brought over from before Apka PG' : ''),
              mode: type.mode ? b.mode : null,
              reference,
              receipt: type.receipt,
              idempotency_key: b.idempotency_key,
            },
          ]);
          await audit(c, req, `money.${b.type}`, {
            propertyId: p.id,
            detail: {
              entry_id: entry.id,
              tenant_id: tenant.id,
              name: tenant.name,
              amount: b.amount,
              date: b.date,
              mode: entry.mode,
              reference,
              receipt_no: entry.receipt_no,
            },
          });
          return { status: 201, entry, repeat: false };
        });
        const a = await accountOf(
          pool,
          await loadTenantRow(pool, out.entry.property_id, out.entry.tenant_id),
        );
        res.status(out.status).json({
          id: out.entry.id,
          receipt_no: out.entry.receipt_no,
          repeat: out.repeat,
          account: a,
        });
      } catch (err) {
        if (err.code === '23505' && /ledger_idempotency/.test(err.constraint || ''))
          throw conflict('This form was already used for another entry. Reload and try again.');
        throw err;
      }
    },
  );

  // ── Reverse an entry (with everything saved together with it) ─────────
  r.post(
    '/entries/:entryId/reverse',
    requirePermission('money.reverse'),
    validate({ body: reverseBody }),
    async (req, res) => {
      const { reason } = req.valid.body;
      try {
        const out = await money(async (c) => {
          const p = await pg(c, req);
          const first = await loadEntry(c, p.id, req.params.entryId);
          await lockTenant(c, first.tenant_id);
          const e = await loadEntry(c, p.id, first.id); // read again now that nobody else can change it
          if (e.kind === 'reversal')
            throw conflict('A reversal can’t be reversed. Enter the entry again instead.');
          if (e.reversed_by) throw conflict('This entry is already reversed');
          const { rows: inSettlement } = await c.query(
            'SELECT 1 FROM settlements WHERE group_id = $1 LIMIT 1',
            [e.group_id],
          );
          if (inSettlement[0])
            throw conflict('This is part of a move-out settlement. Undo the settlement instead (owner).');
          if (e.kind === 'invoice' || e.kind === 'latefee') {
            const { rows: settled } = await c.query(
              'SELECT 1 FROM settlements WHERE tenant_id = $1 AND undone_at IS NULL',
              [e.tenant_id],
            );
            if (settled[0])
              throw conflict(
                'This tenant is settled; their bills were counted in the settlement. Undo the settlement first.',
              );
          }
          const { rows: group } = await c.query(
            `SELECT l.* FROM ledger l WHERE l.group_id = $1 AND l.kind <> 'reversal'
                AND NOT EXISTS (SELECT 1 FROM ledger r WHERE r.reverses_id = l.id) ORDER BY l.seq`,
            [e.group_id],
          );
          if (e.kind === 'invoice') {
            // Cancelling a bill also cancels its late fee: nothing is owed on a cancelled bill.
            const { rows: fees } = await c.query(
              `SELECT l.* FROM ledger l WHERE l.invoice_id = $1 AND l.kind = 'latefee'
                  AND NOT EXISTS (SELECT 1 FROM ledger r WHERE r.reverses_id = l.id)`,
              [e.invoice_id],
            );
            group.push(...fees);
          }
          const bal = await balanceOf(c, e.tenant_id);
          const depositAfter =
            bal.deposit - group.filter((g) => g.bucket === 'deposit').reduce((s, g) => s + g.amount, 0);
          if (depositAfter < 0)
            throw conflict(
              'Reversing this would make the deposit held less than zero. Reverse the deposit refund first.',
            );
          const today = todayIndia();
          const saved = await addEntries(
            c,
            req.user,
            p,
            e.tenant_id,
            group.map((g) => ({
              bucket: g.bucket,
              kind: 'reversal',
              amount: -g.amount,
              entry_date: today,
              note: reason,
              reverses_id: g.id,
            })),
          );
          await audit(c, req, 'money.reverse', {
            propertyId: p.id,
            detail: {
              entry_id: e.id,
              tenant_id: e.tenant_id,
              kind: e.kind,
              amount: e.amount,
              receipt_no: e.receipt_no,
              reason,
              reversal_ids: saved.map((x) => x.id),
            },
          });
          return { tenantId: e.tenant_id, propertyId: p.id };
        });
        res.json(await accountOf(pool, await loadTenantRow(pool, out.propertyId, out.tenantId)));
      } catch (err) {
        if (err.code === '23505' && /reverses_id/.test(err.constraint || ''))
          throw conflict('This entry is already reversed');
        if (err.constraint === 'ledger_deposit_not_negative')
          throw conflict(
            'Reversing this would make the deposit held less than zero. Reverse the deposit refund first.',
          );
        throw err;
      }
    },
  );

  // ── Receipts and their WhatsApp links ─────────────────────────────────
  const loadReceipt = async (db, req) => {
    const p = await pg(db, req);
    const e = await loadEntry(db, p.id, req.params.entryId);
    if (!e.receipt_no) throw notFound('Receipt');
    return { p, e };
  };

  r.get('/entries/:entryId/receipt', requirePermission('money.view'), async (req, res) => {
    const { e } = await loadReceipt(pool, req);
    res.json(await receiptOf(pool, e, { full: true }));
  });

  r.post('/entries/:entryId/link', requirePermission('money.collect'), async (req, res) => {
    const token = await withTransaction(pool, async (c) => {
      const { p, e } = await loadReceipt(c, req);
      const { rows } = await c.query('SELECT * FROM receipt_links WHERE ledger_id = $1 FOR UPDATE', [e.id]);
      if (rows[0]) {
        if (rows[0].disabled_at) {
          // Switched off earlier: sharing again makes a new code; the old link stays dead.
          const fresh = randomBytes(32).toString('base64url');
          await c.query('UPDATE receipt_links SET token = $2, disabled_at = NULL WHERE id = $1', [
            rows[0].id,
            fresh,
          ]);
          await audit(c, req, 'receipt.link_on', {
            propertyId: p.id,
            detail: { entry_id: e.id, receipt_no: e.receipt_no },
          });
          return fresh;
        }
        return rows[0].token;
      }
      const fresh = randomBytes(32).toString('base64url');
      await c.query(
        'INSERT INTO receipt_links (property_id, ledger_id, token, created_by) VALUES ($1, $2, $3, $4)',
        [p.id, e.id, fresh, req.user.id],
      );
      await audit(c, req, 'receipt.link_on', {
        propertyId: p.id,
        detail: { entry_id: e.id, receipt_no: e.receipt_no },
      });
      return fresh;
    });
    res.json({ token, active: true });
  });

  r.post('/entries/:entryId/link/off', requirePermission('money.adjust'), async (req, res) => {
    await withTransaction(pool, async (c) => {
      const { p, e } = await loadReceipt(c, req);
      const { rowCount } = await c.query(
        'UPDATE receipt_links SET disabled_at = now() WHERE ledger_id = $1 AND disabled_at IS NULL',
        [e.id],
      );
      if (rowCount)
        await audit(c, req, 'receipt.link_off', {
          propertyId: p.id,
          detail: { entry_id: e.id, receipt_no: e.receipt_no },
        });
    });
    res.json({ active: false });
  });

  // ── Payments received (receipts), with totals by mode ─────────────────
  r.get('/payments', requirePermission('money.view'), validate({ query: listQuery }), async (req, res) => {
    const p = await pg(pool, req);
    const today = todayIndia();
    const to = req.valid.query.to || today;
    const from = req.valid.query.from || addDays(to, -29);
    if (from > to) throw badRequest('The start date is after the end date');
    if (from < addDays(to, -366)) throw badRequest('Choose up to one year at a time');
    const q = (req.valid.query.q || '').trim();
    const { rows } = await pool.query(
      `SELECT ${ENTRY_COLS}, t.id AS tenant_id, t.name AS tenant_name
         FROM ledger l ${ENTRY_JOINS} JOIN tenants t ON t.id = l.tenant_id
        WHERE l.property_id = $1 AND l.receipt_no IS NOT NULL AND l.entry_date BETWEEN $2 AND $3
          AND ($4 = '' OR t.name ILIKE '%' || $4 || '%' OR l.receipt_no ILIKE '%' || $4 || '%'
               OR l.reference ILIKE '%' || replace(upper($4), ' ', '') || '%')
        ORDER BY l.entry_date DESC, l.seq DESC
        LIMIT 2000`,
      [p.id, from, to, q.replace(/[%_\\]/g, '\\$&')],
    );
    const totals = {
      all: 0,
      count: 0,
      by_mode: Object.fromEntries(MODES.map((m) => [m, 0])),
      rent: 0,
      deposit: 0,
    };
    const list = rows.map((e) => {
      const amt = Math.abs(e.amount);
      if (!e.reversed_by) {
        totals.all += amt;
        totals.count += 1;
        totals.by_mode[e.mode] += amt;
        totals[e.bucket === 'deposit' ? 'deposit' : 'rent'] += amt;
      }
      return { ...describe(e), amount: amt, tenant: { id: e.tenant_id, name: e.tenant_name } };
    });
    const todayTotal = list.filter((e) => e.date === today && !e.reversed).reduce((s, e) => s + e.amount, 0);
    res.json({ from, to, today, today_total: todayTotal, totals, entries: list });
  });

  // ── Deposit register ──────────────────────────────────────────────────
  r.get('/deposits', requirePermission('money.view'), async (req, res) => {
    const p = await pg(pool, req);
    const today = todayIndia();
    const { rows } = await pool.query(
      `SELECT t.id, t.name, t.status, t.move_in, t.notice_date, t.deposit_agreed,
              (SELECT r.room_no || '-' || b.bed_no FROM bed_stays s JOIN beds b ON b.id = s.bed_id
                 JOIN rooms r ON r.id = b.room_id WHERE s.tenant_id = t.id AND NOT s.voided
                ORDER BY s.from_date DESC LIMIT 1) AS bed_label
         FROM tenants t
        WHERE t.property_id = $1
          AND (t.status = 'active' OR EXISTS (SELECT 1 FROM ledger l WHERE l.tenant_id = t.id AND l.bucket = 'deposit'))
        ORDER BY lower(t.name)`,
      [p.id],
    );
    const bal = await balances(
      pool,
      rows.map((t) => t.id),
    );
    const totals = { agreed: 0, received: 0, held: 0, due: 0 };
    const list = rows
      .map((t) => {
        const b = bal.get(t.id);
        const agreed = t.status === 'active' ? t.deposit_agreed : 0;
        const row = {
          id: t.id,
          name: t.name,
          bed_label: t.bed_label,
          state:
            t.status !== 'active'
              ? t.status
              : t.move_in > today
                ? 'booked'
                : t.notice_date
                  ? 'notice'
                  : 'staying',
          agreed: t.deposit_agreed,
          received: b.depositReceived,
          held: b.deposit,
          due: Math.max(agreed - b.depositReceived, 0),
        };
        return row;
      })
      .filter((t) => t.agreed || t.received || t.held);
    for (const t of list) {
      if (t.state !== 'left' && t.state !== 'cancelled') totals.agreed += t.agreed;
      totals.received += t.received;
      totals.held += t.held;
      totals.due += t.due;
    }
    res.json({ totals, tenants: list });
  });

  return r;
}

/** The receipt behind a WhatsApp link: no sign-in, only that one receipt, never ID or phone details. */
export function publicReceiptRoutes({ pool }) {
  const r = express.Router();
  r.get('/:token', async (req, res) => {
    const token = req.params.token;
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw notFound('Receipt');
    const { rows } = await pool.query(
      'SELECT ledger_id, invoice_id, settlement_id FROM receipt_links WHERE token = $1 AND disabled_at IS NULL',
      [token],
    );
    if (!rows[0]) throw new AppError(404, 'NOT_FOUND', 'This link is not active. Ask your PG for a new one.');
    res.set('X-Robots-Tag', 'noindex, nofollow');
    res.set('Referrer-Policy', 'no-referrer');
    if (rows[0].settlement_id) {
      const { rows: st } = await pool.query('SELECT * FROM settlements WHERE id = $1', [
        rows[0].settlement_id,
      ]);
      const { settlementOf } = await import('./moveout.js'); // loaded here: moveout.js imports this file
      return res.json(await settlementOf(pool, st[0]));
    }
    if (rows[0].invoice_id) {
      const { rows: inv } = await pool.query('SELECT * FROM invoices WHERE id = $1', [rows[0].invoice_id]);
      return res.json(await invoiceOf(pool, inv[0]));
    }
    const { rows: e } = await pool.query(
      `SELECT ${ENTRY_COLS} FROM ledger l ${ENTRY_JOINS} WHERE l.id = $1`,
      [rows[0].ledger_id],
    );
    res.set('X-Robots-Tag', 'noindex, nofollow');
    res.set('Referrer-Policy', 'no-referrer');
    res.json({ type: 'receipt', ...(await receiptOf(pool, e[0])) });
  });
  return r;
}
