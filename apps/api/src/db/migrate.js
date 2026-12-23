// Database migrations: numbered .sql files in db/migrations, applied in order, each in its own
// transaction. Rules that keep the database safe:
//  - A migration that was already applied must never be edited: its checksum is stored, and the
//    server refuses to start if the file changed (fix forward with a new file instead).
//  - Only one server can migrate at a time (PostgreSQL advisory lock), so two instances starting
//    together can't apply the same file twice.
//  - A failing migration is rolled back completely and stops startup.
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MIGRATIONS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../db/migrations',
);
const NAME = /^(\d{4})_[a-z0-9_]+\.sql$/;
const LOCK_KEY = 72_910_431; // any fixed number, unique to this app
const LOCK_WAIT_MS = 60_000;

export class MigrationError extends Error {}

/**
 * Migrations fixed in place after they ran somewhere, with the checksums of their earlier text
 * that are still accepted. Only for a fix where the old text either failed (and was rolled back,
 * so it changed nothing) or did exactly what the new text does. Everything else stays locked.
 */
export const FIXED_IN_PLACE = {
  // A PG with no rooms listed before a PG with rooms stopped the data move with a type error
  // (NULL::BIGINT vs the paise type). Where it ran, it did the same as the fixed text.
  '0015_pg_services': ['ef2b1d58f979ae5ef545c9a2365f89cb90aeaf87eebf48470a7511cabdfb4d54'],
};

export async function readMigrations(dir = MIGRATIONS_DIR) {
  const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
  const seen = new Set();
  const list = [];
  for (const file of files) {
    const m = NAME.exec(file);
    if (!m) throw new MigrationError(`Bad migration file name "${file}" (expected e.g. 0002_add_rooms.sql)`);
    if (seen.has(m[1])) throw new MigrationError(`Two migrations share the number ${m[1]}`);
    seen.add(m[1]);
    const sql = await readFile(path.join(dir, file), 'utf8');
    list.push({
      version: file.replace(/\.sql$/, ''),
      sql,
      checksum: createHash('sha256').update(sql).digest('hex'),
    });
  }
  return list;
}

async function takeLock(client) {
  const until = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    const { rows } = await client.query('SELECT pg_try_advisory_lock($1) AS ok', [LOCK_KEY]);
    if (rows[0].ok) return;
    if (Date.now() > until)
      throw new MigrationError('Another server is still migrating the database; gave up waiting');
    await new Promise((r) => setTimeout(r, 250));
  }
}

/** Applies pending migrations. Returns the versions applied in this run. */
export async function migrate(pool, { dir = MIGRATIONS_DIR, logger } = {}) {
  const migrations = await readMigrations(dir);
  const client = await pool.connect();
  let broken = null;
  try {
    await client.query('SET statement_timeout = 0'); // a big migration may legitimately take a while
    await takeLock(client);
    try {
      await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
        version    TEXT PRIMARY KEY,
        checksum   TEXT NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
      const { rows } = await client.query('SELECT version, checksum FROM schema_migrations');
      const applied = new Map(rows.map((r) => [r.version, r.checksum]));
      const known = new Set(migrations.map((m) => m.version));
      for (const v of applied.keys()) {
        if (!known.has(v)) throw new MigrationError(`Database has migration ${v} but its file is missing`);
      }
      const done = [];
      for (const m of migrations) {
        if (applied.has(m.version)) {
          const was = applied.get(m.version);
          if (was !== m.checksum && !FIXED_IN_PLACE[m.version]?.includes(was)) {
            throw new MigrationError(
              `Migration ${m.version} was changed after it ran. Undo the edit and add a new migration instead.`,
            );
          }
          continue;
        }
        try {
          await client.query('BEGIN');
          await client.query(m.sql);
          await client.query('INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)', [
            m.version,
            m.checksum,
          ]);
          await client.query('COMMIT');
        } catch (err) {
          await client.query('ROLLBACK').catch((e) => (broken = e));
          throw new MigrationError(`Migration ${m.version} failed and was rolled back: ${err.message}`, {
            cause: err,
          });
        }
        logger?.info('migration applied', { version: m.version });
        done.push(m.version);
      }
      return done;
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]).catch((e) => (broken = e));
    }
  } finally {
    client.release(broken || undefined);
  }
}
