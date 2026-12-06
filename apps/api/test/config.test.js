import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ConfigError, loadConfig } from '../src/config.js';

const ok = { DATABASE_URL: 'postgres://u:p@localhost/db', JWT_SECRET: 'x'.repeat(32) };

test('valid settings load with safe defaults', () => {
  const c = loadConfig(ok);
  assert.equal(c.port, 3000);
  assert.equal(c.env, 'development');
  assert.equal(c.databaseSsl, false);
  assert.ok(Object.isFrozen(c));
});

test('missing database address or secret stops startup with every problem listed', () => {
  assert.throws(
    () => loadConfig({}),
    (e) => e instanceof ConfigError && /DATABASE_URL/.test(e.message) && /JWT_SECRET/.test(e.message),
  );
});

test('unsafe values are refused', () => {
  assert.throws(() => loadConfig({ ...ok, JWT_SECRET: 'short' }), /at least 32/);
  assert.throws(() => loadConfig({ ...ok, DATABASE_URL: 'mysql://x' }), /postgres/);
  assert.throws(() => loadConfig({ ...ok, PORT: '99999' }), ConfigError);
  assert.throws(() => loadConfig({ ...ok, NODE_ENV: 'prod' }), ConfigError);
  assert.throws(
    () =>
      loadConfig({
        ...ok,
        NODE_ENV: 'production',
        JWT_SECRET: 'change-me-to-a-long-random-value-0123456789',
      }),
    /example value/,
  );
});

test('DATABASE_SSL accepts only true/false', () => {
  assert.equal(loadConfig({ ...ok, DATABASE_SSL: 'true' }).databaseSsl, true);
  assert.throws(() => loadConfig({ ...ok, DATABASE_SSL: 'yes' }), ConfigError);
});

test('a wrong DATABASE_URL says what is wrong, never the password', () => {
  assert.throws(() => loadConfig({ ...ok, DATABASE_URL: '' }), /empty\. On Railway/);
  assert.throws(() => loadConfig({ ...ok, DATABASE_URL: '${{Postgres.DATABASE_URL}}' }), /not filled in/);
  assert.throws(
    () => loadConfig({ ...ok, DATABASE_URL: 'http://user:secret99@host/db' }),
    (e) => /starts with "http:\/…"/.test(e.message) && !e.message.includes('secret99'),
  );
  // Spaces or quotes around a pasted address are tidied, not an error.
  assert.equal(
    loadConfig({ ...ok, DATABASE_URL: ' "postgres://u:p@h/db" ' }).databaseUrl,
    'postgres://u:p@h/db',
  );
});
