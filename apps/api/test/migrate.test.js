import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createPool } from '../src/db/pool.js';
import { migrate, readMigrations, MigrationError, FIXED_IN_PLACE } from '../src/db/migrate.js';
import { createTestDatabase, testConfig } from './helpers.js';

async function withDb(fn) {
  const db = await createTestDatabase();
  const pool = createPool(testConfig(db.url));
  try {
    await fn(pool);
  } finally {
    await pool.end();
    await db.drop();
  }
}

async function tempDir(files) {
  const dir = await mkdtemp(path.join(tmpdir(), 'apka-mig-'));
  for (const [name, sql] of Object.entries(files)) await writeFile(path.join(dir, name), sql);
  return dir;
}

test('real migrations apply once; a second run does nothing', async () => {
  await withDb(async (pool) => {
    const first = await migrate(pool);
    assert.ok(first.includes('0001_foundation'));
    assert.deepEqual(await migrate(pool), []);
  });
});

test('two servers starting at once apply each migration exactly once', async () => {
  await withDb(async (pool) => {
    const [a, b] = await Promise.all([migrate(pool), migrate(pool)]);
    assert.equal(a.length + b.length, (await readMigrations()).length);
    const { rows } = await pool.query('SELECT count(*)::int AS n FROM schema_migrations');
    assert.equal(rows[0].n, (await readMigrations()).length);
  });
});

