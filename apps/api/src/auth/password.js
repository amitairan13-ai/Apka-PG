// Password hashing with scrypt (built into Node — no native add-on that can fail to install).
// Stored as: scrypt$N$r$p$<salt base64>$<hash base64>. Parameters are stored with each hash, so
// they can be raised later and old passwords still verify.
import { randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';

const N = 16384;
const R = 8;
const P = 1;
const KEYLEN = 32;
const MAXMEM = 64 * 1024 * 1024;

function scrypt(password, salt, n, r, p, keylen) {
  return new Promise((resolve, reject) =>
    scryptCb(password, salt, keylen, { N: n, r, p, maxmem: MAXMEM }, (err, key) =>
      err ? reject(err) : resolve(key),
    ),
  );
}

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await scrypt(String(password).normalize('NFKC'), salt, N, R, P, KEYLEN);
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${key.toString('base64')}`;
}

/** Never throws: a malformed stored hash just doesn't match. */
export async function verifyPassword(password, stored) {
  try {
    const [algo, n, r, p, saltB64, keyB64] = String(stored).split('$');
    if (algo !== 'scrypt') return false;
    const expected = Buffer.from(keyB64, 'base64');
    const key = await scrypt(
      String(password).normalize('NFKC'),
      Buffer.from(saltB64, 'base64'),
      Number(n),
      Number(r),
      Number(p),
      expected.length,
    );
    return key.length === expected.length && timingSafeEqual(key, expected);
  } catch {
    return false;
  }
}

// Used when the mobile number isn't registered, so a wrong number takes as long as a wrong password
// (otherwise response time would reveal which numbers have accounts).
let dummy;
export async function burnTime(password) {
  dummy ??= await hashPassword('not-a-real-password');
  await verifyPassword(password, dummy);
}

const COMMON = new Set([
  '12345678',
  '123456789',
  '1234567890',
  'password',
  'password1',
  'password123',
  'qwerty123',
  '11111111',
  '00000000',
  '87654321',
  'iloveyou',
  'abcd1234',
]);

/** Returns a problem message, or null if the password is acceptable. */
export function passwordProblem(pw) {
  if (typeof pw !== 'string' || pw.length < 8) return 'Use at least 8 characters';
  if (pw.length > 128) return 'Use at most 128 characters';
  if (COMMON.has(pw.toLowerCase()) || /^(.)\1+$/.test(pw)) return 'This password is too easy to guess';
  return null;
}
