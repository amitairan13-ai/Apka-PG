// PostgreSQL connection pool with safe defaults:
//  - BIGINT (money in paise) comes back as a JS number, and throws if it could ever lose precision;
//  - DATE comes back as the text 'YYYY-MM-DD' (no timezone shifting of a calendar date);
//  - every session runs in India time with time limits, so one stuck query can't hang the app;
//  - a dropped idle connection is logged, never crashes the process;
//  - one connection always stays open (min 1, TCP keep-alive): opening one costs several network
//    round trips, which is slow when the database is far from the app.
import pg from 'pg';

const INT8 = 20;
const DATE = 1082;

function parseInt8(text) {
  const n = Number(text);
  if (!Number.isSafeInteger(n)) throw new RangeError(`BIGINT value ${text} is too large to handle safely`);
  return n;
}

const types = {
  getTypeParser(oid, format) {
    if (format === 'text' || format === undefined) {
      if (oid === INT8) return parseInt8;
      if (oid === DATE) return (v) => v;
    }
    return pg.types.getTypeParser(oid, format);
  },
};

export function createPool(config, logger, { idleMs = 30_000 } = {}) {
  const pool = new pg.Pool({
    connectionString: config.databaseUrl,
    ssl: config.databaseSsl ? { rejectUnauthorized: false } : undefined,
    max: config.databasePoolMax ?? 10,
    min: 1,
    keepAlive: true,
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: idleMs,
    statement_timeout: 15_000,
    idle_in_transaction_session_timeout: 30_000,
    application_name: 'apka-pg',
    options: '-c timezone=Asia/Kolkata',
    types,
  });
  pool.on('error', (err) => logger?.error('database connection dropped (pool will reconnect)', { err }));
  return pool;
}
