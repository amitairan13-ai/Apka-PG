// `npm run migrate` — apply pending migrations and exit.
import { existsSync } from 'node:fs';
import { loadConfig } from '../config.js';
import { createLogger } from '../logger.js';
import { createPool } from './pool.js';
import { migrate } from './migrate.js';

if (existsSync('.env')) process.loadEnvFile('.env');
const logger = createLogger();
const pool = createPool(loadConfig(), logger);
try {
  const done = await migrate(pool, { logger });
  logger.info(done.length ? 'migrations done' : 'database already up to date', { applied: done });
} catch (err) {
  logger.error('migration failed', { err });
  process.exitCode = 1;
} finally {
  await pool.end();
}
