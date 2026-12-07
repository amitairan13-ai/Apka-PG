// Test helpers: every test file gets its own brand-new PostgreSQL database, dropped afterwards.
import { randomBytes } from 'node:crypto';
import net from 'node:net';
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
  return loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: databaseUrl,
    JWT_SECRET: TEST_SECRET,
    SIGNUPS_PER_IP_PER_HOUR: '1000',
    ...extra,
  });
}

/** A migrated database + pool + app listening on a random port. */
/** `deps` can replace parts of the app (e.g. `problems` with a fake alert sender). */
export async function startTestApp(extra = {}, deps = {}) {
  const db = await createTestDatabase();
  const config = testConfig(db.url, extra);
  const logs = [];
  const logger = createLogger({ write: (line) => logs.push(line) });
  const pool = createPool(config, logger);
  await migrate(pool);
  const app = createApp({
    pool,
    config,
    logger,
    ...(deps.problems ? { problems: deps.problems({ pool, config, logger }) } : {}),
  });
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

/** A browser-like client: keeps the sign-in cookie, sends JSON. */
export function agent(base) {
  let cookie = '';
  const call = async (method, path, body, headers = {}) => {
    const init = { method, headers: { ...headers } };
    if (cookie) init.headers.Cookie = cookie;
    if (method !== 'GET' && method !== 'HEAD') {
      init.headers['Content-Type'] ??= 'application/json';
      init.body = typeof body === 'string' ? body : JSON.stringify(body ?? {});
    }
    const res = await fetch(base + '/api' + path, init);
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      cookie = /=$/.test(pair) || /Max-Age=0|Expires=Thu, 01 Jan 1970/i.test(c) ? '' : pair;
    }
    let data;
    try {
      data = await res.json();
    } catch {
      data = null; // not JSON
    }
    return { status: res.status, body: data, headers: res.headers };
  };
  return {
    call,
    get: (p, h) => call('GET', p, undefined, h),
    post: (p, b, h) => call('POST', p, b, h),
    patch: (p, b, h) => call('PATCH', p, b, h),
    put: (p, b, h) => call('PUT', p, b, h),
    del: (p, b, h) => call('DELETE', p, b, h),
    get cookie() {
      return cookie;
    },
    set cookie(v) {
      cookie = v;
    },
  };
}

let mobileSeq = 0;
/** A fresh valid Indian mobile number for each call. */
export function newMobile() {
  mobileSeq += 1;
  return `9${String(Date.now() % 1e5).padStart(5, '0')}${String(mobileSeq).padStart(4, '0')}`;
}

export const PASSWORD = 'Ghar#Pg2026';

/** Signs up a new owner; returns the signed-in agent and the profile. */
export async function signUpOwner(base, extra = {}) {
  const a = agent(base);
  const mobile = newMobile();
  const r = await a.post('/auth/signup', {
    name: 'Ravi Owner',
    mobile,
    password: PASSWORD,
    pg_name: `Shanti PG ${mobile}`,
    city: 'Pune',
    ...extra,
  });
  if (r.status !== 201) throw new Error('signup failed: ' + JSON.stringify(r.body));
  return { a, mobile, profile: r.body, propertyId: r.body.properties[0].id };
}

/** A port nobody is using right now, chosen by the operating system. */
export function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

/**
 * Waits for a spawned server to log "Apka PG started", then for /api/health to answer.
 * Only checks health once the server is listening, and every check has a time limit, so a
 * check can never hang. Resolves to the health response, or null after `ms`.
 */
export async function waitForServer(base, output, ms = 20_000) {
  const until = Date.now() + ms;
  while (Date.now() < until && !/Apka PG started/.test(output())) {
    if (/"level":"error"/.test(output())) return null;
    await new Promise((r) => setTimeout(r, 50));
  }
  while (Date.now() < until) {
    const r = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(2000) }).catch(() => null);
    if (r?.ok) return r;
    await new Promise((res) => setTimeout(res, 100));
  }
  return null;
}

/**
 * Gives one tenant a monthly amount for a service the way the app does it now: the PG offers the
 * service (if it was not offered: "tenant chooses", nobody by default — so other tenants' bills are
 * as before) and the tenant gets their own amount, with a reason.
 */
export async function giveService(a, base, tenantId, key, amount) {
  const list = (await a.get(`${base}/services`)).body.services;
  let s = list.find((x) => x.key === key);
  if (s.mode === 'off') {
    const r = await a.patch(`${base}/services/${s.id}`, {
      mode: 'optin',
      default_opt_in: false,
      version: s.version,
    });
    if (r.status !== 200) throw new Error('service on failed: ' + JSON.stringify(r.body));
    s = r.body;
  }
  const r = await a.put(`${base}/tenants/${tenantId}/services/${s.id}`, {
    mode: 'amount',
    amount,
    reason: 'Agreed at move-in',
  });
  if (r.status !== 200) throw new Error('exception failed: ' + JSON.stringify(r.body));
  return r.body;
}
