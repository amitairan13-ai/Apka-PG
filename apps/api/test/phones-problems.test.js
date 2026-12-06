// Phone numbers from any country (tenants, contacts, visitors, second numbers), and Problems:
// unexpected errors kept for the founder and sent as alerts.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import metadata from 'libphonenumber-js/metadata.min.json';
import { agent, newMobile, PASSWORD, signUpOwner, startTestApp } from './helpers.js';
import { anyMobile, indianMobile } from '../src/phone.js';
import * as web from '../../web/src/phone.js';
import { CALLING_CODES } from '../../web/src/callingCodes.js';
import { alertBody, createProblems, scrubText } from '../src/problems.js';
import { ensureFounder } from '../src/routes/founder.js';
import { todayIndia } from '../src/dates.js';

let s;
const alerts = [];
const fakeFetch = async (url, init) => {
  alerts.push({ url, body: JSON.parse(init.body) });
  return { ok: true, status: 204 };
};
const F_MOBILE = '9876500021';
const F_PASS = 'Founder#Pass2026';

before(async () => {
  s = await startTestApp(
    { ALERT_WEBHOOK_URL: 'https://discord.com/api/webhooks/1/abc', PUBLIC_URL: 'https://app.example.in' },
    { problems: (deps) => createProblems({ ...deps, fetchImpl: fakeFetch }) },
  );
  await ensureFounder(s.pool, { mobile: `+91${F_MOBILE}`, password: F_PASS, name: 'Amit' });
});
after(async () => s.stop());

async function pgWithBed(o) {
  const pg = `/properties/${o.propertyId}`;
  const floor = (await o.a.post(`${pg}/floors`, { name: 'G' })).body.id;
  const room = await o.a.post(`${pg}/rooms`, {
    floor_id: floor,
    room_nos: ['1'],
    sharing: 3,
    ac: false,
    balcony: false,
    attached_bath: false,
    rent_per_bed: 700000,
    elec_mode: 'none',
  });
  return { pg, beds: room.body.rooms[0].beds.map((b) => b.id) };
}

// ── Phone rules ─────────────────────────────────────────────────────────────

test('phone rules: Indian by default, any country with +, Indian sign-in rule unchanged', () => {
  assert.equal(anyMobile('98765 43210').e164, '+919876543210');
  assert.equal(anyMobile('+91 98765-43210').e164, '+919876543210');
  assert.equal(anyMobile('0091 98765 43210').e164, '+919876543210');
  assert.deepEqual(anyMobile('+971 50 123 4567'), { e164: '+971501234567', country: 'AE' });
  assert.deepEqual(anyMobile('0044 7400 123456'), { e164: '+447400123456', country: 'GB' });
  assert.equal(anyMobile('+1 415 555 2671').country, 'US');
  assert.equal(anyMobile('+977 981 234 5678').country, 'NP');
  for (const bad of ['447400123456', '+1 202 555', '+91 12345 67890', '+0 1234567', '+', '12345', 'abc'])
    assert.equal(anyMobile(bad), null, bad);
  assert.equal(indianMobile('+971501234567'), null);
});

test('phone rules: the app and the server agree', () => {
  assert.deepEqual(CALLING_CODES, metadata.country_calling_codes, 'country codes match the library');
  for (const v of ['98765 43210', '+91 98765-43210', '098765 43210', '0091 9876543210', '12345', '+44 7400'])
    assert.equal(web.indianMobile(v), indianMobile(v), v);
  assert.deepEqual(web.detectCountry('+971 50'), {
    country: 'AE',
    code: '971',
    name: 'United Arab Emirates',
  });
  assert.equal(web.detectCountry('0044 74').country, 'GB');
  assert.equal(web.detectCountry('+1 415').name, 'United States, Canada or the Caribbean');
  assert.equal(web.detectCountry('98765').country, 'IN');
  assert.equal(web.detectCountry('+'), null);
  // What the app shows in a form reads back as the same number on the server.
  for (const n of ['+919876543210', '+971501234567', '+447400123456', '+14155552671', '+9779812345678']) {
    assert.equal(anyMobile(web.phoneForInput(n))?.e164, n, n);
    assert.equal(anyMobile(web.formatPhone(n))?.e164, n, n);
  }
  assert.equal(web.formatPhone('+919876543210'), '+91 98765 43210');
  assert.equal(web.phoneDigits('+971501234567'), '971501234567');
});

