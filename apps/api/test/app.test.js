import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { createApp } from '../src/app.js';
import { createLogger } from '../src/logger.js';
import { createPool } from '../src/db/pool.js';
import { validate } from '../src/http/validate.js';
import { signUpOwner, startTestApp, testConfig } from './helpers.js';

let s;
before(async () => {
  s = await startTestApp();
});
after(async () => s.stop());

const get = (p, init) => fetch(s.base + p, init);

test('health: 200 with the database up', async () => {
  const r = await get('/api/health');
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true, db: 'ok', version: '0.1.0' });
  assert.equal(r.headers.get('cache-control'), 'no-store');
});

test('health: 503 (not a crash) when the database is unreachable', async () => {
  const config = testConfig('postgres://postgres:postgres@127.0.0.1:1/none');
  const logger = createLogger({ silent: true });
  const pool = createPool(config, logger);
  const app = createApp({ pool, config, logger });
  const server = await new Promise((r) => {
    const x = app.listen(0, '127.0.0.1', () => r(x));
  });
  try {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/api/health`);
    assert.equal(r.status, 503);
    assert.deepEqual(await r.json(), { ok: false, db: 'down', version: '0.1.0' });
  } finally {
    await new Promise((r) => server.close(r));
    await pool.end();
  }
});

test('bad input gets a clear JSON answer, never a crash or a stack trace', async () => {
  const bad = await get('/api/health', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{"broken": ',
  });
  assert.equal(bad.status, 400);
  const b = await bad.json();
  assert.equal(b.code, 'BAD_JSON');
  assert.ok(b.request_id);

  const big = await get('/api/anything', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ x: 'a'.repeat(200_000) }),
  });
  assert.equal(big.status, 413);

  const missing = await get('/api/no-such-thing');
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).code, 'NOT_FOUND');

  const weird = await get('/api/%E0%A4%A');
  assert.ok([400, 404].includes(weird.status));
  assert.match(weird.headers.get('content-type'), /json/);

  assert.ok(!s.logs.some((l) => /"level":"error"/.test(l)), 'no server errors:\n' + s.logs.join('\n'));
});

test('security headers are set and the server does not advertise itself', async () => {
  const r = await get('/api/health');
  assert.equal(r.headers.get('x-powered-by'), null);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.match(r.headers.get('content-security-policy'), /default-src 'self'/);
});

test('request id: a safe one is kept, an unsafe one is replaced', async () => {
  const a = await get('/api/health', { headers: { 'X-Request-Id': 'abc-123' } });
  assert.equal(a.headers.get('x-request-id'), 'abc-123');
  const b = await get('/api/health', { headers: { 'X-Request-Id': 'bad id\twith <html>' } });
  assert.match(b.headers.get('x-request-id'), /^[0-9a-f-]{36}$/);
});

test('validate(): bad fields → 400 with a list; good input reaches the handler cleaned', async () => {
  const express = (await import('express')).default;
  const app = express();
  app.use(express.json());
  app.post(
    '/x',
    validate({
      body: z.object({ name: z.string().trim().min(1), beds: z.coerce.number().int().min(1).max(15) }),
    }),
    (req, res) => res.json(req.valid.body),
  );
  app.use((err, _req, res, _next) =>
    res.status(err.status || 500).json({ code: err.code, details: err.details }),
  );
  const server = await new Promise((r) => {
    const x = app.listen(0, '127.0.0.1', () => r(x));
  });
  const url = `http://127.0.0.1:${server.address().port}/x`;
  const post = (body) =>
    fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  try {
    const bad = await post({ name: '  ', beds: 40 });
    assert.equal(bad.status, 400);
    const b = await bad.json();
    assert.equal(b.code, 'VALIDATION');
    assert.deepEqual(b.details.fields.map((f) => f.field).sort(), ['body.beds', 'body.name']);
    const good = await post({ name: ' Room 101 ', beds: '3' });
    assert.deepEqual(await good.json(), { name: 'Room 101', beds: 3 });
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('serves the built web app with SPA fallback and long-cache assets', async () => {
  const dist = await mkdtemp(path.join(tmpdir(), 'apka-web-'));
  await mkdir(path.join(dist, 'assets'));
  await writeFile(path.join(dist, 'index.html'), '<!doctype html><title>Apka PG</title>');
  await writeFile(path.join(dist, 'assets', 'app-abc.js'), 'console.log(1)');
  await writeFile(path.join(dist, 'sw.js'), 'self.addEventListener("fetch", () => {});');
  const config = testConfig(s.db.url, { WEB_DIST: dist });
  const logger = createLogger({ silent: true });
  const app = createApp({ pool: s.pool, config, logger });
  const server = await new Promise((r) => {
    const x = app.listen(0, '127.0.0.1', () => r(x));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const page = await fetch(base + '/tenants/123', { headers: { Accept: 'text/html' } });
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Apka PG/);
    assert.equal(page.headers.get('cache-control'), 'no-cache');
    const asset = await fetch(base + '/assets/app-abc.js');
    assert.match(asset.headers.get('cache-control'), /immutable/);
    assert.equal((await fetch(base + '/assets/missing.js')).status, 404);
    // The service worker is always re-checked, so a new version reaches phones on their next visit.
    const sw = await fetch(base + '/sw.js');
    assert.equal(sw.status, 200);
    assert.equal(sw.headers.get('cache-control'), 'no-cache');
    assert.equal((await fetch(base + '/api/nope', { headers: { Accept: 'text/html' } })).status, 404);
  } finally {
    await new Promise((r) => server.close(r));
    await rm(dist, { recursive: true, force: true });
  }
});

test('logs hide secrets', () => {
  const lines = [];
  const log = createLogger({ write: (l) => lines.push(l) });
  log.info('x', { password: 'p', nested: { jwt_token: 't', aadhaar: '1234' }, ok: 1 });
  assert.doesNotMatch(lines[0], /:"p"|:"t"|1234/);
  assert.match(lines[0], /"ok":1/);
  const circ = {};
  circ.self = circ;
  log.info('circular', circ); // must not throw
});

test('answers are compressed when the phone accepts it; small ones are left alone', async () => {
  const o = await signUpOwner(s.base);
  // Enough rooms for a big answer.
  const base = `/properties/${o.propertyId}`;
  const floor = (await o.a.post(`${base}/floors`, { name: 'F1' })).body.id;
  await o.a.post(`${base}/rooms`, {
    floor_id: floor,
    room_nos: Array.from({ length: 30 }, (_, i) => String(100 + i)),
    sharing: 3,
    ac: false,
    balcony: false,
    attached_bath: true,
    rent_per_bed: 800000,
    elec_mode: 'none',
  });
  const big = await o.a.get(`${base}/rooms`, { 'Accept-Encoding': 'gzip' });
  assert.equal(big.headers.get('content-encoding'), 'gzip');
  const health = await fetch(`${s.base}/api/health`, { headers: { 'Accept-Encoding': 'gzip' } });
  assert.equal(health.headers.get('content-encoding'), null, 'tiny answers are not worth squeezing');
});
