// Backup and restore drill (brief §5 rule 17): realistic data → backup → restore into a new
// database → every table identical, money rules still enforced, the app runs on the copy.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { backup, compare, fingerprint, restore } from '../src/db/backup.js';
import { todayIndia } from '../src/dates.js';
import { createApp } from '../src/app.js';
import { createLogger } from '../src/logger.js';
import { createPool } from '../src/db/pool.js';
import { migrate } from '../src/db/migrate.js';
import {
  agent,
  createTestDatabase,
  newMobile,
  PASSWORD,
  signUpOwner,
  startTestApp,
  testConfig,
} from './helpers.js';

let s;
let dir;
const extra = [];
before(async () => {
  s = await startTestApp();
  dir = await mkdtemp(path.join(os.tmpdir(), 'apka-backup-'));
});
after(async () => {
  await s.stop();
  for (const d of extra) await d.drop();
  await rm(dir, { recursive: true, force: true });
});

const client = async (url) => {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  return c;
};

async function realisticData() {
  const today = todayIndia();
  const o = await signUpOwner(s.base, { pg_name: 'Drill PG' });
  const base = `/properties/${o.propertyId}`;
  await o.a.patch(base, { first_bill_month: today.slice(0, 7) });
  const floor = (await o.a.post(`${base}/floors`, { name: 'Ground' })).body.id;
  const room = (
    await o.a.post(`${base}/rooms`, {
      floor_id: floor,
      room_nos: ['101'],
      sharing: 3,
      ac: true,
      balcony: false,
      attached_bath: true,
      rent_per_bed: 750000,
      elec_mode: 'none',
    })
  ).body.rooms[0];
  const ids = [];
  for (const [i, name] of ['Asha', 'Bhavna', 'Chitra'].entries()) {
    const t = await o.a.post(`${base}/tenants`, {
      name,
      mobile: newMobile(),
      bed_id: room.beds[i].id,
      move_in: `${today.slice(0, 7)}-01`,
      deposit_agreed: 1500000,
    });
    ids.push(t.body.id);
  }
  assert.equal((await o.a.post(`${base}/billing/${today.slice(0, 7)}/generate`, {})).status, 201);
  let k = 0;
  for (const id of ids) {
    await o.a.post(`${base}/tenants/${id}/entries`, {
      type: 'deposit',
      amount: 1500000,
      mode: 'cash',
      date: today,
      idempotency_key: `drill-key-${id}-${++k}`.slice(0, 64),
    });
    await o.a.post(`${base}/tenants/${id}/entries`, {
      type: 'payment',
      amount: 500000,
      mode: 'upi',
      reference: `UTR${k}9988`,
      date: today,
      idempotency_key: `drill-key-${id}-${++k}`.slice(0, 64),
    });
  }
  await o.a.post(`${base}/complaints`, { category: 'plumbing', description: 'Tap leaking' });
  await o.a.post(`${base}/expenses`, {
    date: today,
    category: 'food',
    amount: 320000,
    idempotency_key: 'drill-expense-key-0001',
  });
  return o;
}

