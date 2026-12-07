// Starts the real server process: settings check, migrations on start, clean shutdown.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createTestDatabase, freePort, TEST_SECRET, waitForServer } from './helpers.js';

const SERVER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/server.js');

function run(env) {
  const child = spawn(process.execPath, [SERVER], {
    env: { PATH: process.env.PATH, NODE_ENV: 'production', ...env },
    cwd: path.dirname(SERVER), // no .env here
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  const exited = new Promise((r) => child.on('exit', (code) => r(code)));
  return { child, exited, output: () => out };
}

test('refuses to start with missing settings, and says why', async () => {
  const p = run({});
  assert.equal(await p.exited, 1);
  assert.match(p.output(), /DATABASE_URL/);
  assert.match(p.output(), /JWT_SECRET/);
});

test('a database that cannot be reached: the log line itself says so', async () => {
  const port = await freePort(); // nothing listens there
  const p = run({ DATABASE_URL: `postgres://u:pw@127.0.0.1:${port}/db`, JWT_SECRET: TEST_SECRET });
  assert.equal(await p.exited, 1);
  assert.match(p.output(), /"msg":"startup failed: [^"]*ECONNREFUSED[^"]*Cannot reach the database/);
});

test('starts, migrates, answers health, and stops cleanly on SIGTERM', async () => {
  const db = await createTestDatabase();
  const port = await freePort();
  const p = run({ DATABASE_URL: db.url, JWT_SECRET: TEST_SECRET, PORT: String(port) });
  try {
    const health = await waitForServer(`http://127.0.0.1:${port}`, p.output);
    assert.ok(health, 'server came up:\n' + p.output());
    assert.equal(health.status, 200);
    assert.match(p.output(), /migration applied.*0001_foundation/);
    p.child.kill('SIGTERM');
    assert.equal(await p.exited, 0, p.output());
    assert.match(p.output(), /"msg":"stopped"/);
  } finally {
    p.child.kill('SIGKILL');
    await db.drop();
  }
});
