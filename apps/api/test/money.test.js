// Milestone 4: the money core (brief §5 rules 1, 2, 4, 9, 12, 15, 16) — payments, deposits,
// charges, credits, refunds, opening balances, reversals, receipts and their links.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { addDays, todayIndia } from '../src/dates.js';
import { amountInWords, financialYear, rupeesInWords } from '../src/ledger.js';
import { agent, newMobile, PASSWORD, signUpOwner, startTestApp } from './helpers.js';

let s;
before(async () => {
  s = await startTestApp();
});
after(async () => s.stop());

const today = todayIndia();
const fy = financialYear(today);
const key = () => randomBytes(12).toString('hex');
const fieldsOf = (r) => (r.body?.details?.fields || []).map((f) => f.field).sort();

/** Owner with a PG "Om Sai PG", room 101 (3 beds, ₹8,000) and room 102 (3 beds, ₹9,000). */
async function setup() {
  const o = await signUpOwner(s.base, { pg_name: `Om Sai PG ${newMobile()}` });
  const base = `/properties/${o.propertyId}`;
  const floor = (await o.a.post(`${base}/floors`, { name: 'Ground' })).body.id;
  const beds = [];
  for (const [no, rent] of [
    ['101', 800000],
    ['102', 900000],
  ]) {
    const r = await o.a.post(`${base}/rooms`, {
      floor_id: floor,
      room_nos: [no],
      sharing: 3,
      ac: false,
      balcony: false,
      attached_bath: true,
      rent_per_bed: rent,
      elec_mode: 'meter',
    });
    beds.push(...r.body.rooms[0].beds);
  }
  let next = 0;
  const tenant = async (extra = {}) => {
    const r = await o.a.post(`${base}/tenants`, {
      name: `Tenant ${next + 1}`,
      mobile: newMobile(),
      move_in: today,
      bed_id: beds[next++].id,
      deposit_agreed: 1600000,
      ...extra,
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body;
  };
  return { ...o, base, beds, tenant };
}

async function addStaff(o, role) {
  const mobile = newMobile();
  const r = await o.a.post('/staff', {
    name: `A ${role}`,
    mobile,
    role,
    password: PASSWORD,
    property_ids: [o.propertyId],
  });
  assert.equal(r.status, 201);
  const a = agent(s.base);
  await a.post('/auth/login', { mobile, password: PASSWORD });
  return a;
}

const entry = (a, base, tid, body) =>
  a.post(`${base}/tenants/${tid}/entries`, { date: today, idempotency_key: key(), ...body });
const pay = (a, base, tid, amount, extra = {}) =>
  entry(a, base, tid, { type: 'payment', amount, mode: 'cash', ...extra });

test('amounts in words (Indian style) and financial years', () => {
  assert.equal(rupeesInWords(0), 'Zero');
  assert.equal(rupeesInWords(8000), 'Eight Thousand');
  assert.equal(rupeesInWords(15), 'Fifteen');
  assert.equal(rupeesInWords(101), 'One Hundred One');
  assert.equal(rupeesInWords(1_25_000), 'One Lakh Twenty Five Thousand');
  assert.equal(rupeesInWords(10_00_000), 'Ten Lakh');
  assert.equal(
    rupeesInWords(1_23_45_678),
    'One Crore Twenty Three Lakh Forty Five Thousand Six Hundred Seventy Eight',
  );
  assert.equal(amountInWords(800000), 'Rupees Eight Thousand only');
  assert.equal(amountInWords(805050), 'Rupees Eight Thousand Fifty and Fifty Paise only');
  assert.equal(amountInWords(-1), 'Rupees Zero and One Paise only');
  assert.throws(() => rupeesInWords(1.5));
  assert.equal(financialYear('2026-04-01'), '26-27');
  assert.equal(financialYear('2027-03-31'), '26-27');
  assert.equal(financialYear('2026-03-31'), '25-26');
  assert.equal(financialYear('2099-12-31'), '99-00');
});

test('collect a payment: receipt numbered CODE/FY/0001, balance from entries, statement with running balance', async () => {
  const o = await setup();
  const { a, base } = o;
  const code = (await a.get(base)).body.receipt_code;
  assert.equal(code, 'OSP', 'initials of the PG name');
  const t = await o.tenant();

  await entry(a, base, t.id, { type: 'opening_dues', amount: 800000, date: '2026-01-31' });
  const p1 = await pay(a, base, t.id, 500000);
  assert.equal(p1.status, 201, JSON.stringify(p1.body));
  assert.equal(p1.body.receipt_no, `OSP/${fy}/0001`);
  assert.equal(p1.body.account.dues, 300000);
  const p2 = await pay(a, base, t.id, 300050, { mode: 'upi', reference: 'utr 4123 9876 5501' });
  assert.equal(p2.body.receipt_no, `OSP/${fy}/0002`);
  const acc = (await a.get(`${base}/tenants/${t.id}/account`)).body;
  assert.equal(acc.dues, -50, 'paid 50 paise in advance');
  assert.deepEqual(
    acc.entries.map((e) => [e.label, e.amount, e.balance, e.receipt_no]),
    [
      ['Payment', -300050, -50, `OSP/${fy}/0002`],
      ['Payment', -500000, 300000, `OSP/${fy}/0001`],
      ['Opening dues', 800000, 800000, null],
    ],
  );
  assert.equal(acc.entries[0].reference, 'UTR412398765501', 'reference tidied');

  const rc = (await a.get(`${base}/entries/${p2.body.id}/receipt`)).body;
  assert.equal(rc.receipt_no, `OSP/${fy}/0002`);
  assert.equal(rc.amount, 300050);
  assert.equal(rc.amount_words, 'Rupees Three Thousand and Fifty Paise only');
  assert.equal(rc.mode_label, 'UPI');
  assert.equal(rc.bed, '101-1');
  assert.equal(rc.received_by, 'Ravi Owner');
  assert.equal(rc.for, 'Rent and charges');
  assert.match(rc.pg.name, /^Om Sai PG/);
  assert.equal(rc.reversed, null);

  // A new receipt code is used from now on; old receipts keep their numbers.
  assert.equal((await a.patch(base, { receipt_code: ' sai ' })).body.receipt_code, 'SAI');
  assert.equal((await pay(a, base, t.id, 100)).body.receipt_no, `SAI/${fy}/0003`);
  assert.equal((await a.patch(base, { receipt_code: 'S1' })).status, 400);

  // Opening entries and charges get no receipt (no money changed hands); the receipt URL is 404.
  const opening = acc.entries[2];
  assert.equal((await a.get(`${base}/entries/${opening.id}/receipt`)).status, 404);

  // Every money action is in the activity log.
  const { rows } = await s.pool.query(
    "SELECT action FROM audit_log WHERE property_id = $1 AND action LIKE 'money.%' ORDER BY id",
    [o.propertyId],
  );
  assert.deepEqual(
    rows.map((r) => r.action),
    ['money.opening_dues', 'money.payment', 'money.payment', 'money.payment'],
  );
});

test('every field is checked: amount, mode, reference, date, note', async () => {
  const o = await setup();
  const { a, base } = o;
  const t = await o.tenant();
  const bad = async (body, field) => {
    const r = await entry(a, base, t.id, body);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.deepEqual(fieldsOf(r), [`body.${field}`], JSON.stringify(r.body));
  };
  await bad({ type: 'payment', amount: 0, mode: 'cash' }, 'amount');
  await bad({ type: 'payment', amount: -500, mode: 'cash' }, 'amount');
  await bad({ type: 'payment', amount: 10.5, mode: 'cash' }, 'amount');
  await bad({ type: 'payment', amount: 100_000_001, mode: 'cash' }, 'amount');
  await bad({ type: 'payment', amount: '500', mode: 'cash' }, 'amount');
  await bad({ type: 'payment', amount: 500 }, 'mode');
  await bad({ type: 'payment', amount: 500, mode: 'gold' }, 'mode');
  await bad({ type: 'payment', amount: 500, mode: 'upi' }, 'reference');
  await bad({ type: 'payment', amount: 500, mode: 'bank', reference: '   ' }, 'reference');
  await bad({ type: 'payment', amount: 500, mode: 'cheque', reference: 'no #1!' }, 'reference');
  await bad({ type: 'payment', amount: 500, mode: 'cash', date: addDays(today, 1) }, 'date');
  await bad({ type: 'payment', amount: 500, mode: 'cash', date: addDays(today, -61) }, 'date');
  await bad({ type: 'payment', amount: 500, mode: 'cash', date: '2026-02-30' }, 'date');
  await bad({ type: 'charge', amount: 500 }, 'note');
  await bad({ type: 'nonsense', amount: 500 }, 'type');
  const noKey = await a.post(`${base}/tenants/${t.id}/entries`, {
    type: 'payment',
    amount: 500,
    mode: 'cash',
    date: today,
  });
  assert.deepEqual(fieldsOf(noKey), ['body.idempotency_key']);
  assert.equal(
    (await pay(a, base, t.id, 500, { date: addDays(today, -60) })).status,
    201,
    '60 days back is fine',
  );
  assert.equal((await pay(a, base, t.id, 500, { mode: 'card' })).status, 201, 'card reference optional');
  assert.equal(
    (await entry(a, base, t.id, { type: 'charge', amount: 500, mode: 'cash', note: 'x' })).status,
    400,
  );
  assert.equal(
    (await entry(a, base, t.id, { type: 'opening_dues', amount: 500, date: '2019-04-01' })).status,
    201,
    'opening balances may be old',
  );
  // Another owner's tenant, or a tenant id that doesn't exist: not found.
  const other = await setup();
  const ot = await other.tenant();
  assert.equal((await pay(a, base, ot.id, 500)).status, 404);
  assert.equal((await pay(a, base, '00000000-0000-0000-0000-000000000000', 500)).status, 404);
});

test('rule 9: the same Save sent twice records one payment; a reused form for something else is refused', async () => {
  const o = await setup();
  const { a, base } = o;
  const t = await o.tenant();
  const k = key();
  const body = { type: 'payment', amount: 800000, mode: 'cash', date: today, idempotency_key: k };
  const first = await a.post(`${base}/tenants/${t.id}/entries`, body);
  const again = await a.post(`${base}/tenants/${t.id}/entries`, body);
  assert.equal(first.status, 201);
  assert.equal(again.status, 200);
  assert.equal(again.body.repeat, true);
  assert.equal(again.body.id, first.body.id);
  assert.equal(again.body.receipt_no, first.body.receipt_no);
  assert.equal(again.body.account.dues, -800000, 'paid once');
  const other = await a.post(`${base}/tenants/${t.id}/entries`, { ...body, amount: 1 });
  assert.equal(other.status, 409);
  const t2 = await o.tenant();
  assert.equal((await a.post(`${base}/tenants/${t2.id}/entries`, body)).status, 409);
});

test('rule 9: a UTR / cheque number is used once per PG — unless that payment was reversed', async () => {
  const o = await setup();
  const { a, base } = o;
  const t1 = await o.tenant();
  const t2 = await o.tenant();
  const first = await pay(a, base, t1.id, 800000, { mode: 'upi', reference: 'UTR777' });
  assert.equal(first.status, 201);
  const dup = await pay(a, base, t2.id, 800000, { mode: 'bank', reference: ' utr 777 ' });
  assert.equal(dup.status, 409);
  assert.deepEqual(fieldsOf(dup), ['body.reference']);
  assert.match(dup.body.error, new RegExp(`already on receipt OSP/${fy}/0001 \\(Tenant 1\\)`));
  // The same words as a cash note are fine (cash has no transfer number).
  assert.equal((await pay(a, base, t2.id, 100, { mode: 'cash', reference: 'UTR777' })).status, 201);
  // Entered for the wrong tenant: reverse, then enter it for the right one.
  assert.equal(
    (await a.post(`${base}/entries/${first.body.id}/reverse`, { reason: 'Wrong tenant' })).status,
    200,
  );
  assert.equal((await pay(a, base, t2.id, 800000, { mode: 'upi', reference: 'UTR777' })).status, 201);
  // Another PG may have the same UTR (different business).
  const other = await setup();
  const ot = await other.tenant();
  assert.equal(
    (await pay(other.a, other.base, ot.id, 100, { mode: 'upi', reference: 'UTR777' })).status,
    201,
  );
});

test('rule 2: reversal — reason required, both rows stay, once only, never a reversal of a reversal', async () => {
  const o = await setup();
  const { a, base } = o;
  const t = await o.tenant();
  const p = await pay(a, base, t.id, 800000, { mode: 'upi', reference: 'UTR1' });
  const noReason = await a.post(`${base}/entries/${p.body.id}/reverse`, { reason: '  ' });
  assert.deepEqual(fieldsOf(noReason), ['body.reason']);
  const r = await a.post(`${base}/entries/${p.body.id}/reverse`, { reason: 'Payment bounced' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.dues, 0);
  assert.deepEqual(
    r.body.entries.map((e) => [e.kind, e.amount, e.balance]),
    [
      ['reversal', 800000, 0],
      ['payment', -800000, -800000],
    ],
  );
  assert.equal(r.body.entries[0].label, `Reversal of OSP/${fy}/0001`);
  assert.equal(r.body.entries[0].note, 'Payment bounced');
  assert.deepEqual(r.body.entries[1].reversed.reason, 'Payment bounced');
  assert.equal((await a.post(`${base}/entries/${p.body.id}/reverse`, { reason: 'again' })).status, 409);
  assert.equal(
    (await a.post(`${base}/entries/${r.body.entries[0].id}/reverse`, { reason: 'undo' })).status,
    409,
    'a reversal is never reversed',
  );
  const rc = (await a.get(`${base}/entries/${p.body.id}/receipt`)).body;
  assert.equal(rc.reversed.reason, 'Payment bounced');
  // Reversals of charges and credits work the same way.
  const c = await entry(a, base, t.id, { type: 'charge', amount: 50000, note: 'Broken chair' });
  assert.equal(c.body.account.dues, 50000);
  const rc2 = await a.post(`${base}/entries/${c.body.id}/reverse`, { reason: 'Waived' });
  assert.equal(rc2.body.dues, 0);
  // Someone else's entry: not found.
  const other = await setup();
  assert.equal(
    (await other.a.post(`${other.base}/entries/${c.body.id}/reverse`, { reason: 'x' })).status,
    404,
  );
});

test('roles: caretaker collects only; owner and manager also charge, credit, refund, opening balances and reverse', async () => {
  const o = await setup();
  const { a, base } = o;
  const t = await o.tenant();
  const care = await addStaff(o, 'caretaker');
  const mgr = await addStaff(o, 'manager');
  // Caretaker: payments and deposits, today or yesterday only.
  assert.equal((await pay(care, base, t.id, 1000)).status, 201);
  assert.equal((await pay(care, base, t.id, 1000, { date: addDays(today, -1) })).status, 201);
  const old = await pay(care, base, t.id, 1000, { date: addDays(today, -2) });
  assert.deepEqual(fieldsOf(old), ['body.date']);
  assert.match(old.body.error, /today’s or yesterday’s/);
  assert.equal((await entry(care, base, t.id, { type: 'deposit', amount: 1000, mode: 'cash' })).status, 201);
  for (const type of ['charge', 'credit', 'opening_dues', 'opening_deposit', 'refund'])
    assert.equal(
      (
        await entry(care, base, t.id, {
          type,
          amount: 100,
          note: 'x',
          mode: type === 'refund' ? 'cash' : undefined,
        })
      ).status,
      403,
      type,
    );
  const p = await pay(care, base, t.id, 1000);
  assert.equal((await care.post(`${base}/entries/${p.body.id}/reverse`, { reason: 'x' })).status, 403);
  assert.equal((await care.post(`${base}/entries/${p.body.id}/link`)).status, 200, 'caretaker can share');
  assert.equal((await care.post(`${base}/entries/${p.body.id}/link/off`)).status, 403);
  assert.equal((await care.get(`${base}/payments`)).status, 200);
  assert.equal((await care.get(`${base}/deposits`)).status, 200);
  // Manager: everything here.
  assert.equal((await entry(mgr, base, t.id, { type: 'charge', amount: 100, note: 'Key copy' })).status, 201);
  assert.equal((await entry(mgr, base, t.id, { type: 'credit', amount: 100, note: 'Goodwill' })).status, 201);
  assert.equal((await mgr.post(`${base}/entries/${p.body.id}/reverse`, { reason: 'Typo' })).status, 200);
  // The profile lists the new permissions per role.
  const perms = (await care.get('/auth/me')).body.properties[0].permissions;
  assert.ok(perms.includes('money.collect') && !perms.includes('money.reverse'));
  void a;
});

test('rule 12: deposit is a separate bucket — up to the agreed amount, never below zero, register totals', async () => {
  const o = await setup();
  const { a, base } = o;
  const t = await o.tenant({ deposit_agreed: 1600000 });
  const d1 = await entry(a, base, t.id, { type: 'deposit', amount: 1000000, mode: 'upi', reference: 'DEP1' });
  assert.equal(d1.status, 201);
  assert.equal(d1.body.receipt_no, `OSP/${fy}/0001`, 'deposits get receipts from the same series');
  assert.equal(d1.body.account.dues, 0, 'a deposit never pays rent');
  assert.equal(d1.body.account.deposit_held, 1000000);
  assert.equal(d1.body.account.deposit_due, 600000);
  const tooMuch = await entry(a, base, t.id, { type: 'deposit', amount: 600001, mode: 'cash' });
  assert.deepEqual(fieldsOf(tooMuch), ['body.amount']);
  assert.match(tooMuch.body.error, /₹6,000/);
  assert.equal((await entry(a, base, t.id, { type: 'opening_deposit', amount: 600000 })).status, 201);
  const full = (await a.get(`${base}/tenants/${t.id}/account`)).body;
  assert.equal(full.deposit_held, 1600000);
  assert.equal(full.deposit_due, 0);
  assert.equal(full.entries[0].label, 'Deposit already held');
  assert.equal(full.entries[0].receipt_no, null);
  // Receipt says what it was for.
  assert.equal((await a.get(`${base}/entries/${d1.body.id}/receipt`)).body.for, 'Security deposit');

  const t2 = await o.tenant({ deposit_agreed: 900000 });
  await pay(a, base, t2.id, 200000);
  const reg = (await a.get(`${base}/deposits`)).body;
  assert.deepEqual(
    reg.tenants.map((x) => [x.name, x.agreed, x.received, x.held, x.due]),
    [
      ['Tenant 1', 1600000, 1600000, 1600000, 0],
      ['Tenant 2', 900000, 0, 0, 900000],
    ],
  );
  assert.deepEqual(reg.totals, { agreed: 2500000, received: 1600000, held: 1600000, due: 900000 });
});

test('booking cancelled: deposit refunded, kept as a cancellation charge, or split — owner or manager only', async () => {
  const o = await setup();
  const { a, base } = o;
  const later = addDays(today, 10);
  const care = await addStaff(o, 'caretaker');

  const b1 = await o.tenant({ move_in: later, deposit_agreed: 1000000 });
  await entry(a, base, b1.id, { type: 'deposit', amount: 1000000, mode: 'cash' });
  const cancel = (who, t, body) =>
    who.post(`${base}/tenants/${t.id}/cancel`, { version: t.version, reason: 'Plans changed', ...body });
  const byCare = await cancel(care, b1, { deposit_refund: 0 });
  assert.equal(byCare.status, 403);
  assert.match(byCare.body.error, /deposit of ₹10,000 is held/);
  const noChoice = await cancel(a, b1, {});
  assert.deepEqual(fieldsOf(noChoice), ['body.deposit_refund']);
  const tooMuch = await cancel(a, b1, { deposit_refund: 1000001, refund_mode: 'cash' });
  assert.deepEqual(fieldsOf(tooMuch), ['body.deposit_refund']);
  const noRef = await cancel(a, b1, { deposit_refund: 600000, refund_mode: 'upi' });
  assert.deepEqual(fieldsOf(noRef), ['body.refund_reference']);
  const ok = await cancel(a, b1, { deposit_refund: 600000, refund_mode: 'upi', refund_reference: 'RF1' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.state, 'cancelled');
  const acc = (await a.get(`${base}/tenants/${b1.id}/account`)).body;
  assert.equal(acc.deposit_held, 0);
  assert.equal(acc.dues, 0);
  assert.deepEqual(
    acc.entries.map((e) => [e.bucket, e.kind, e.amount]).sort(),
    [
      ['deposit', 'depadj', -400000],
      ['deposit', 'deprefund', -600000],
      ['deposit', 'depin', 1000000],
      ['dues', 'charge', 400000],
      ['dues', 'depadj', -400000],
    ].sort(),
  );
  // Nothing more can be recorded for a cancelled entry.
  assert.equal((await pay(a, base, b1.id, 100)).status, 409);

  // Keep it all.
  const b2 = await o.tenant({ move_in: later, deposit_agreed: 500000 });
  await entry(a, base, b2.id, { type: 'deposit', amount: 500000, mode: 'cash' });
  assert.equal((await cancel(a, b2, { deposit_refund: 0 })).status, 200);
  assert.equal((await a.get(`${base}/tenants/${b2.id}/account`)).body.deposit_held, 0);

  // A booking without a deposit: a caretaker can still cancel it.
  const b3 = await o.tenant({ move_in: later });
  assert.equal((await cancel(care, b3, {})).status, 200);

  // Dues or an advance must be cleared first.
  const b4 = await o.tenant({ move_in: later });
  await entry(a, base, b4.id, { type: 'charge', amount: 5000, note: 'Booking fee' });
  assert.match((await cancel(a, b4, {})).body.error, /owes ₹50/);
  await pay(a, base, b4.id, 15000);
  const adv = await cancel(a, b4, {});
  assert.equal(adv.status, 409);
  assert.match(adv.body.error, /paid ₹100 in advance/);
  const refund = await entry(a, base, b4.id, { type: 'refund', amount: 10001, mode: 'cash' });
  assert.deepEqual(fieldsOf(refund), ['body.amount']);
  assert.equal((await entry(a, base, b4.id, { type: 'refund', amount: 10000, mode: 'cash' })).status, 201);
  assert.equal((await cancel(a, (await a.get(`${base}/tenants/${b4.id}`)).body, {})).status, 200);
  const noAdvance = await entry(a, base, b3.id, { type: 'refund', amount: 1, mode: 'cash' });
  assert.equal(noAdvance.status, 409, 'cancelled');
});

test('a deposit can’t be reversed after it was refunded (would go below zero)', async () => {
  const o = await setup();
  const { a, base } = o;
  const t = await o.tenant({ move_in: addDays(today, 5), deposit_agreed: 300000 });
  const d = await entry(a, base, t.id, { type: 'deposit', amount: 300000, mode: 'cash' });
  await a.post(`${base}/tenants/${t.id}/cancel`, {
    version: t.version,
    reason: 'x',
    deposit_refund: 300000,
    refund_mode: 'cash',
  });
  const r = await a.post(`${base}/entries/${d.body.id}/reverse`, { reason: 'x' });
  assert.equal(r.status, 409);
  assert.match(r.body.error, /Reverse the deposit refund first/);
  const acc = (await a.get(`${base}/tenants/${t.id}/account`)).body;
  const refund = acc.entries.find((e) => e.kind === 'deprefund');
  assert.equal(
    (await a.post(`${base}/entries/${refund.id}/reverse`, { reason: 'Not refunded yet' })).status,
    200,
  );
  assert.equal((await a.post(`${base}/entries/${d.body.id}/reverse`, { reason: 'x' })).status, 200);
  assert.equal((await a.get(`${base}/tenants/${t.id}/account`)).body.deposit_held, 0);
});

test('the database itself refuses edits, deletes, wrong signs, bad reversals and a negative deposit', async () => {
  const o = await setup();
  const t = await o.tenant();
  const p = await pay(o.a, o.base, t.id, 800000);
  const id = p.body.id;
  const refused = async (sql, params, re) => {
    await assert.rejects(s.pool.query(sql, params), re, sql);
  };
  await refused('UPDATE ledger SET amount = -1 WHERE id = $1', [id], /can't be changed or deleted/);
  await refused('DELETE FROM ledger WHERE id = $1', [id], /can't be changed or deleted/);
  await refused('TRUNCATE ledger CASCADE', [], /can't be changed or deleted|cannot truncate/);
  const { rows } = await s.pool.query('SELECT * FROM ledger WHERE id = $1', [id]);
  const e = rows[0];
  const ins = (over) => {
    const r = { ...e, group_id: e.id, receipt_no: null, idempotency_key: null, reverses_id: null, ...over };
    return s.pool.query(
      `INSERT INTO ledger (account_id, property_id, tenant_id, group_id, bucket, kind, amount, entry_date, mode,
                           receipt_no, reverses_id, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [
        r.account_id,
        r.property_id,
        r.tenant_id,
        r.group_id,
        r.bucket,
        r.kind,
        r.amount,
        r.entry_date,
        r.mode,
        r.receipt_no,
        r.reverses_id,
        r.created_by,
      ],
    );
  };
  await assert.rejects(ins({ amount: 800000, receipt_no: 'X/1' }), /check/, 'payment with + sign');
  await assert.rejects(ins({ amount: 0, receipt_no: 'X/2' }), /check/, 'zero');
  await assert.rejects(ins({ amount: 100_000_001 * -1, receipt_no: 'X/3' }), /check/, 'too large');
  await assert.rejects(ins({ receipt_no: null }), /check/, 'payment without a receipt');
  await assert.rejects(ins({ mode: null, receipt_no: 'X/4' }), /check/, 'payment without a mode');
  await assert.rejects(ins({ receipt_no: e.receipt_no }), /ledger_receipt_no/, 'receipt number twice');
  await assert.rejects(ins({ bucket: 'deposit', kind: 'depin', amount: -5, receipt_no: 'X/5' }), /check/);
  await assert.rejects(ins({ kind: 'reversal', mode: null, amount: 1, reverses_id: id }), /exactly undo/);
  await assert.rejects(
    ins({ kind: 'reversal', mode: null, amount: 800000, reverses_id: id, bucket: 'deposit' }),
    /exactly undo/,
  );
  await assert.rejects(ins({ bucket: 'deposit', kind: 'deprefund', amount: -1 }), /below zero/);
  // A different tenant's id with this PG's id: refused by the composite foreign key.
  const other = await setup();
  const ot = await other.tenant();
  await assert.rejects(ins({ tenant_id: ot.id, receipt_no: 'X/6' }), /foreign key/);
  // One correct reversal is accepted; a second one is refused.
  await ins({ kind: 'reversal', mode: null, amount: 800000, reverses_id: id });
  await assert.rejects(ins({ kind: 'reversal', mode: null, amount: 800000, reverses_id: id }), /reverses_id/);
});

test('at the same moment: 10 double taps → 1 payment; same UTR twice → 1; two reversals → 1', async () => {
  const o = await setup();
  const { a, base } = o;
  const t = await o.tenant();
  const k = key();
  const body = { type: 'payment', amount: 700000, mode: 'cash', date: today, idempotency_key: k };
  const taps = await Promise.all(
    Array.from({ length: 10 }, () => a.post(`${base}/tenants/${t.id}/entries`, body)),
  );
  assert.deepEqual(taps.map((r) => r.status).sort(), [200, 200, 200, 200, 200, 200, 200, 200, 200, 201]);
  assert.equal(new Set(taps.map((r) => r.body.id)).size, 1);
  assert.equal((await a.get(`${base}/tenants/${t.id}/account`)).body.dues, -700000);

  const t2 = await o.tenant();
  const t3 = await o.tenant();
  const same = await Promise.all(
    [t2, t3].map((x) => pay(a, base, x.id, 500000, { mode: 'upi', reference: 'UTR-SAME-1' })),
  );
  assert.deepEqual(same.map((r) => r.status).sort(), [201, 409]);

  const p = await pay(a, base, t2.id, 1000);
  const rev = await Promise.all(
    Array.from({ length: 2 }, () => a.post(`${base}/entries/${p.body.id}/reverse`, { reason: 'Twice' })),
  );
  assert.deepEqual(rev.map((r) => r.status).sort(), [200, 409]);
  const { rows } = await s.pool.query('SELECT count(*)::int AS n FROM ledger WHERE reverses_id = $1', [
    p.body.id,
  ]);
  assert.equal(rows[0].n, 1);
});

test('at the same moment: 50 payments by several staff get receipt numbers 1–50, no gaps, no repeats', async () => {
  const o = await setup();
  const { a, base } = o;
  const staff = [a, await addStaff(o, 'manager'), await addStaff(o, 'caretaker')];
  const tenants = [];
  for (let i = 0; i < 6; i++) tenants.push(await o.tenant());
  const res = await Promise.all(
    Array.from({ length: 50 }, (_, i) => pay(staff[i % 3], base, tenants[i % 6].id, 1000 + i)),
  );
  assert.deepEqual(
    res.map((r) => r.status),
    Array(50).fill(201),
    JSON.stringify(res.find((r) => r.status !== 201)?.body),
  );
  const nos = res.map((r) => Number(r.body.receipt_no.split('/')[2])).sort((x, y) => x - y);
  assert.deepEqual(
    nos,
    Array.from({ length: 50 }, (_, i) => i + 1),
  );
  // Balances add up to exactly what was paid.
  const total = res.reduce((sum, _r, i) => sum + 1000 + i, 0);
  const { rows } = await s.pool.query('SELECT sum(amount)::bigint AS s FROM ledger WHERE property_id = $1', [
    o.propertyId,
  ]);
  assert.equal(rows[0].s, -total);
});

test('random histories: 1,000 random money steps — balances always equal the sum of entries', async () => {
  const o = await setup();
  const { a, base } = o;
  const tenants = [];
  for (let i = 0; i < 4; i++) tenants.push(await o.tenant({ deposit_agreed: 5_000_000 }));
  // A tiny model of what the balances must be, kept by this test independently of the server.
  const model = new Map(tenants.map((t) => [t.id, { dues: 0, deposit: 0, received: 0, live: [] }]));
  let seed = 20261205;
  const rnd = (n) => {
    seed = (seed * 1103515245 + 12345) % 2 ** 31;
    return seed % n;
  };
  const kinds = ['payment', 'deposit', 'charge', 'credit', 'refund', 'reverse', 'opening_dues'];
  let ok = 0;
  for (let step = 0; step < 1000; step++) {
    const t = tenants[rnd(tenants.length)];
    const m = model.get(t.id);
    const kind = kinds[rnd(kinds.length)];
    const amount = 1 + rnd(2_000_000);
    let r;
    if (kind === 'reverse') {
      if (!m.live.length) continue;
      const pick = m.live[rnd(m.live.length)];
      r = await a.post(`${base}/entries/${pick.id}/reverse`, { reason: `step ${step}` });
      const wouldGoNegative = pick.bucket === 'deposit' && m.deposit - pick.amount < 0;
      if (wouldGoNegative) {
        assert.equal(r.status, 409, `step ${step}`);
        continue;
      }
      assert.equal(r.status, 200, `step ${step}: ${JSON.stringify(r.body)}`);
      m[pick.bucket] -= pick.amount;
      if (pick.kind === 'depin') m.received -= pick.amount;
      m.live = m.live.filter((x) => x !== pick);
    } else {
      const mode = kind === 'payment' || kind === 'deposit' || kind === 'refund' ? 'cash' : undefined;
      r = await entry(a, base, t.id, {
        type: kind,
        amount,
        mode,
        note: kind === 'charge' || kind === 'credit' ? 'random' : undefined,
      });
      const refused =
        (kind === 'deposit' && amount > 5_000_000 - m.received) || (kind === 'refund' && amount > -m.dues);
      if (refused) {
        assert.equal(r.status, 400, `step ${step} ${kind}: ${JSON.stringify(r.body)}`);
        continue;
      }
      assert.equal(r.status, 201, `step ${step} ${kind}: ${JSON.stringify(r.body)}`);
      const sign = { payment: -1, deposit: 1, charge: 1, credit: -1, refund: 1, opening_dues: 1 }[kind];
      const bucket = kind === 'deposit' ? 'deposit' : 'dues';
      m[bucket] += sign * amount;
      if (kind === 'deposit') m.received += amount;
      m.live.push({
        id: r.body.id,
        bucket,
        amount: sign * amount,
        kind: kind === 'deposit' ? 'depin' : kind,
      });
    }
    ok++;
    const acc = kind === 'reverse' ? r.body : r.body.account;
    assert.equal(acc.dues, m.dues, `dues after step ${step}`);
    assert.equal(acc.deposit_held, m.deposit, `deposit after step ${step}`);
    assert.ok(acc.deposit_held >= 0);
    assert.equal(acc.deposit_received, m.received);
    // The running balance of the newest row equals the balance.
    const newestDues = acc.entries.find((e) => e.bucket === 'dues');
    if (newestDues) assert.equal(newestDues.balance, acc.dues);
  }
  assert.ok(ok > 700, `${ok} steps saved`);
  // Every reversed entry and its reversal add up to exactly zero.
  const { rows } = await s.pool.query(
    `SELECT count(*)::int AS n FROM ledger r JOIN ledger o ON o.id = r.reverses_id WHERE r.amount + o.amount <> 0`,
  );
  assert.equal(rows[0].n, 0);
  for (const t of tenants) {
    const { rows: sums } = await s.pool.query(
      "SELECT coalesce(sum(amount) FILTER (WHERE bucket='dues'),0)::bigint AS d, coalesce(sum(amount) FILTER (WHERE bucket='deposit'),0)::bigint AS p FROM ledger WHERE tenant_id = $1",
      [t.id],
    );
    assert.deepEqual([sums[0].d, sums[0].p], [model.get(t.id).dues, model.get(t.id).deposit]);
  }
});

test('payments list: last 30 days by default, totals by mode leave out reversed, search', async () => {
  const o = await setup();
  const { a, base } = o;
  const t1 = await o.tenant({ name: 'Priya Nair' });
  const t2 = await o.tenant({ name: 'Rahul Verma' });
  await pay(a, base, t1.id, 800000, { mode: 'upi', reference: 'UTR55' });
  await pay(a, base, t2.id, 900000, { mode: 'cash', date: addDays(today, -3) });
  await entry(a, base, t2.id, { type: 'deposit', amount: 500000, mode: 'bank', reference: 'NEFT9' });
  const bad = await pay(a, base, t1.id, 100, { mode: 'card' });
  await a.post(`${base}/entries/${bad.body.id}/reverse`, { reason: 'Test' });
  await pay(a, base, t1.id, 300, { mode: 'cash', date: addDays(today, -45) });

  const list = (await a.get(`${base}/payments`)).body;
  assert.equal(list.to, today);
  assert.equal(list.from, addDays(today, -29));
  assert.equal(list.entries.length, 4, 'the 45-day-old payment is outside');
  assert.deepEqual(list.totals.by_mode, { cash: 900000, upi: 800000, bank: 500000, card: 0, cheque: 0 });
  assert.equal(list.totals.all, 2200000);
  assert.equal(list.totals.rent, 1700000);
  assert.equal(list.totals.deposit, 500000);
  assert.equal(list.today_total, 1300000);
  assert.ok(list.entries.find((e) => e.mode === 'card').reversed);
  const search = async (q) =>
    (await a.get(`${base}/payments?q=${encodeURIComponent(q)}`)).body.entries.length;
  assert.equal(await search('priya'), 2);
  assert.equal(await search('utr 55'), 1);
  assert.equal(await search(`/${fy}/0003`), 1);
  assert.equal(await search('%'), 0, 'wildcards are plain text');
  const wide = (await a.get(`${base}/payments?from=${addDays(today, -60)}&to=${today}`)).body;
  assert.equal(wide.entries.length, 5);
  assert.equal((await a.get(`${base}/payments?from=${today}&to=${addDays(today, -1)}`)).status, 400);
  assert.equal((await a.get(`${base}/payments?from=2020-01-01&to=${today}`)).status, 400);
});

test('receipt link: opens without sign-in, shows only that receipt, can be switched off; other owners get 404', async () => {
  const o = await setup();
  const { a, base } = o;
  const t = await o.tenant({ name: 'Priya Nair', id_type: 'aadhaar', id_number: '123456789012' });
  const p = await pay(a, base, t.id, 800000, { mode: 'upi', reference: 'UTR9' });
  const link = await a.post(`${base}/entries/${p.body.id}/link`);
  assert.equal(link.status, 200);
  assert.match(link.body.token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(
    (await a.post(`${base}/entries/${p.body.id}/link`)).body.token,
    link.body.token,
    'same link again',
  );

  const anon = agent(s.base);
  const pub = await anon.get(`/r/${link.body.token}`);
  assert.equal(pub.status, 200);
  assert.equal(pub.body.receipt_no, `OSP/${fy}/0001`);
  assert.equal(pub.body.tenant.name, 'Priya Nair');
  assert.equal(pub.headers.get('x-robots-tag'), 'noindex, nofollow');
  const text = JSON.stringify(pub.body);
  assert.doesNotMatch(text, /\+91|9012|mobile|link/, 'no phone numbers, ID or link details');
  assert.equal((await anon.get(`/r/${'A'.repeat(43)}`)).status, 404);
  assert.equal((await anon.get('/r/short')).status, 404);
  assert.equal((await anon.get(`${base}/entries/${p.body.id}/receipt`)).status, 401);

  // Reversed: the link still opens and says so (reason kept private).
  await a.post(`${base}/entries/${p.body.id}/reverse`, { reason: 'Bounced' });
  const rev = (await anon.get(`/r/${link.body.token}`)).body;
  assert.equal(rev.reversed.date, today);
  assert.equal(rev.reversed.reason, null);

  // Switched off: dead. Sharing again makes a new code; the old one stays dead.
  assert.equal((await a.post(`${base}/entries/${p.body.id}/link/off`)).status, 200);
  assert.equal((await anon.get(`/r/${link.body.token}`)).status, 404);
  const again = await a.post(`${base}/entries/${p.body.id}/link`);
  assert.notEqual(again.body.token, link.body.token);
  assert.equal((await anon.get(`/r/${link.body.token}`)).status, 404);
  assert.equal((await anon.get(`/r/${again.body.token}`)).status, 200);

  // Another owner can't see, share or switch off this receipt.
  const other = await setup();
  for (const path of [`/entries/${p.body.id}/receipt`, `/tenants/${t.id}/account`])
    assert.equal((await other.a.get(other.base + path)).status, 404, path);
  assert.equal((await other.a.post(`${other.base}/entries/${p.body.id}/link`)).status, 404);
  assert.equal((await other.a.post(`${other.base}/entries/${p.body.id}/link/off`)).status, 404);
  assert.equal((await other.a.get(`${base}/entries/${p.body.id}/receipt`)).status, 404);
  // A charge has no receipt and no link.
  const c = await entry(a, base, t.id, { type: 'charge', amount: 100, note: 'x' });
  assert.equal((await a.post(`${base}/entries/${c.body.id}/link`)).status, 404);
});

test('bed map and tenant list show who owes money', async () => {
  const o = await setup();
  const { a, base } = o;
  const t1 = await o.tenant();
  const t2 = await o.tenant();
  await entry(a, base, t1.id, { type: 'opening_dues', amount: 400000 });
  await entry(a, base, t2.id, { type: 'deposit', amount: 1000, mode: 'cash' });
  const map = (await a.get(`${base}/rooms`)).body;
  const beds = map.rooms.flatMap((r) => r.beds);
  assert.equal(beds.find((b) => b.tenant?.id === t1.id).dues, true);
  assert.equal(beds.find((b) => b.tenant?.id === t2.id).dues, false, 'a deposit is not dues');
  const list = (await a.get(`${base}/tenants`)).body;
  assert.deepEqual(
    list.map((t) => [t.name, t.dues, t.deposit_held]),
    [
      ['Tenant 1', 400000, 0],
      ['Tenant 2', 0, 1000],
    ],
  );
});

test('no server errors during the money tests', () => {
  assert.ok(
    !s.logs.some((l) => /"level":"error"/.test(l)),
    'no server errors:\n' + s.logs.filter((l) => /"level":"error"/.test(l)).join('\n'),
  );
});
