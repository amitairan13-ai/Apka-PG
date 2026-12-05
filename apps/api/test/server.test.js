// Starts the real server process: settings check, migrations on start, clean shutdown.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createTestDatabase, TEST_SECRET } from './helpers.js';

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

test('starts, migrates, answers health, and stops cleanly on SIGTERM', async () => {
  const db = await createTestDatabase();
  const port = 40000 + Math.floor(Math.random() * 20000);
  const p = run({ DATABASE_URL: db.url, JWT_SECRET: TEST_SECRET, PORT: String(port) });
  try {
    let health;
    for (let i = 0; i < 100 && !health; i++) {
      health = await fetch(`http://127.0.0.1:${port}/api/health`).catch(() => null);
      if (!health) await new Promise((r) => setTimeout(r, 100));
    }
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