test('tenants: foreign mobile, guardian and emergency numbers are kept in international form', async () => {
  const o = await signUpOwner(s.base);
  const { pg, beds } = await pgWithBed(o);
  const t = await o.a.post(`${pg}/tenants`, {
    name: 'Omar Dubai',
    mobile: '+971 50 123 4567',
    guardian_mobile: '+44 7400 123456',
    emergency_mobile: '98765 43210',
    move_in: todayIndia(),
    bed_id: beds[0],
    deposit_agreed: 0,
  });
  assert.equal(t.status, 201, JSON.stringify(t.body));
  assert.equal(t.body.mobile, '+971501234567');
  assert.equal(t.body.guardian_mobile, '+447400123456');
  assert.equal(t.body.emergency_mobile, '+919876543210');
  // The same number can't be used twice by current tenants of a PG, foreign or not.
  const again = await o.a.post(`${pg}/tenants`, {
    name: 'Someone Else',
    mobile: '00971501234567',
    move_in: todayIndia(),
    bed_id: beds[1],
    deposit_agreed: 0,
  });
  assert.equal(again.status, 409);
  const bad = await o.a.post(`${pg}/tenants`, {
    name: 'Wrong Number',
    mobile: '+1 202 555',
    move_in: todayIndia(),
    bed_id: beds[1],
    deposit_agreed: 0,
  });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error + JSON.stringify(bad.body.details), /foreign number starting with \+/);
  // Search across PGs finds them by the digits of a foreign number too.
  const found = await o.a.get('/all-pgs/search?q=50123');
  assert.ok(found.body.results.some((r) => r.name === 'Omar Dubai'));
  // Visitors may have foreign numbers as well.
  const v = await o.a.post(`${pg}/visitors`, { name: 'Visiting Uncle', mobile: '+1 415 555 2671' });
  assert.equal(v.status, 201, JSON.stringify(v.body));
  assert.equal(v.body.mobile, '+14155552671');
});

test('the database itself refuses a badly written number', async () => {
  const o = await signUpOwner(s.base);
  const { rows } = await s.pool.query('SELECT id FROM users WHERE mobile = $1', [`+91${o.mobile}`]);
  for (const bad of ['+9112345', '+91 9876543210', '9876543210', '+0123456789', `+91${o.mobile}`])
    await assert.rejects(
      s.pool.query('UPDATE users SET alt_mobile = $2 WHERE id = $1', [rows[0].id, bad]),
      /check constraint/,
      bad,
    );
  await s.pool.query('UPDATE users SET alt_mobile = $2 WHERE id = $1', [rows[0].id, '+971501234567']);
});

test('sign-in numbers stay Indian', async () => {
  const r = await agent(s.base).post('/auth/signup', {
    name: 'Foreign Owner',
    mobile: '+971 50 123 4567',
    password: PASSWORD,
    pg_name: 'Desert PG',
    city: 'Pune',
  });
  assert.equal(r.status, 400);
  const o = await signUpOwner(s.base);
  const staff = await o.a.post('/staff', {
    name: 'Foreign Staff',
    mobile: '+44 7400 123456',
    password: PASSWORD,
    access: [{ property_id: o.propertyId, role: 'caretaker' }],
  });
  assert.equal(staff.status, 400);
});

// ── Second number ───────────────────────────────────────────────────────────

