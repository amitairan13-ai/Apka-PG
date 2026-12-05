import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { agent, newMobile, PASSWORD, signUpOwner, startTestApp } from './helpers.js';

let s;
before(async () => {
  s = await startTestApp();
});
after(async () => s.stop());

const fieldsOf = (r) => (r.body?.details?.fields || []).map((f) => f.field).sort();

test('sign up: creates account, owner and first PG, and signs in with a safe cookie', async () => {
  const a = agent(s.base);
  const m = newMobile();
  const r = await a.post('/auth/signup', {
    name: '  Ravi   Kumar ',
    mobile: `+91 ${m.slice(0, 5)}-${m.slice(5)}`,
    password: PASSWORD,
    pg_name: 'Shanti PG',
    city: 'Pune',
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.deepEqual(r.body.user.name, 'Ravi Kumar', 'spaces tidied');
  assert.equal(r.body.user.mobile, `+91${m}`, 'mobile stored in one format');
  assert.equal(r.body.user.role, 'owner');
  assert.equal(r.body.properties.length, 1);
  assert.equal(r.body.properties[0].name, 'Shanti PG');
  assert.ok(r.body.permissions.includes('staff.manage'));
  const cookie = r.headers.getSetCookie()[0];
  assert.match(cookie, /^apka_sid=/);
  assert.match(cookie, /HttpOnly/i);
  assert.match(cookie, /SameSite=Lax/i);
  assert.ok(!r.body.user.password_hash, 'password hash never sent');

  const me = await a.get('/auth/me');
  assert.equal(me.status, 200);
  assert.equal(me.body.user.mobile, `+91${m}`);

  // The raw cookie token is never stored, only its hash.
  const token = a.cookie.split('=')[1];
  const { rows } = await s.pool.query('SELECT count(*)::int AS n FROM sessions WHERE token_hash = $1', [
    token,
  ]);
  assert.equal(rows[0].n, 0);
});

test('sign up: clear messages for every bad field; duplicate mobile is a friendly 409', async () => {
  const a = agent(s.base);
  const bad = await a.post('/auth/signup', { name: ' ', mobile: '12345', password: 'short', pg_name: '' });
  assert.equal(bad.status, 400);
  assert.deepEqual(fieldsOf(bad), ['body.mobile', 'body.name', 'body.password', 'body.pg_name']);

  const weak = await a.post('/auth/signup', {
    name: 'A',
    mobile: newMobile(),
    password: '12345678',
    pg_name: 'X',
  });
  assert.equal(weak.status, 400);
  assert.match(JSON.stringify(weak.body), /too easy to guess/);

  const { mobile } = await signUpOwner(s.base);
  const dup = await agent(s.base).post('/auth/signup', {
    name: 'Other',
    mobile: `0${mobile}`,
    password: PASSWORD,
    pg_name: 'Other PG',
  });
  assert.equal(dup.status, 409);
  assert.deepEqual(fieldsOf(dup), ['body.mobile']);
  assert.match(dup.body.error, /already has an account/);
});

test('sign up: two taps at the same moment with the same mobile → one account, no error', async () => {
  const m = newMobile();
  const body = { name: 'Twin', mobile: m, password: PASSWORD, pg_name: 'Twin PG' };
  const rs = await Promise.all([
    agent(s.base).post('/auth/signup', body),
    agent(s.base).post('/auth/signup', body),
  ]);
  assert.deepEqual(rs.map((r) => r.status).sort(), [201, 409]);
  const { rows } = await s.pool.query(
    'SELECT count(*)::int AS n FROM accounts a JOIN users u ON u.account_id = a.id WHERE u.mobile = $1',
    [`+91${m}`],
  );
  assert.equal(rows[0].n, 1);
  const orphans = await s.pool.query(
    'SELECT count(*)::int AS n FROM accounts a WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.account_id = a.id)',
  );
  assert.equal(orphans.rows[0].n, 0, 'the losing sign-up left nothing behind');
});

test('sign in: same message for unknown mobile and wrong password; success works', async () => {
  const { mobile } = await signUpOwner(s.base);
  const a = agent(s.base);
  const unknown = await a.post('/auth/login', { mobile: newMobile(), password: PASSWORD });
  const wrong = await a.post('/auth/login', { mobile, password: 'Wrong#Pass1' });
  assert.equal(unknown.status, 401);
  assert.equal(wrong.status, 401);
  assert.equal(unknown.body.error, wrong.body.error, 'does not reveal which numbers are registered');
  const ok = await a.post('/auth/login', { mobile: `0${mobile}`, password: PASSWORD });
  assert.equal(ok.status, 200);
  assert.equal((await a.get('/auth/me')).status, 200);
});

test('sign in: 5 wrong passwords lock the number for 15 minutes, then it opens again', async () => {
  const { mobile } = await signUpOwner(s.base);
  const a = agent(s.base);
  for (let i = 0; i < 5; i++)
    assert.equal((await a.post('/auth/login', { mobile, password: `Nope#${i}xyz` })).status, 401);
  const locked = await a.post('/auth/login', { mobile, password: PASSWORD });
  assert.equal(locked.status, 429, 'even the right password waits');
  assert.match(locked.body.error, /Try again in 1[45] minutes/);
  // 16 minutes later…
  await s.pool.query(
    "UPDATE login_attempts SET created_at = created_at - interval '16 minutes' WHERE mobile = $1",
    [`+91${mobile}`],
  );
  assert.equal((await a.post('/auth/login', { mobile, password: PASSWORD })).status, 200);
});

test('sign out, sign out of all devices, expired and forged sessions', async () => {
  const { a, mobile } = await signUpOwner(s.base);
  const phone2 = agent(s.base);
  await phone2.post('/auth/login', { mobile, password: PASSWORD });
  const phone3 = agent(s.base);
  await phone3.post('/auth/login', { mobile, password: PASSWORD });

  assert.equal((await phone3.post('/auth/logout')).status, 200);
  assert.equal((await phone3.get('/auth/me')).status, 401);
  assert.equal(phone3.cookie, '', 'cookie cleared');
  assert.equal((await a.get('/auth/me')).status, 200, 'other phones still signed in');

  const all = await a.post('/auth/logout-all');
  assert.equal(all.status, 200);
  assert.equal(all.body.sessions_ended, 2);
  assert.equal((await a.get('/auth/me')).status, 401);
  assert.equal((await phone2.get('/auth/me')).status, 401);

  const b = agent(s.base);
  await b.post('/auth/login', { mobile, password: PASSWORD });
  await s.pool.query("UPDATE sessions SET expires_at = now() - interval '1 second' WHERE revoked_at IS NULL");
  assert.equal((await b.get('/auth/me')).status, 401, 'expired session refused');

  const forged = agent(s.base);
  forged.cookie = 'apka_sid=' + 'x'.repeat(43);
  assert.equal((await forged.get('/auth/me')).status, 401);
  forged.cookie = 'apka_sid=%E0%A4%A';
  assert.equal((await forged.get('/auth/me')).status, 401, 'garbage cookie is just "signed out"');
  assert.equal((await agent(s.base).post('/auth/logout')).status, 200, 'sign out when already out is fine');
});

test('change password: checks current one, ends other sessions, keeps this one', async () => {
  const { a, mobile } = await signUpOwner(s.base);
  const other = agent(s.base);
  await other.post('/auth/login', { mobile, password: PASSWORD });

  const wrong = await a.post('/auth/change-password', {
    current_password: 'nope',
    new_password: 'Naya#Pass99',
  });
  assert.equal(wrong.status, 400);
  assert.deepEqual(fieldsOf(wrong), ['body.current_password']);
  const same = await a.post('/auth/change-password', { current_password: PASSWORD, new_password: PASSWORD });
  assert.deepEqual(fieldsOf(same), ['body.new_password']);

  const ok = await a.post('/auth/change-password', {
    current_password: PASSWORD,
    new_password: 'Naya#Pass99',
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.other_sessions_ended, 1);
  assert.equal((await a.get('/auth/me')).status, 200);
  assert.equal((await other.get('/auth/me')).status, 401);
  assert.equal((await agent(s.base).post('/auth/login', { mobile, password: PASSWORD })).status, 401);
  assert.equal((await agent(s.base).post('/auth/login', { mobile, password: 'Naya#Pass99' })).status, 200);
});

test('requests from other websites and non-JSON changes are blocked', async () => {
  const { a } = await signUpOwner(s.base);
  const evil = await a.post('/properties', { name: 'Hacked' }, { Origin: 'https://evil.example' });
  assert.equal(evil.status, 403);
  const form = await a.call('POST', '/properties', 'name=Hacked', {
    'Content-Type': 'application/x-www-form-urlencoded',
  });
  assert.equal(form.status, 415);
  const sameSite = await a.post('/properties', { name: 'Fine PG' }, { Origin: s.base });
  assert.equal(sameSite.status, 201);
});

test('the activity log records sign-up, sign-in, failed sign-in and sign-out', async () => {
  const { a, mobile, profile } = await signUpOwner(s.base);
  await agent(s.base).post('/auth/login', { mobile, password: 'Wrong#Pass1' });
  await a.post('/auth/logout');
  await agent(s.base).post('/auth/login', { mobile, password: PASSWORD });
  const { rows } = await s.pool.query('SELECT action FROM audit_log WHERE user_id = $1 ORDER BY id', [
    profile.user.id,
  ]);
  assert.deepEqual(
    rows.map((r) => r.action),
    ['account.signup', 'auth.login_failed', 'auth.logout', 'auth.login'],
  );
  assert.ok(!s.logs.some((l) => /"level":"error"/.test(l)), 'no server errors');
});
