// One database connection stays open while the app is idle, so a request after a quiet spell
// doesn't pay for a new connection (several round trips: slow when the database is far away).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPool } from '../src/db/pool.js';
import { createTestDatabase, testConfig } from './helpers.js';

test('after an idle spell the same connection is reused; extra ones still close', async () => {
  const db = await createTestDatabase();
  const pool = createPool(testConfig(db.url), null, { idleMs: 100 });
  try {
    const pid = async () => (await pool.query('SELECT pg_backend_pid() AS p')).rows[0].p;
    // Three at once open three connections.
    const [a] = await Promise.all([pid(), pid(), pid()]);
    assert.equal(pool.totalCount, 3);
    await new Promise((r) => setTimeout(r, 400)); // idle longer than the idle limit
    assert.equal(pool.totalCount, 1, 'the extra connections closed, one stays open');
    const b = await pid();
    assert.equal(pool.totalCount, 1, 'no new connection was needed');
    assert.ok(typeof a === 'number' && typeof b === 'number');
  } finally {
    await pool.end();
    await db.drop();
  }
});
