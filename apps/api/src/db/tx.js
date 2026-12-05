// Run several queries as one all-or-nothing unit.
// If two people save at the same moment and PostgreSQL asks us to try again
// (serialization failure / deadlock), the whole unit is retried automatically.
const RETRYABLE = new Set(['40001', '40P01']); // serialization_failure, deadlock_detected
const LEVELS = {
  serializable: 'SERIALIZABLE',
  'repeatable read': 'REPEATABLE READ',
  'read committed': 'READ COMMITTED',
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * @template T
 * @param {import('pg').Pool} pool
 * @param {(client: import('pg').PoolClient) => Promise<T>} fn  must only use `client` for its queries
 * @param {{ isolation?: keyof typeof LEVELS, retries?: number }} [opts]
 * @returns {Promise<T>}
 */
export async function withTransaction(pool, fn, { isolation = 'serializable', retries = 4 } = {}) {
  const level = LEVELS[isolation];
  if (!level) throw new TypeError(`Unknown isolation level: ${isolation}`);
  for (let attempt = 0; ; attempt++) {
    const client = await pool.connect();
    let broken = null;
    try {
      await client.query(`BEGIN ISOLATION LEVEL ${level}`);
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackErr) {
        broken = rollbackErr; // connection is unusable: destroy it instead of returning it to the pool
      }
      if (RETRYABLE.has(err?.code) && attempt < retries) {
        await sleep(Math.min(1000, 20 * 2 ** attempt) + Math.floor(Math.random() * 25));
        continue;
      }
      throw err;
    } finally {
      client.release(broken || undefined);
    }
  }
}

/**
 * Runs queries one after another and returns their results in order. Use it instead of
 * Promise.all when `db` may be a transaction's single connection, which can't run two at once.
 */
export async function inOrder(thunks) {
  const out = [];
  for (const run of thunks) out.push(await run());
  return out;
}
