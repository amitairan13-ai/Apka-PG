// Backup and restore (brief §5 rule 17). A backup is a pg_dump file plus a "fingerprint" of the
// data: for every table, the number of rows and a hash of every row's content, and the money
// totals in words a person can check. A restore only ever goes into an EMPTY database (it never
// overwrites anything) and then proves the restored data has exactly the same fingerprint.
import { spawn } from 'node:child_process';
import { readFile, stat, writeFile } from 'node:fs/promises';

/** Runs a PostgreSQL tool; the connection string goes in an argument, never on the screen. */
function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => (err += d));
    p.on('error', (e) =>
      reject(
        new Error(e.code === 'ENOENT' ? `${cmd} is not installed (PostgreSQL 16 client tools)` : e.message),
      ),
    );
    p.on('close', (code) =>
      code === 0
        ? resolve()
        : reject(new Error(`${cmd} failed: ${err.replace(/postgres(ql)?:\/\/\S+/g, '[database]').trim()}`)),
    );
  });
}

/** Every table of the app, by name. */
async function tables(db) {
  const { rows } = await db.query(
    `SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`,
  );
  return rows.map((r) => r.tablename);
}

/**
 * { tables: { name: { rows, hash } }, money: {...} }. The hash covers every column of every row,
 * so one changed paisa anywhere gives a different fingerprint.
 */
export async function fingerprint(db) {
  // One connection, in UTC and ISO dates, so the same data always prints (and hashes) the same.
  const pooled = typeof db.totalCount === 'number';
  const c = pooled ? await db.connect() : db;
  try {
    await c.query("SET TIME ZONE 'UTC'");
    await c.query("SET DateStyle = 'ISO, YMD'");
    const out = { tables: {}, money: {} };
    for (const t of await tables(c)) {
      const { rows } = await c.query(
        `SELECT count(*)::int AS n, coalesce(md5(string_agg(x::text, '|' ORDER BY x::text)), '') AS h FROM "${t}" x`,
      );
      out.tables[t] = { rows: rows[0].n, hash: rows[0].h };
    }
    if (out.tables.ledger) {
      const { rows } = await c.query(
        `SELECT coalesce(sum(amount) FILTER (WHERE bucket = 'dues'), 0)::bigint AS dues,
                coalesce(sum(amount) FILTER (WHERE bucket = 'deposit'), 0)::bigint AS deposits,
                count(*) FILTER (WHERE receipt_no IS NOT NULL)::int AS receipts
           FROM ledger`,
      );
      out.money = {
        dues_paise: Number(rows[0].dues),
        deposits_paise: Number(rows[0].deposits),
        receipts: rows[0].receipts,
      };
    }
    return out;
  } finally {
    if (pooled) {
      await c.query('RESET ALL').catch(() => {});
      c.release();
    }
  }
}

/** Differences between two fingerprints, in words; [] when they match. */
export function compare(a, b) {
  const diff = [];
  for (const t of new Set([...Object.keys(a.tables), ...Object.keys(b.tables)])) {
    const x = a.tables[t];
    const y = b.tables[t];
    if (!x || !y) diff.push(`table ${t} is missing on one side`);
    else if (x.rows !== y.rows) diff.push(`${t}: ${x.rows} rows vs ${y.rows}`);
    else if (x.hash !== y.hash) diff.push(`${t}: same number of rows but different content`);
  }
  return diff;
}

/** pg_dump to `file` (custom format), plus `file.json` with the fingerprint. */
export async function backup(pool, url, file) {
  const before = await fingerprint(pool);
  await run('pg_dump', ['--format=custom', '--no-owner', '--no-acl', '--file', file, '--dbname', url]);
  const size = (await stat(file)).size;
  const meta = { made_at: new Date().toISOString(), size, fingerprint: before };
  await writeFile(`${file}.json`, JSON.stringify(meta, null, 2));
  return meta;
}

/**
 * Restores `file` into the EMPTY database at `url` (pool connected to it), all-or-nothing, then
 * checks the fingerprint against the backup's. Refuses a database that already has tables.
 */
export async function restore(pool, url, file) {
  const existing = await tables(pool);
  if (existing.length)
    throw new Error(
      `The target database is not empty (${existing.length} tables). Restore only into a new, empty database — nothing is ever overwritten.`,
    );
  const meta = JSON.parse(await readFile(`${file}.json`, 'utf8'));
  await run('pg_restore', [
    '--no-owner',
    '--no-acl',
    '--exit-on-error',
    '--single-transaction',
    '--dbname',
    url,
    file,
  ]);
  const after = await fingerprint(pool);
  return { meta, after, differences: compare(meta.fingerprint, after) };
}
