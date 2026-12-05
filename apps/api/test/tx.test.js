import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createPool } from '../src/db/pool.js';
import { withTransaction } from '../src/db/tx.js';
import { createTestDatabase, testConfig } from './helpers.js';

let db, pool;
before(async () => {
  db = await createTestDatabase();
  pool = createPool(testConfig(db.url));
  await pool.query('CREATE TABLE counter (id int PRIMARY KEY, n int NOT NULL)');
  await pool.query('INSERT INTO counter VALUES (1, 0)');
});
after(async () => {
  await pool.end();
  await db.drop();
});

test('all-or-nothing: an error undoes every query in the unit', async () => {
  await assert.rejects(
    withTransaction(pool, async (c) => {
      await c.query('UPDATE counter SET n = n + 100 WHERE id = 1');
      throw new Error('stop half-way');
    }),
    /stop half-way/,
  );
  const { rows } = await pool.query('SELECT n FROM counter WHERE id = 1');
  assert.equal(rows[0].n, 0);
});

test('20 people saving at the same moment: no lost update, nothing fails', async () => {
  await pool.query('UPDATE counter SET n = 0 WHERE id = 1');
  const jobs = Array.from({ length: 20 }, () =>
    withTransaction(
      pool,
      async (c) => {
        const { rows } = await c.query('SELECT n FROM counter WHERE id = 1');
        await c.query('UPDATE counter SET n = $1 WHERE id = 1', [rows[0].n + 1]);
      },
      { retries: 50 },
    ),
  );
  await Promise.all(jobs);
  const { rows } = await pool.query('SELECT n FROM counter WHERE id = 1');
  assert.equal(rows[0].n, 20);
});

test('gives up after the retry limit and reports the real error', async () => {
  let calls = 0;
  const err = Object.assign(new Error('could not serialize access'), { code: '40001' });
  await assert.rejects(
    withTransaction(
      pool,
      async () => {
        calls++;
        throw err;
      },
      { retries: 2 },
    ),
    /could not serialize/,
  );
  assert.equal(calls, 3);
});

test('connections are returned to the pool, even after errors', async () => {
  for (let i = 0; i < 30; i++) {
    await withTransaction(pool, async () => {
      throw new Error('x');
    }).catch(() => {});
  }
  assert.equal(pool.totalCount - pool.idleCount, 0, 'no connection left checked out');
  await assert.rejects(
    withTransaction(pool, async () => {}, { isolation: 'nonsense' }),
    /Unknown isolation/,
  );
});
