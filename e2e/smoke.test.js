// End-to-end: the real server (production mode, built web app, fresh database) in a real browser.
// Checks phone width (390 px) and laptop width: no sideways scroll, no console errors, live status.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
/* global document, window */
import { chromium } from 'playwright';
import { createTestDatabase, TEST_SECRET } from '../apps/api/test/helpers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = path.join(ROOT, 'e2e', 'screenshots');

let db,
  server,
  browser,
  base,
  output = '';

before(async () => {
  db = await createTestDatabase();
  const port = 40000 + Math.floor(Math.random() * 20000);
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, ['apps/api/src/server.js'], {
    cwd: ROOT,
    env: {
      PATH: process.env.PATH,
      NODE_ENV: 'production',
      DATABASE_URL: db.url,
      JWT_SECRET: TEST_SECRET,
      PORT: String(port),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (d) => (output += d));
  server.stderr.on('data', (d) => (output += d));
  for (let i = 0; i < 100; i++) {
    const r = await fetch(base + '/api/health').catch(() => null);
    if (r && r.ok) break;
    await new Promise((res) => setTimeout(res, 100));
  }
  browser = await chromium.launch();
  await mkdir(SHOTS, { recursive: true });
});

after(async () => {
  await browser?.close();
  server?.kill('SIGTERM');
  await new Promise((r) => (server ? server.on('exit', r) : r()));
  await db?.drop();
});

for (const [name, viewport] of [
  ['phone', { width: 390, height: 844 }],
  ['laptop', { width: 1280, height: 800 }],
]) {
  test(`${name}: app shell loads, shows live status, never scrolls sideways`, async () => {
    const context = await browser.newContext({ viewport, deviceScaleFactor: 2 });
    const page = await context.newPage();
    const problems = [];
    page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
    page.on('pageerror', (e) => problems.push(e.message));

    await page.goto(base + '/');
    await page.getByRole('heading', { name: 'Apka PG' }).waitFor();
    const status = page.getByTestId('status');
    await status.getByText('Connected').waitFor();
    await status.getByText('Online').waitFor();
    await status.getByText('0.1.0').waitFor();

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflow <= 0, `page scrolls sideways by ${overflow}px`);
    await page.screenshot({ path: path.join(SHOTS, `${name}-overview.png`), fullPage: true });

    // Every section opens without errors; deep links load the app (SPA fallback).
    await page.getByRole('button', { name: 'Bed map' }).click();
    await page.getByText('This screen is built in milestone 2.').waitFor();
    await page.goto(base + '/some/deep/link');
    await page.getByRole('heading', { name: 'Apka PG' }).waitFor();

    assert.deepEqual(problems, [], 'no console errors');
    await context.close();
  });
}

test('the page tells the user when the server is unreachable', async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  await page.goto(base + '/');
  await page.getByTestId('status').getByText('Connected').waitFor();
  await page.route('**/api/health', (route) => route.abort('connectionrefused'));
  await page.getByRole('button', { name: 'Check again' }).click();
  await page.getByText('No connection to the server.').waitFor();
  await page.getByTestId('status').getByText('Offline').waitFor();
  await context.close();
  assert.ok(!/"level":"error"/.test(output), 'no server errors:\n' + output);
});
