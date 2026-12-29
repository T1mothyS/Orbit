import assert from 'node:assert/strict';
import test from 'node:test';
import { orderedQuerySchedules, queryDateLabel, queryPeriod, queryTimeLabel } from './schedule-query-time.js';

const zone = 'Asia/Hong_Kong';
const dates = ['2026-10-01'];
const event = (start_time: string, end_time?: string) => ({ type: 'event', start_time, end_time });

test('query labels use the account day and hour as a pair on every host', () => {
  const one = event('2026-09-30T17:00Z', '2026-09-30T17:30Z');
  const before = event('2026-10-01T00:15:00');
  const late = event('2026-10-01T10:15:00+00:00');
  const noon = event('2026-10-01T04:00:00+0000');
  const all = { ...one, all_day: true, start_time: '2026-10-01' };
  const unscheduled = { ...one, type: 'todo', is_unscheduled: true };
  const input = [late, one, unscheduled, noon, before, all];
  assert.deepEqual(orderedQuerySchedules(input, zone), [all, before, one, noon, late, unscheduled]);
  assert.equal(input[0], late);
  assert.equal(queryTimeLabel(one, zone), '10月01日(周四) 01:00~01:30');
  assert.equal(queryTimeLabel(all, zone), '10月01日(周四) 全天');
  assert.equal(queryTimeLabel(unscheduled, zone), '无固定日期');
  assert.equal(queryTimeLabel({ ...one, type: 'todo' }, zone), '10月01日(周四) 01:00');
  assert.deepEqual(input.map(item => queryPeriod(item, dates, zone)),
    ['evening', 'morning', undefined, 'afternoon', 'morning', 'allDay']);
});

test('query cards retain chronological order in the repeated hour and name crossing ranges', () => {
  const pacific = 'America/Los_Angeles';
  const first = event('2026-11-01T08:45:00Z', '2026-11-01T09:15:00Z');
  const second = event('2026-11-01T09:05:00Z');
  assert.deepEqual(orderedQuerySchedules([second, first], pacific), [first, second]);
  assert.equal(queryTimeLabel(first, pacific), '11月01日(周日) 01:45 (UTC-07:00)~01:15 (UTC-08:00)');
  const midnight = event('2026-09-30T23:45', '2026-10-01T00:15');
  assert.equal(queryTimeLabel(midnight, zone), '09月30日(周三) 23:45~2026-10-01 00:15');
  assert.equal(queryPeriod(midnight, dates, zone), 'ongoing');
  assert.equal(queryPeriod(midnight, ['2026-09-30', ...dates], zone), 'evening');
});

test('weekday arithmetic is independent of skipped civil dates and early years', () => {
  assert.equal(queryDateLabel('2011-12-30'), '12月30日（周五）');
  assert.equal(queryDateLabel('0000-02-29', true), '02月29日(周二)');
  assert.equal(queryDateLabel('2026-02-29'), '日期待核对');
  assert.equal(queryTimeLabel(event('not-a-date'), zone), '时间待核对');
});

test('query order keeps the spring gap clock between the earlier and later times', () => {
  const ny = 'America/New_York';
  const order = [
    event('2026-03-08T06:45Z'), event('2026-03-08T02:30'),
    event('2026-03-08T03:15'), event('2026-03-08T07:20Z'),
  ];
  assert.deepEqual(orderedQuerySchedules([...order].reverse(), ny), order);
  const atMidnight = [
    event('2011-03-31T21:59:00Z'), event('2011-04-01T00:30'), event('2011-03-31T22:00Z'),
  ];
  assert.deepEqual(orderedQuerySchedules([...atMidnight].reverse(), 'Asia/Amman'), atMidnight);
});

test('query order continues through a repeated hour without mixing two days', () => {
  const ny = 'America/New_York';
  const times = [
    event('2026-11-01T05:50Z'), event('2026-11-01T06:05Z'), event('2026-11-01T02:00'),
    event('2026-11-02T04:59Z'), event('2026-11-02T00:00'),
  ];
  assert.deepEqual(orderedQuerySchedules([...times].reverse(), ny), times);
});

test('query order preserves sub-minute precision across half-hour clock changes', () => {
  const zone = 'Australia/Lord_Howe';
  const times = [
    event('2026-04-04T14:59Z'), event('2026-04-04T15:00Z'),
    event('2026-10-03T15:29Z'), event('2026-10-04T02:15'), event('2026-10-03T15:30Z'),
    event('2026-10-04T02:30:00.010'), event('2026-10-03T15:30:00.011Z'),
  ];
  assert.deepEqual(orderedQuerySchedules([...times].reverse(), zone), times);
});

test('absolute query order crosses a rollback to the previous calendar date', () => {
  const first = event('2009-11-01T02:30:15Z');
  const second = event('2009-11-01T02:32:15Z');
  assert.deepEqual(orderedQuerySchedules([second, first], 'America/St_Johns'), [first, second]);
});

test('absolute query order accepts an ongoing event that starts just before year zero', () => {
  const prior = event('0000-01-01T00:30:00+01:00', '0000-01-01T02:00:00+01:00');
  const now = event('0000-01-01T00:00:00Z');
  assert.deepEqual(orderedQuerySchedules([now, prior], 'UTC'), [prior, now]);
});

test('query order keeps distinct gap clocks and all-day dates at a common transition', () => {
  const all = (start_time: string) => ({ ...event(start_time), all_day: true });
  const amman = [
    all('2011-04-01'), event('2011-04-01T00:05'), event('2011-04-01T00:55'), event('2011-04-01T01:00'),
  ];
  assert.deepEqual(orderedQuerySchedules([...amman].reverse(), 'Asia/Amman'), amman);
  const apia = [
    all('2011-12-30T00:00:00-11:00'), all('2011-12-31'), event('2011-12-30T10:00Z'),
  ];
  assert.deepEqual(orderedQuerySchedules([...apia].reverse(), 'Pacific/Apia'), apia);
});
