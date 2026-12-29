import assert from 'node:assert/strict';
import test from 'node:test';
import { reportMinute, reportRangeIssue, reportTimestamp, reportWallTime, resolveReportMinute } from '../src/utils/report-range.js';

test('activity range links preserve milliseconds and absolute offsets without normalizing invalid dates', () => {
  const timestamp = '2026-11-01T06:30:15.009Z';
  assert.equal(reportTimestamp('2026-11-01T01:30:15.009-0500'), timestamp);
  assert.equal(reportTimestamp('2026-11-01T01:30:15.009-05:00'), timestamp);
  for (const invalid of ['', '2026-10-11', '2026-11-01T06:30', '2026-03-09T24:00:00Z',
    '2026-02-29T06:30Z', '2026-03-29T06:30+24:00']) {
    assert.equal(reportTimestamp(invalid), '');
    assert.equal(reportMinute(invalid), '');
  }
  for (const original of [timestamp, '2026-11-01T05:30:00.001Z', '2026-10-03T15:30:30.444Z']) {
    assert.equal(resolveReportMinute(reportMinute(original), original), original);
  }
  assert.equal(resolveReportMinute('2026-02-29T08:30', timestamp), '');
  assert.equal(resolveReportMinute('2026-10-01T24:00', timestamp), '');
  assert.equal(resolveReportMinute('2026-05-01T10:00', timestamp), new Date('2026-05-01T10:00').toISOString());
});

test('activity range uses exact ordered endpoints within the service duration limit', () => {
  const start = '2024-01-01T00:00:00.000Z';
  assert.equal(reportRangeIssue(start, '2025-01-02T00:00:00.000Z'), '');
  assert.match(reportRangeIssue(start, '2025-01-02T00:00:00.001Z'), /367/);
  assert.match(reportRangeIssue(start, start), /晚于/);
  assert.match(reportRangeIssue('', start), /有效/);
});

test('report range accepts only adjacent canonical UTC dates beyond the picker years', () => {
  const start = '-000001-12-31T15:54:17.000Z';
  assert.equal(reportTimestamp(start), start);
  assert.equal(reportTimestamp('-000002-01-01T00:00:00.000Z'), '');
  assert.equal(reportTimestamp('-000001-12-30T00:00:00.000Z'), '');
  assert.equal(reportTimestamp('+010000-01-02T00:00:00.000Z'), '');
  assert.equal(resolveReportMinute('0000-01-01T09:00', start), '');
  assert.equal(resolveReportMinute('0000-07-04T04:00', ''), '');
});

test('report details pair the local wall clock with each distinct UTC instant', () => {
  const earlier = '2026-11-01T05:30:17.987Z';
  const later = '2026-11-01T06:30:17.987Z';
  assert.equal(reportWallTime(earlier, 'America/New_York'), '2026-11-01 01:30:17.987');
  assert.equal(reportWallTime(later, 'America/New_York'), '2026-11-01 01:30:17.987');
  assert.notEqual(reportTimestamp(earlier), reportTimestamp(later));
  assert.equal(reportWallTime('-000001-12-31T15:54:17.000Z', 'Asia/Shanghai'), '0000-01-01 00:00:00');
});
