// Starts Apka PG: check settings → connect → migrate → listen. Shuts down cleanly on SIGTERM
// (Render sends it on every deploy) so no request is cut off half-way.
import { existsSync } from 'node:fs';
import { createApp } from './app.js';
import { ConfigError, loadConfig } from './config.js';
import { createLogger } from './logger.js';
import { migrate } from './db/migrate.js';
import { ensureFounder } from './routes/founder.js';
import { createPool } from './db/pool.js';
import { cleanup } from './auth/limits.js';
import { startupMessage } from './startupError.js';

const logger = createLogger({ silent: process.env.NODE_ENV === 'test' && !process.env.LOG_IN_TESTS });

// An unknown crash leaves the process in an unknown state: log it, keep it as a problem (and alert,
// waiting at most 3 seconds for that), then exit; the host restarts us.
let problems = null;
async function crash(what, err) {
  logger.error(`${what} — exiting`, { err });
  if (problems)
    await Promise.race([
      problems.record({
        message: `${what}: ${err?.message || err}`,
        place: 'server',
        stack: err?.stack || '',
      }),
      new Promise((r) => setTimeout(r, 3000)),
    ]).catch(() => {});
  process.exit(1);
}
process.on('uncaughtException', (err) => crash('uncaught exception', err));
process.on('unhandledRejection', (err) => crash('unhandled promise rejection', err));

async function main() {
  if (existsSync('.env') && process.env.NODE_ENV !== 'production') process.loadEnvFile('.env');
  let config;
  try {
    config = loadConfig();
  } catch (err) {
    if (err instanceof ConfigError) {
      logger.error(err.message);
      process.exit(1);
    }
    throw err;
  }

  const pool = createPool(config, logger);
  await migrate(pool, { logger });
  await ensureFounder(pool, config.founder, logger);

  const app = createApp({ pool, config, logger });
  problems = app.locals.problems;
  const server = app.listen(config.port, () =>
    logger.info('Apka PG started', { port: config.port, env: config.env }),
  );
  // Hourly housekeeping (old sign-in attempts, long-dead sessions). A failure is logged, never fatal.
  const housekeeping = setInterval(
    () => {
      cleanup(pool).catch((err) => logger.warn('housekeeping failed', { err: err.message }));
    },
    60 * 60 * 1000,
  );
  housekeeping.unref();
  server.requestTimeout = 30_000;
  server.headersTimeout = 20_000;
  server.keepAliveTimeout = 65_000; // longer than the proxy's, avoids random 502s

  let stopping = false;
  const stop = (signal) => {
    if (stopping) return;
    stopping = true;
    logger.info('shutting down', { signal });
    const force = setTimeout(() => {
      logger.warn('forced exit after 10 s');
      process.exit(1);
    }, 10_000);
    force.unref();
    server.close(async () => {
      await pool.end().catch(() => {});
      logger.info('stopped');
      process.exit(0);
    });
    server.closeIdleConnections?.();
  };
  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('SIGINT', () => stop('SIGINT'));
}

main().catch((err) => {
  logger.error(startupMessage(err), { err });
  process.exit(1);
});
