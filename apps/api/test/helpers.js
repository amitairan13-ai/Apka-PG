// Test helpers: every test file gets its own brand-new PostgreSQL database, dropped afterwards.
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createLogger } from '../src/logger.js';
import { createPool } from '../src/db/pool.js';
import { migrate } from '../src/db/migrate.js';

export const ADMIN_URL =
  process.env.TEST_DATABASE_ADMIN_URL || 'postgres://postgres:postgres@localhost:5432/postgres';
export const TEST_SECRET = 'test-secret-0123456789abcdef0123456789abcdef';

function urlFor(dbName) {
  const u = new URL(ADMIN_URL);
  u.pathname = '/' + dbName;
  return u.toString();
}

/** Creates an empty database. Returns its URL and a drop() function. */
export async function createTestDatabase() {
  const name = `apka_test_${randomBytes(6).toString('hex')}`;
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE ${name}`);
  } finally {
    await admin.end();
  }
  return {
    name,
    url: urlFor(name),
    async drop() {
      const c = new pg.Client({ connectionString: ADMIN_URL });
      await c.connect();
      try {
        await c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      } finally {
        await c.end();
      }
    },
  };
}

export function testConfig(databaseUrl, extra = {}) {
  return loadConfig({ NODE_ENV: 'test', DATABASE_URL: databaseUrl, JWT_SECRET: TEST_SECRET, ...extra });
}

/** A migrated database + pool + app listening on a random port. */
export async function startTestApp(extra = {}) {
  const db = await createTestDatabase();
  const config = testConfig(db.url, extra);
  const logs = [];
  const logger = createLogger({ write: (line) => logs.push(line) });
  const pool = createPool(config, logger);
  await migrate(pool);
  const app = createApp({ pool, config, logger });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    db,
    pool,
    logs,
    base,
    async stop() {
      await new Promise((r) => server.close(r));
      await pool.end();
      await db.drop();
    },
  };
}
