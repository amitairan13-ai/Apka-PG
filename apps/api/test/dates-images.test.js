// Calendar maths and photo checks — small functions where an off-by-one would matter for money later.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addDays, addMonths, agreementEnd, isRealDate, parseDateText, todayIndia } from '../src/dates.js';
import { detectImageType, stripJpegMetadata } from '../src/images.js';
import { maskId, normalizeId } from '../src/tenantRules.js';

test('real dates only: 29 Feb only in leap years, no 31 April', () => {
  assert.equal(isRealDate('2028-02-29'), true);
  assert.equal(isRealDate('2026-02-29'), false);
  assert.equal(isRealDate('2026-04-31'), false);
  assert.equal(isRealDate('2026-1-5'), false);
  assert.equal(isRealDate('31-01-2026'), false);
});

test('months: 31 Jan + 1 month = end of Feb; yearly agreements end the day before', () => {
  assert.equal(addMonths('2026-01-31', 1), '2026-02-28');
  assert.equal(addMonths('2028-01-31', 1), '2028-02-29');
  assert.equal(addMonths('2026-11-30', 3), '2027-02-28');
  assert.equal(agreementEnd('2026-01-31', 11), '2026-12-30');
  assert.equal(agreementEnd('2026-01-01', 11), '2026-11-30');
  assert.equal(agreementEnd('2028-02-29', 11), '2029-01-28');
  assert.equal(agreementEnd('2026-03-31', 11), '2027-02-27');
  assert.equal(addDays('2028-02-28', 1), '2028-02-29');
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
});

test('today is India’s date: 7 pm in London on 31 Dec is already 1 Jan in India', () => {
  assert.equal(todayIndia(new Date('2026-12-31T19:00:00Z')), '2027-01-01');
  assert.equal(todayIndia(new Date('2026-12-31T18:29:00Z')), '2026-12-31');
});

test('dates typed in Excel style', () => {
  assert.equal(parseDateText('31-01-2026'), '2026-01-31');
  assert.equal(parseDateText('5/2/2026'), '2026-02-05');
  assert.equal(parseDateText('2026-02-05'), '2026-02-05');
  assert.equal(parseDateText('29-02-2026'), null);
  assert.equal(parseDateText('Jan 5'), null);
  assert.equal(parseDateText(''), null);
});

test('Aadhaar keeps only the last 4 digits; other IDs tidied', () => {
  assert.deepEqual(normalizeId('aadhaar', '1234 5678 9012'), { value: '9012' });
  assert.deepEqual(normalizeId('aadhaar', 'XXXX XXXX 9012'), { value: '9012' });
  assert.ok(normalizeId('aadhaar', '12345').error);
  assert.deepEqual(normalizeId('pan', ' abcde1234f '), { value: 'ABCDE1234F' });
  assert.ok(normalizeId('pan', '').error);
  assert.equal(maskId('aadhaar', '9012'), 'XXXX XXXX 9012');
  assert.equal(maskId('pan', 'ABCDE1234F'), 'ABCDE1234F');
});

test('photos are recognised by their bytes; JPEG location data is removed', () => {
  const jpeg = Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    Buffer.from([0xff, 0xe0, 0x00, 0x06, 0x4a, 0x46, 0x49, 0x46]), // APP0 (kept)
    Buffer.from([0xff, 0xe1, 0x00, 0x0a]),
    Buffer.from('Exif-GPS', 'latin1'), // APP1 (dropped)
    Buffer.from([0xff, 0xda, 0x00, 0x02, 1, 2, 3, 0xff, 0xd9]),
  ]);
  assert.equal(detectImageType(jpeg), 'image/jpeg');
  const clean = stripJpegMetadata(jpeg);
  assert.ok(!clean.includes(Buffer.from('Exif-GPS')), 'GPS block removed');
  assert.ok(clean.includes(Buffer.from('JFIF')), 'picture header kept');
  assert.ok(clean.subarray(-3).equals(Buffer.from([3, 0xff, 0xd9])), 'picture data kept');
  const broken = Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff, 0, 0, 0, 0, 0, 0]);
  assert.equal(stripJpegMetadata(broken), broken, 'odd files are left as they are');

  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(20),
  ]);
  assert.equal(detectImageType(png), 'image/png');
  const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(8)]);
  assert.equal(detectImageType(webp), 'image/webp');
  assert.equal(detectImageType(Buffer.from('%PDF-1.7 not a photo')), null);
  assert.equal(detectImageType(Buffer.from('<svg onload=alert(1)>')), null);
  assert.equal(detectImageType(null), null);
});
