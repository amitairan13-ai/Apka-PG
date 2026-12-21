// A failed start says what went wrong in the log line itself, with a plain hint, never a password.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startupMessage } from '../src/startupError.js';

test('a refused database connection gets a plain hint', () => {
  const err = Object.assign(new Error('connect ECONNREFUSED 10.0.0.5:5432'), { code: 'ECONNREFUSED' });
  const m = startupMessage(err);
  assert.match(m, /^startup failed: connect ECONNREFUSED/);
  assert.match(m, /Check DATABASE_URL/);
});

test('an empty AggregateError (several addresses) still says something useful', () => {
  const inner = Object.assign(new Error('connect ECONNREFUSED ::1:5432'), { code: 'ECONNREFUSED' });
  const err = new AggregateError([inner], '');
  assert.match(startupMessage(err), /ECONNREFUSED.*Cannot reach the database/);
});

test('a failed migration shows its reason', () => {
  const cause = Object.assign(new Error('PG services: 2 tenant amounts would change'), { code: 'P0001' });
  const err = new Error(
    'Migration 0015 failed and was rolled back: PG services: 2 tenant amounts would change',
    {
      cause,
    },
  );
  assert.equal(
    startupMessage(err),
    'startup failed: Migration 0015 failed and was rolled back: PG services: 2 tenant amounts would change',
  );
});

test('wrong password, missing database: plain hints', () => {
  assert.match(startupMessage(Object.assign(new Error('x'), { code: '28P01' })), /rejected the password/);
  assert.match(startupMessage(Object.assign(new Error('x'), { code: '3D000' })), /does not exist/);
});

test('a database address in the message never shows its password', () => {
  const m = startupMessage(new Error('bad url postgresql://app:Sup3rSecret@db.internal:5432/x'));
  assert.doesNotMatch(m, /Sup3rSecret/);
  assert.match(m, /postgresql:\/\/\*\*\*@db\.internal/);
});

test('odd values do not crash it', () => {
  assert.equal(startupMessage(undefined), 'startup failed: unknown error');
  assert.equal(startupMessage('boom'), 'startup failed: boom');
  assert.match(startupMessage({}), /^startup failed: /);
});

test('SSL mismatches say which way to set DATABASE_SSL', () => {
  assert.match(
    startupMessage(new Error('The server does not support SSL connections')),
    /Set DATABASE_SSL=false/,
  );
  const needs = Object.assign(
    new Error('no pg_hba.conf entry for host "1.2.3.4", user "app", database "x", SSL off'),
    { code: '28000' },
  );
  assert.match(startupMessage(needs), /needs SSL\. Set DATABASE_SSL=true/);
  assert.match(
    startupMessage(new Error('self-signed certificate in certificate chain')),
    /DATABASE_SSL=true/,
  );
});
