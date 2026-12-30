import assert from 'node:assert/strict';
import test from 'node:test';
import { receiptTime } from '../src/features/settings/sections/receiptPresentation.js';

test('receipt labels keep the date and clock together across a device time zone change', () => {
  const previous = process.env.TZ;
  try {
    for (const [zone, expected] of [
      ['Asia/Shanghai', '2027/01/01 00:05'],
      ['America/Los_Angeles', '2026/12/31 08:05'],
      ['Asia/Kathmandu', '2026/12/31 21:50'],
      ['Pacific/Kiritimati', '2027/01/01 06:05'],
    ]) {
      process.env.TZ = zone;
      assert.equal(receiptTime('2026-12-31T16:05:00.000Z'), expected);
      assert.equal(receiptTime('2027-01-01T00:05:00+0800'), expected);
      assert.equal(receiptTime('2027-01-01T00:05:00+08:00'), expected);
      assert.equal(receiptTime('2027-01-01 00:05:00'), '2027/01/01 00:05');
    }
    process.env.TZ = 'America/Los_Angeles';
    assert.equal(receiptTime('2026-03-08T09:59:59.999Z'), '2026/03/08 01:59');
    assert.equal(receiptTime('2026-03-08T10:00:00Z'), '2026/03/08 03:00');
    assert.equal(receiptTime('2024-02-29T23:30:00-0800'), '2024/02/29 23:30');
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});

test('receipt timestamps distinguish absent evidence from an invalid calendar value', () => {
  assert.equal(receiptTime(null), '未记录');
  assert.equal(receiptTime(''), '未记录');
  for (const invalid of ['2030-02-30T12:00:00Z', '2030-04-30T24:00:00+0800',
    '2026-02-29', '2026-01-01T12:61:00+0800', '2026-01-01T05:59:00-2530', 'invalid']) {
    assert.equal(receiptTime(invalid), '时间未知');
  }
});

test('historical date-only values do not acquire a device clock', () => {
  assert.equal(receiptTime('2027-01-01'), '2027/01/01');
});
