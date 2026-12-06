// The founder panel: separate login, every customer as counts only, plans and the 30-day trial.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { agent, newMobile, PASSWORD, signUpOwner, startTestApp, testConfig } from './helpers.js';
import { ensureFounder } from '../src/routes/founder.js';
import { todayIndia } from '../src/dates.js';

let s;
const F_MOBILE = '9876500011';
const F_PASS = 'Founder#Pass2026';
before(async () => {
  s = await startTestApp();
  await ensureFounder(s.pool, { mobile: `+91${F_MOBILE}`, password: F_PASS, name: 'Amit' });
});
after(async () => s.stop());

async function founder() {
  const f = agent(s.base);
  const r = await f.post('/founder/login', { mobile: F_MOBILE, password: F_PASS });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return f;
}

test('settings: founder login needs both values; mobile written any common way', () => {
  const base = 'postgres://u:p@localhost:5432/x';
  assert.throws(() => testConfig(base, { FOUNDER_MOBILE: F_MOBILE }), /FOUNDER/);
  assert.throws(() => testConfig(base, { FOUNDER_MOBILE: '12345', FOUNDER_PASSWORD: F_PASS }), /10-digit/);
  assert.throws(
    () => testConfig(base, { FOUNDER_MOBILE: F_MOBILE, FOUNDER_PASSWORD: 'short' }),
    /10 characters/,
  );
  const c = testConfig(base, { FOUNDER_MOBILE: '98765 00011', FOUNDER_PASSWORD: F_PASS });
  assert.equal(c.founder.mobile, '+919876500011');
  assert.equal(testConfig(base).founder, null);
});

test('founder panel: separate login; customers can never open it', async () => {
  const o = await signUpOwner(s.base);
  assert.equal((await o.a.get('/founder/accounts')).status, 401, 'a customer cookie is not a founder login');
  assert.equal((await agent(s.base).get('/founder/accounts')).status, 401);
  assert.equal(
    (await agent(s.base).post('/founder/login', { mobile: o.mobile, password: PASSWORD })).status,
    401,
    'a customer’s password doesn’t open it either',
  );
  const f = await founder();
  assert.equal((await f.get('/founder/me')).body.founder.name, 'Amit');
  assert.equal((await f.get('/auth/me')).status, 401, 'and a founder login is not a customer login');
  await f.post('/founder/logout');
  assert.equal((await f.get('/founder/accounts')).status, 401);
});

test('founder login: 5 wrong tries lock it for 15 minutes', async () => {
  const bad = agent(s.base);
  for (let i = 0; i < 5; i++)
    assert.equal(
      (await bad.post('/founder/login', { mobile: '9876500099', password: 'Wrong#Pass1' })).status,
      401,
    );
  assert.equal(
    (await bad.post('/founder/login', { mobile: '9876500099', password: 'Wrong#Pass1' })).status,
    429,
  );
});

test('accounts: counts only — never a tenant’s name, mobile or payment', async () => {
  const o = await signUpOwner(s.base, { pg_name: `Sai PG ${newMobile()}`, city: 'Indore' });
  const pg = `/properties/${o.propertyId}`;
  const floor = (await o.a.post(`${pg}/floors`, { name: 'G' })).body.id;
  const room = await o.a.post(`${pg}/rooms`, {
    floor_id: floor,
    room_nos: ['1'],
    sharing: 2,
    ac: false,
    balcony: false,
    attached_bath: false,
    rent_per_bed: 600000,
    elec_mode: 'none',
  });
  const tenantMobile = newMobile();
  const t = await o.a.post(`${pg}/tenants`, {
    name: 'Secretname Tenant',
    mobile: tenantMobile,
    move_in: todayIndia(),
    bed_id: room.body.rooms[0].beds[0].id,
    deposit_agreed: 0,
  });
  assert.equal(t.status, 201);
  const f = await founder();
  const list = await f.get('/founder/accounts');
  assert.equal(list.status, 200);
  const mine = list.body.accounts.find((a) => a.owner_mobile === `+91${o.mobile}`);
  assert.equal(mine.pgs, 1);
  assert.equal(mine.beds, 2);
  assert.equal(mine.tenants, 1);
  assert.equal(mine.city, 'Indore');
  assert.equal(mine.plan, 'trial');
  assert.ok(mine.trial_days_left >= 29);
  const one = await f.get(`/founder/accounts/${mine.id}`);
  assert.equal(one.status, 200);
  for (const body of [list.body, one.body]) {
    const json = JSON.stringify(body);
    assert.ok(!json.includes('Secretname'), 'no tenant names');
    assert.ok(!json.includes(tenantMobile.slice(-6)), 'no tenant mobiles');
    assert.ok(!/password_hash|token/.test(json));
  }
});

test('plans: pause makes the customer read-only, every change is logged, trial can be extended', async () => {
  const o = await signUpOwner(s.base);
  const f = await founder();
  const id = (await f.get('/founder/accounts')).body.accounts.find(
    (a) => a.owner_mobile === `+91${o.mobile}`,
  ).id;
  const p = await f.patch(`/founder/accounts/${id}`, { plan: 'paused', note: 'Asked to stop for a month' });
  assert.equal(p.status, 200);
  assert.equal(p.body.plan, 'paused');
  const w = await o.a.patch(`/properties/${o.propertyId}`, { city: 'Goa' });
  assert.equal(w.body.code, 'ACCOUNT_PAUSED');
  assert.equal((await o.a.get(`/properties/${o.propertyId}`)).status, 200, 'still sees everything');
  await f.patch(`/founder/accounts/${id}`, { plan: 'paying' });
  assert.equal((await o.a.patch(`/properties/${o.propertyId}`, { city: 'Goa' })).status, 200);
  const before = (await f.get(`/founder/accounts/${id}`)).body.trial_ends_at;
  await f.patch(`/founder/accounts/${id}`, { extend_trial_days: 10 });
  const after = await f.get(`/founder/accounts/${id}`);
  assert.equal(new Date(after.body.trial_ends_at) - new Date(before), 10 * 86400000);
  assert.deepEqual(
    after.body.log.map((l) => l.action),
    ['trial_extended', 'plan', 'note', 'plan'],
  );
  assert.equal(after.body.note, 'Asked to stop for a month');
  assert.equal((await f.patch(`/founder/accounts/${id}`, { plan: 'free' })).status, 400);
  await assert.rejects(s.pool.query('DELETE FROM founder_log'), /can't be changed or deleted/);
});

test('founder password changed in the settings: the new one works, old sessions end', async () => {
  const f = await founder();
  await ensureFounder(s.pool, { mobile: `+91${F_MOBILE}`, password: 'Another#Pass2026', name: 'Amit' });
  assert.equal((await f.get('/founder/me')).status, 401);
  assert.equal(
    (await agent(s.base).post('/founder/login', { mobile: F_MOBILE, password: 'Another#Pass2026' })).status,
    200,
  );
  await ensureFounder(s.pool, { mobile: `+91${F_MOBILE}`, password: F_PASS, name: 'Amit' });
});