test('a failing migration is rolled back completely and stops startup', async () => {
  const dir = await tempDir({
    '0001_ok.sql': 'CREATE TABLE a (id int);',
    '0002_bad.sql': 'CREATE TABLE b (id int); SELECT * FROM no_such_table;',
  });
  try {
    await withDb(async (pool) => {
      await assert.rejects(
        migrate(pool, { dir }),
        (e) => e instanceof MigrationError && /0002_bad/.test(e.message),
      );
      const { rows } = await pool.query("SELECT to_regclass('b') AS b, to_regclass('a') AS a");
      assert.equal(rows[0].b, null, 'half-done migration left nothing behind');
      assert.equal(rows[0].a, 'a', 'earlier good migration kept');
      const v = await pool.query('SELECT version FROM schema_migrations');
      assert.deepEqual(
        v.rows.map((r) => r.version),
        ['0001_ok'],
      );
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('editing a migration that already ran is detected and refused', async () => {
  const dir = await tempDir({ '0001_x.sql': 'CREATE TABLE x (id int);' });
  try {
    await withDb(async (pool) => {
      await migrate(pool, { dir });
      await writeFile(path.join(dir, '0001_x.sql'), 'CREATE TABLE x (id bigint);');
      await assert.rejects(migrate(pool, { dir }), /was changed after it ran/);
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a missing migration file or a bad file name is refused', async () => {
  const dir = await tempDir({ '0001_x.sql': 'SELECT 1;', '0002_y.sql': 'SELECT 1;' });
  try {
    await withDb(async (pool) => {
      await migrate(pool, { dir });
      await rm(path.join(dir, '0002_y.sql'));
      await assert.rejects(migrate(pool, { dir }), /file is missing/);
    });
    await writeFile(path.join(dir, 'Add Rooms.sql'), 'SELECT 1;');
    await assert.rejects(readMigrations(dir), /Bad migration file name/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('database rules from 0001: money domain and append-only audit log', async () => {
  await withDb(async (pool) => {
    await migrate(pool);
    await pool.query('CREATE TABLE m (amt paise)');
    await pool.query('INSERT INTO m VALUES (123456)');
    await assert.rejects(pool.query('INSERT INTO m VALUES (100000000000001)'), /violates check constraint/);
    await assert.rejects(pool.query("INSERT INTO m VALUES ('12.5')"), /invalid input syntax for type bigint/);

    await pool.query("INSERT INTO audit_log (action, detail) VALUES ('test.action', '{\"a\":1}')");
    await assert.rejects(
      pool.query("UPDATE audit_log SET action = 'changed'"),
      /can't be changed or deleted/,
    );
    await assert.rejects(pool.query('DELETE FROM audit_log'), /can't be changed or deleted/);
    await assert.rejects(pool.query('TRUNCATE audit_log'), /can't be changed or deleted/);
    await assert.rejects(pool.query("INSERT INTO audit_log (action) VALUES ('')"), /check constraint/);
    const { rows } = await pool.query('SELECT action FROM audit_log');
    assert.deepEqual(rows, [{ action: 'test.action' }]);
  });
});

test('BIGINT comes back as a number and DATE as plain text (no timezone shift)', async () => {
  await withDb(async (pool) => {
    const { rows } = await pool.query(
      "SELECT 12345::bigint AS p, DATE '2028-02-29' AS d, current_setting('TimeZone') AS tz",
    );
    assert.deepEqual(rows[0], { p: 12345, d: '2028-02-29', tz: 'Asia/Kolkata' });
    await assert.rejects(pool.query('SELECT 9007199254740993::bigint AS big'), /too large to handle safely/);
  });
});

test('0010: existing managers and caretakers keep exactly the rights and PGs they had', async () => {
  const { PRESETS } = await import('../src/auth/permissions.js');
  const { cp } = await import('node:fs/promises');
  const { MIGRATIONS_DIR } = await import('../src/db/migrate.js');
  await withDb(async (pool) => {
    const dir = await mkdtemp(path.join(tmpdir(), 'apka-mig-'));
    for (const m of await readMigrations())
      if (m.version < '0010')
        await cp(path.join(MIGRATIONS_DIR, `${m.version}.sql`), path.join(dir, `${m.version}.sql`));
    await migrate(pool, { dir });
    const hash = 'scrypt$16384$8$1$x$y';
    const acc = (await pool.query("INSERT INTO accounts (business_name) VALUES ('Old PG') RETURNING id"))
      .rows[0].id;
    const pg = (
      await pool.query("INSERT INTO properties (account_id, name) VALUES ($1, 'Old PG') RETURNING id", [acc])
    ).rows[0].id;
    const user = async (role, mobile) =>
      (
        await pool.query(
          'INSERT INTO users (account_id, name, mobile, password_hash, role) VALUES ($1, $2, $3, $4, $5) RETURNING id',
          [acc, role, mobile, hash, role],
        )
      ).rows[0].id;
    await user('owner', '+919000000001');
    const mgr = await user('manager', '+919000000002');
    const care = await user('caretaker', '+919000000003');
    for (const u of [mgr, care])
      await pool.query('INSERT INTO user_properties (account_id, user_id, property_id) VALUES ($1, $2, $3)', [
        acc,
        u,
        pg,
      ]);
    await rm(dir, { recursive: true });

    await migrate(pool);
    const { rows } = await pool.query(
      'SELECT user_id, property_id, role, permissions FROM property_access ORDER BY role DESC',
    );
    assert.deepEqual(rows, [
      { user_id: mgr, property_id: pg, role: 'manager', permissions: PRESETS.manager },
      { user_id: care, property_id: pg, role: 'caretaker', permissions: PRESETS.caretaker },
    ]);
    const roles = await pool.query('SELECT role, count(*)::int AS n FROM users GROUP BY role ORDER BY role');
    assert.deepEqual(roles.rows, [
      { role: 'member', n: 2 },
      { role: 'owner', n: 1 },
    ]);
    const plan = await pool.query('SELECT plan, trial_ends_at - created_at AS trial FROM accounts');
    assert.equal(plan.rows[0].plan, 'trial');
    assert.equal(plan.rows[0].trial.days, 30);
  });
});

test('0015 fixed in place: a database that ran the old text still starts; nothing else is loosened', async () => {
  const OLD_0015 = FIXED_IN_PLACE['0015_pg_services'][0];
  await withDb(async (pool) => {
    await migrate(pool); // the real migrations, with the fixed 0015
    // A database (like production) that ran 0015 before the fix carries the old checksum.
    await pool.query("UPDATE schema_migrations SET checksum = $1 WHERE version = '0015_pg_services'", [
      OLD_0015,
    ]);
    assert.deepEqual(await migrate(pool), [], 'starts, nothing re-applied');
    // Any other checksum for 0015, or the old 0015 checksum on another migration, is still refused.
    await pool.query("UPDATE schema_migrations SET checksum = 'x' WHERE version = '0015_pg_services'");
    await assert.rejects(migrate(pool), /0015_pg_services was changed after it ran/);
    await pool.query("UPDATE schema_migrations SET checksum = $1 WHERE version = '0015_pg_services'", [
      OLD_0015,
    ]);
    await pool.query("UPDATE schema_migrations SET checksum = $1 WHERE version = '0016_services_modes'", [
      OLD_0015,
    ]);
    await assert.rejects(migrate(pool), /0016_services_modes was changed after it ran/);
  });
});