test('second number: owners set their own; any country; never the main number; never for sign-in', async () => {
  const o = await signUpOwner(s.base);
  assert.equal((await o.a.get('/auth/me')).body.user.alt_mobile, null);
  const r = await o.a.patch('/auth/me', { alt_mobile: '+971 50 765 4321' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.user.alt_mobile, '+971507654321');
  assert.equal((await o.a.get('/auth/me')).body.user.alt_mobile, '+971507654321');
  const same = await o.a.patch('/auth/me', { alt_mobile: o.mobile });
  assert.equal(same.status, 400);
  assert.match(JSON.stringify(same.body), /already the main number/);
  assert.equal((await o.a.patch('/auth/me', { mobile: '9999999999' })).status, 400, 'main number not here');
  // Signing in with the second number doesn't work.
  const login = await agent(s.base).post('/auth/login', { mobile: '+971507654321', password: PASSWORD });
  assert.notEqual(login.status, 200);
  // Cleared with an empty value.
  assert.equal((await o.a.patch('/auth/me', { alt_mobile: '' })).body.user.alt_mobile, null);
});

test('second number: team members, set by whoever manages them; the founder sees the owner’s', async () => {
  const o = await signUpOwner(s.base);
  const add = await o.a.post('/staff', {
    name: 'Sunil Caretaker',
    mobile: newMobile(),
    alt_mobile: '+977 981 234 5678',
    password: PASSWORD,
    access: [{ property_id: o.propertyId, role: 'caretaker' }],
  });
  assert.equal(add.status, 201, JSON.stringify(add.body));
  assert.equal(add.body.alt_mobile, '+9779812345678');
  const edit = await o.a.patch(`/staff/${add.body.id}`, { alt_mobile: '98111 22233' });
  assert.equal(edit.status, 200, JSON.stringify(edit.body));
  assert.equal(edit.body.alt_mobile, '+919811122233');
  const same = await o.a.patch(`/staff/${add.body.id}`, { alt_mobile: add.body.mobile });
  assert.equal(same.status, 400);
  const sameAtStart = await o.a.post('/staff', {
    name: 'Same Twice',
    mobile: '9811133344',
    alt_mobile: '9811133344',
    password: PASSWORD,
    access: [{ property_id: o.propertyId, role: 'caretaker' }],
  });
  assert.equal(sameAtStart.status, 400);
  const list = await o.a.get('/staff?full=1');
  assert.equal(list.body.people.find((p) => p.id === add.body.id).alt_mobile, '+919811122233');

  await o.a.patch('/auth/me', { alt_mobile: '+44 7400 999888' });
  const f = agent(s.base);
  await f.post('/founder/login', { mobile: F_MOBILE, password: F_PASS });
  const acc = (await f.get('/founder/accounts')).body.accounts.find(
    (a) => a.owner_mobile === `+91${o.mobile}`,
  );
  assert.equal((await f.get(`/founder/accounts/${acc.id}`)).body.owner_alt_mobile, '+447400999888');
});

// ── Problems and alerts ─────────────────────────────────────────────────────

test('alerts: each service gets its own message format', () => {
  assert.deepEqual(Object.keys(alertBody('https://discord.com/api/webhooks/1/x', 'hi')), ['content']);
  assert.deepEqual(alertBody('https://api.telegram.org/bot1:x/sendMessage?chat_id=-100', 'hi'), {
    chat_id: '-100',
    text: 'hi',
  });
  assert.deepEqual(alertBody('https://hooks.slack.com/services/x', 'hi'), { text: 'hi' });
});

test('problems never keep personal details', () => {
  const out = scrubText(
    'Tenant +91 98765 43210 (ravi@example.com) id 7c9e6679-7425-40de-944b-e07fc1f90ae7 failed on 2026-12-06',
    500,
  );
  assert.ok(!/98765|ravi|7c9e6679|2026-12-06/.test(out), out);
  assert.match(out, /#.*\[email\].*:id/);
});

test('a server error is kept, grouped, alerted once an hour, and comes back after "fixed"', async () => {
  const o = await signUpOwner(s.base);
  alerts.length = 0;
  // Break something on purpose: the floors table disappears for a moment.
  await s.pool.query('ALTER TABLE floors RENAME TO floors_gone');
  try {
    for (let i = 0; i < 3; i++) {
      const r = await o.a.get(`/properties/${o.propertyId}/rooms`);
      assert.equal(r.status, 500);
      assert.equal(r.body.error, 'Something went wrong. Please try again.', 'no details to the user');
    }
  } finally {
    await s.pool.query('ALTER TABLE floors_gone RENAME TO floors');
  }
  await new Promise((r) => setTimeout(r, 200)); // recording happens after the answer is sent
  const { rows } = await s.pool.query("SELECT * FROM app_errors WHERE message LIKE '%floors%'");
  assert.equal(rows.length, 1, 'one problem, not three');
  assert.equal(rows[0].count, 3);
  assert.equal(rows[0].place, 'GET /api/properties/:id/rooms');
  assert.equal(alerts.length, 1, 'one alert, not three');
  assert.equal(alerts[0].url, 'https://discord.com/api/webhooks/1/abc');
  assert.match(alerts[0].body.content, /a problem on the server/);
  assert.match(alerts[0].body.content, /https:\/\/app\.example\.in\/founder\/problems/);

  const f = agent(s.base);
  await f.post('/founder/login', { mobile: F_MOBILE, password: F_PASS });
  const list = await f.get('/founder/problems');
  assert.equal(list.status, 200);
  assert.equal(list.body.alerts_on, true);
  const p = list.body.problems.find((x) => x.id === rows[0].id);
  assert.equal(p.count, 3);
  assert.equal((await f.post(`/founder/problems/${p.id}/fixed`)).status, 200);
  assert.ok((await f.get('/founder/problems')).body.problems.find((x) => x.id === p.id).fixed_at);
  assert.equal((await o.a.get('/founder/problems')).status, 401, 'customers can’t see problems');

  // It happens again after being marked fixed: open again, and an alert at once.
  await s.pool.query('ALTER TABLE floors RENAME TO floors_gone');
  try {
    await o.a.get(`/properties/${o.propertyId}/rooms`);
  } finally {
    await s.pool.query('ALTER TABLE floors_gone RENAME TO floors');
  }
  await new Promise((r) => setTimeout(r, 200));
  const back = (await f.get('/founder/problems')).body.problems.find((x) => x.id === p.id);
  assert.equal(back.fixed_at, null);
  assert.equal(back.count, 4);
  assert.equal(alerts.length, 2);
});

test('browser errors: kept as problems, short and limited per phone', async () => {
  const a = agent(s.base);
  const r = await a.post('/client-errors', {
    message: 'TypeError: x is undefined',
    place: '/tenants/:id',
    stack: 'TypeError: x is undefined\n    at Tenant (index.js:1:2)',
  });
  assert.equal(r.status, 204);
  await new Promise((r2) => setTimeout(r2, 200));
  const { rows } = await s.pool.query("SELECT * FROM app_errors WHERE source = 'browser'");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].place, '/tenants/:id');
  assert.equal((await a.post('/client-errors', { message: 'x'.repeat(5000) })).status, 400);
  for (let i = 0; i < 40; i++)
    await a.post('/client-errors', { message: `Different error ${'z'.repeat(i)}` });
  await new Promise((r2) => setTimeout(r2, 300));
  const n = (await s.pool.query("SELECT count(*)::int AS n FROM app_errors WHERE source = 'browser'")).rows[0]
    .n;
  assert.ok(n <= 30, `at most 30 per phone in 10 minutes (got ${n})`);
});