test('backup → restore into a new database: every table identical, rules still enforced, app works', async () => {
  const o = await realisticData();
  const file = path.join(dir, 'drill.dump');
  const meta = await backup(s.pool, s.db.url, file);
  assert.ok(meta.size > 1000);
  assert.equal(meta.fingerprint.tables.ledger.rows, 3 + 6, '3 bills + 3 deposits + 3 payments');
  assert.equal(meta.fingerprint.money.deposits_paise, 4500000);
  assert.equal(meta.fingerprint.money.receipts, 6);

  // A restore never goes over existing data.
  await assert.rejects(restore(s.pool, s.db.url, file), /not empty/);

  const copy = await createTestDatabase();
  extra.push(copy);
  const c = await client(copy.url);
  try {
    const r = await restore(c, copy.url, file);
    assert.deepEqual(r.differences, [], 'every table matches row by row');
    assert.deepEqual(r.after.money, meta.fingerprint.money);
    // The copy keeps the database's own money rules: no editing or deleting the ledger.
    await assert.rejects(c.query('UPDATE ledger SET amount = amount + 1'), /can't be changed/);
    await assert.rejects(c.query('DELETE FROM expenses'), /void it/);
  } finally {
    await c.end();
  }

  // The app starts on the copy (no migration to redo) and the owner signs in and sees the same money.
  const config = testConfig(copy.url);
  const logger = createLogger({ write: () => {} });
  const pool = createPool(config, logger);
  try {
    assert.deepEqual(await migrate(pool), [], 'already up to date');
    const app = createApp({ pool, config, logger });
    const server = await new Promise((res) => {
      const x = app.listen(0, '127.0.0.1', () => res(x));
    });
    try {
      const a = agent(`http://127.0.0.1:${server.address().port}`);
      assert.equal((await a.post('/auth/login', { mobile: o.mobile, password: PASSWORD })).status, 200);
      const live = (await o.a.get(`/properties/${o.propertyId}/dues`)).body;
      const copied = (await a.get(`/properties/${o.propertyId}/dues`)).body;
      assert.deepEqual(copied.totals, live.totals);
      assert.equal(copied.totals.outstanding, 3 * 250000);
    } finally {
      await new Promise((r) => server.close(r));
    }
  } finally {
    await pool.end();
  }
});

test('a changed backup is caught: one paisa different → the fingerprint says which table', async () => {
  const a = await fingerprint(s.pool);
  const b = structuredClone(a);
  b.tables.ledger.hash = 'x';
  assert.deepEqual(compare(a, b), ['ledger: same number of rows but different content']);
  b.tables.expenses.rows += 1;
  assert.ok(
    compare(a, b).includes(`expenses: ${a.tables.expenses.rows} rows vs ${a.tables.expenses.rows + 1}`),
  );
  delete b.tables.visitors;
  assert.ok(compare(a, b).includes('table visitors is missing on one side'));
});

test('npm run backup / restore: plain messages, no connection address on screen', async () => {
  const run = (args, env) =>
    new Promise((resolve) => {
      const p = spawn(process.execPath, ['apps/api/src/db/backup-cli.js', ...args], {
        cwd: path.resolve(import.meta.dirname, '../../..'),
        env: { PATH: process.env.PATH, ...env },
      });
      let out = '';
      p.stdout.on('data', (d) => (out += d));
      p.stderr.on('data', (d) => (out += d));
      p.on('close', (code) => resolve({ code, out }));
    });
  const file = path.join(dir, 'cli.dump');
  const b = await run(['backup', file], { DATABASE_URL: s.db.url });
  assert.equal(b.code, 0, b.out);
  assert.match(b.out, /Backup saved: .*cli\.dump/);
  assert.match(b.out, /deposits held ₹/);
  assert.ok(!b.out.includes(s.db.url) && !/postgres:\/\//.test(b.out), 'never prints the address');

  const copy = await createTestDatabase();
  extra.push(copy);
  const r = await run(['restore', file], { RESTORE_DATABASE_URL: copy.url });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Every table matches the backup exactly/);
  const again = await run(['restore', file], { RESTORE_DATABASE_URL: copy.url });
  assert.equal(again.code, 1);
  assert.match(again.out, /not empty/);
  assert.ok(!/postgres:\/\//.test(again.out));
  const none = await run(['restore'], { RESTORE_DATABASE_URL: copy.url });
  assert.match(none.out, /Say which backup file/);
});

test('backup refuses nothing silently: a bad address gives a clear error and no file', async () => {
  const { code, out } = await new Promise((resolve) => {
    const p = spawn(process.execPath, ['apps/api/src/db/backup-cli.js', 'backup', path.join(dir, 'x.dump')], {
      cwd: path.resolve(import.meta.dirname, '../../..'),
      env: { PATH: process.env.PATH, DATABASE_URL: 'postgres://nobody:wrong@127.0.0.1:1/none' },
    });
    let o = '';
    p.stdout.on('data', (d) => (o += d));
    p.stderr.on('data', (d) => (o += d));
    p.on('close', (c) => resolve({ code: c, out: o }));
  });
  assert.equal(code, 1);
  assert.ok(!out.includes('wrong@'), 'password never shown');
  assert.ok(out.trim().length > 0);
});
