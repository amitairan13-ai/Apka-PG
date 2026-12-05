// `npm run backup [-- file]`: a full backup of DATABASE_URL into backups/ (or the file given),
// with its fingerprint next to it. `npm run restore -- file`: restores into RESTORE_DATABASE_URL,
// which must be a NEW, EMPTY database, and proves every table matches the backup.
// Connection addresses come from the environment (or .env); they are never printed.
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import pg from 'pg';
import { backup, restore } from './backup.js';

if (existsSync('.env')) process.loadEnvFile('.env');
const [mode, fileArg] = process.argv.slice(2);
const say = (s) => process.stdout.write(`${s}\n`);
const rupees = (p) => `₹${(p / 100).toLocaleString('en-IN')}`;

async function withClient(url, fn) {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

try {
  if (mode === 'backup') {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error('Set DATABASE_URL to the database to back up');
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
    const file = fileArg || path.join('backups', `apka-pg-${stamp}.dump`);
    await mkdir(path.dirname(path.resolve(file)), { recursive: true });
    const meta = await withClient(url, (c) => backup(c, url, file));
    const t = meta.fingerprint.tables;
    say(`Backup saved: ${file} (${(meta.size / 1024).toFixed(0)} KB)`);
    say(`  ${Object.keys(t).length} tables, ${Object.values(t).reduce((s, x) => s + x.rows, 0)} rows`);
    if (meta.fingerprint.money.receipts !== undefined)
      say(
        `  dues ${rupees(meta.fingerprint.money.dues_paise)}, deposits held ${rupees(meta.fingerprint.money.deposits_paise)}, ${meta.fingerprint.money.receipts} receipts`,
      );
    say(`  fingerprint: ${file}.json — keep both files together, somewhere other than Render.`);
  } else if (mode === 'restore') {
    const url = process.env.RESTORE_DATABASE_URL;
    if (!fileArg) throw new Error('Say which backup file: npm run restore -- backups/apka-pg-….dump');
    if (!url) throw new Error('Set RESTORE_DATABASE_URL to a NEW, EMPTY database');
    const r = await withClient(url, (c) => restore(c, url, fileArg));
    if (r.differences.length) {
      say('RESTORE DOES NOT MATCH THE BACKUP:');
      for (const d of r.differences) say(`  - ${d}`);
      process.exitCode = 2;
    } else {
      say(`Restored ${fileArg} (made ${r.meta.made_at}).`);
      say(
        `  Every table matches the backup exactly (${Object.keys(r.after.tables).length} tables checked row by row).`,
      );
    }
  } else {
    throw new Error('Use: npm run backup   or   npm run restore -- <file>');
  }
} catch (err) {
  process.stderr.write(`${err.message}\n`);
  process.exitCode = 1;
}