test('alerts: at most 20 an hour, even with many different problems', async () => {
  const sent = [];
  const p = createProblems({
    pool: s.pool,
    config: { alertWebhookUrl: 'https://hooks.slack.com/services/x' },
    fetchImpl: async (url, init) => (sent.push(init), { ok: true }),
  });
  for (let i = 0; i < 30; i++) await p.record({ message: `Burst problem ${'q'.repeat(i)}` });
  assert.equal(sent.length, 20);
});

test('alerts still go out when the database is down; a broken webhook never breaks the app', async () => {
  const sent = [];
  const down = { query: async () => Promise.reject(new Error('connect ECONNREFUSED')) };
  const p = createProblems({
    pool: down,
    config: { alertWebhookUrl: 'https://hooks.slack.com/services/x' },
    fetchImpl: async (url, init) => (sent.push(JSON.parse(init.body)), { ok: true }),
  });
  await p.record({ message: 'The database can’t be reached', place: 'health check' });
  await p.record({ message: 'The database can’t be reached', place: 'health check' });
  assert.equal(sent.length, 1, 'once an hour, remembered in memory');
  const broken = createProblems({
    pool: down,
    config: { alertWebhookUrl: 'https://hooks.slack.com/services/x' },
    fetchImpl: async () => {
      throw new Error('network down');
    },
  });
  await broken.record({ message: 'Anything' }); // must not throw
});

test('the error alert address must be https; the app source has no secrets', async () => {
  const { testConfig } = await import('./helpers.js');
  assert.throws(
    () => testConfig('postgres://u:p@localhost/x', { ALERT_WEBHOOK_URL: 'http://x.com/h' }),
    /https/,
  );
  const env = await readFile(new URL('../../../.env.example', import.meta.url), 'utf8');
  assert.match(env, /^ALERT_WEBHOOK_URL=$/m);
});
