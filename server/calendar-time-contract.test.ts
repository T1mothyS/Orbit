import test from 'node:test';
import assert from 'node:assert/strict';
import { parseScheduleStart, scheduleDateInTimezone, timePartsInTimezone, validateScheduleTime } from './schedule-time.js';
import { shiftScheduleDateValue } from './schedule-actions.js';
import { formatTime, parseDateKey, shiftDateKey, toDateKey } from '../src/components/calendar/schedule-presentation.js';
import { initialTimes, linkedEditEnd, savedTimes } from '../src/components/calendar/schedule-edit-time.js';
import { addCalendarDays, agendaDays, mondayOfWeek } from '../src/components/calendar/calendarMeta.js';
import { displayClockOrder, scheduleDisplayDate, scheduleFields, scheduleRangeText } from '../src/utils/schedule-time.js';
import { getConflictExpiryAt, getConflictPairs, groupConflictingSchedulesByTimeSlot, isTimedConflictSchedule, parseScheduleDate } from '../src/utils/scheduleConflict.js';

test('civil dates and date shifts do not roll over invalid inputs or depend on the device offset', () => {
  for (const value of ['2025-02-29', '2026-02-30', '2026-04-31', '2026-13-01', '2026-00-01', '2026-12-00']) {
    assert.equal(parseDateKey(value), null, value);
    assert.equal(shiftDateKey(value, 1), value);
    assert.throws(() => shiftScheduleDateValue(value));
  }
  for (const [value, delta, expected] of [
    ['2028-02-28', 1, '2028-02-29'], ['2028-02-29', 1, '2028-03-01'], ['2027-01-01', -1, '2026-12-31'],
    ['2026-03-08', 1, '2026-03-09'], ['2026-11-01', 1, '2026-11-02'], ['2026-10-01', -1, '2026-09-30'],
  ] as const) {
    assert.equal(toDateKey(parseDateKey(value)!), value);
    assert.equal(toDateKey(parseScheduleDate(value)), value);
    assert.equal(shiftDateKey(value, delta), expected);
    assert.equal(shiftScheduleDateValue(value + 'T01:30:45.050-05:00', delta), expected + 'T01:30:45.050-05:00');
    for (const zone of ['America/Los_Angeles', 'Asia/Shanghai', 'Pacific/Kiritimati']) {
      assert.equal(scheduleDateInTimezone(value, zone, true), value);
      assert.equal(scheduleDateInTimezone(value + 'T00:00:00', zone, true), value);
    }
  }
});

test('validating two wall-clock fields does not invoke the server process DST rules', () => {
  assert.doesNotThrow(() => validateScheduleTime({
    type: 'event', start_time: '2026-03-08T02:40', end_time: '2026-03-08T03:20',
  }));
  assert.throws(() => validateScheduleTime({
    type: 'event', start_time: '2026-03-08T03:20', end_time: '2026-03-08T02:40',
  }), /早于/);
  assert.doesNotThrow(() => validateScheduleTime({
    type: 'event', start_time: '2026-11-01T01:45-04:00', end_time: '2026-11-01T01:15-05:00',
  }));
  assert.throws(() => validateScheduleTime({
    type: 'event', start_time: '2026-11-01T01:15-05:00', end_time: '2026-11-01T01:45-04:00',
  }), /早于/);
});

test('date-only and undated tasks never borrow a placeholder instant for conflicts', () => {
  const base = { id: 'sample', title: 'task', type: 'todo' as const, start_time: '2026-04-01T04:00:00.000Z', all_day: false };
  const undated = { ...base, is_unscheduled: true };
  assert.equal(isTimedConflictSchedule(undated), false);
  assert.equal(isTimedConflictSchedule({ ...base, all_day: true }), false);
  assert.equal(isTimedConflictSchedule(base), true);
});

test('explicit instants and wall times retain precision and stay in their own date domains', () => {
  assert.equal(parseScheduleDate('2026-01-01T09:40:17.042').getMilliseconds(), 42);
  assert.equal(formatTime('2026-03-08T02:17:00'), '02:17');
  assert.equal(formatTime('broken'), '');
  assert.equal(scheduleDateInTimezone('2026-01-01T00:20:00+0800', 'America/Los_Angeles', false), '2025-12-31');
  assert.equal(scheduleDateInTimezone('2026-01-01T00:20:00+08:00', 'America/Los_Angeles', false), '2025-12-31');
  assert.equal(scheduleDateInTimezone('2026-01-01T00:20:00', 'America/Los_Angeles', false), '2026-01-01');
  assert.equal(scheduleDateInTimezone('2025-12-31T16:20:00Z', 'Asia/Shanghai', false), '2026-01-01');
  assert.equal(parseScheduleStart('2026-01-01T00:20:00', 'Asia/Shanghai')?.toISOString(), '2025-12-31T16:20:00.000Z');
  assert.equal(parseScheduleStart('2026-01-01T00:20:00+08:00', 'America/Los_Angeles')?.toISOString(), '2025-12-31T16:20:00.000Z');
});

test('retain established gap and overlap choices, including a half-hour change', () => {
  for (const [zone, wall, instant, hour, minute] of [
    ['America/New_York', '03-08T02:30', '03-08T07:30', 3, 30],
    ['America/New_York', '11-01T01:30', '11-01T05:30', 1, 30],
    ['Europe/Berlin', '03-29T02:30', '03-29T00:30', 1, 30],
    ['Europe/Berlin', '10-25T02:30', '10-25T01:30', 2, 30],
    ['Australia/Lord_Howe', '10-04T02:15', '10-03T15:15', 1, 45],
    ['Australia/Lord_Howe', '04-05T01:45', '04-04T15:15', 1, 45],
  ] as const) {
    const value = parseScheduleStart('2026-' + wall + ':00.093', zone);
    assert.ok(value);
    assert.equal(value.toISOString(), '2026-' + instant + ':00.093Z');
    const result = timePartsInTimezone(value, zone);
    assert.deepEqual([result.hour, result.minute, result.millisecond], [hour, minute, 93]);
  }
});

test('calendar conflicts use account wall time vs absolute instants, even on a different device', () => {
  const base = { title: 'sample', type: 'event' as const, all_day: false };
  const local = { ...base, id: 'local', start_time: '2026-03-01T00:15:00' };
  const utc = { ...base, id: 'absolute', start_time: '2026-02-28T16:35:00Z' };
  const pair = [local, utc], now = Date.parse('2026-02-28T17:14:59Z'), zone = 'Asia/Shanghai';
  const hits = getConflictPairs(pair, now, zone);
  assert.deepEqual(hits, [{ a: local, b: utc }]);
  assert.equal(getConflictExpiryAt(hits, zone), now + 1000);
  assert.equal(getConflictPairs(pair, now + 1000, zone).length, 0);
  assert.deepEqual([...groupConflictingSchedulesByTimeSlot(pair, now, zone).values()], [pair]);
  assert.equal(getConflictPairs(pair, now, 'America/New_York').length, 0);
  const old = getConflictPairs(pair, now);
  assert.equal(old.length, getConflictPairs(pair, now, Intl.DateTimeFormat().resolvedOptions().timeZone).length);
});

test('editing an imported instant pairs the local day and clock and keeps offset and sub-minute precision until changed', () => {
  const event = { type: 'event' as const, all_day: false,
    start_time: '2026-01-01T00:35:10.042+08:00', end_time: '2026-01-01T01:15:02.004+08:00' };
  const device = 'America/Los_Angeles';
  const initial = initialTimes(event, new Date(), device);
  assert.deepEqual(initial, { date: '2025-12-31', startTime: '08:35', endDate: '2025-12-31', endTime: '09:15' });
  const form = { ...initial, type: event.type, all_day: false, isUnscheduled: false };
  assert.deepEqual(savedTimes(event, form, device), { startTime: event.start_time, endTime: event.end_time });
  const moved = savedTimes(event, { ...form, endTime: '09:45' }, device);
  assert.equal(moved.startTime, event.start_time);
  assert.equal(moved.endTime, '2025-12-31T17:45:00.000Z');
  validateScheduleTime({ type: 'event', start_time: moved.startTime, end_time: moved.endTime });
  assert.deepEqual(scheduleFields(moved.endTime, 'Asia/Shanghai'), { date: '2026-01-01', time: '01:45' });
  assert.deepEqual(scheduleFields('2026-01-01T00:35:10', device), { date: '2026-01-01', time: '00:35' });
  assert.throws(() => savedTimes(event, { ...form, endTime: '08:10' }, device), /早于/);
});

test('the two sides of a repeated hour stay distinct during editing and a skipped device clock cannot silently change an instant', () => {
  const device = 'America/New_York';
  const event = { type: 'event' as const, all_day: false,
    start_time: '2026-11-01T01:45:20-04:00', end_time: '2026-11-01T01:15:00-05:00' };
  const form = { ...initialTimes(event, new Date(), device), type: event.type, all_day: false, isUnscheduled: false };
  const unchanged = savedTimes(event, form, device);
  assert.deepEqual(unchanged, { startTime: event.start_time, endTime: event.end_time });
  assert.equal(savedTimes(event, { ...form, endTime: '01:20' }, device).endTime, '2026-11-01T06:20:00.000Z');
  const gap = { ...form, date: '2026-03-08', startTime: '02:30', endTime: '' };
  assert.throws(() => savedTimes(event, gap, device), /不存在/);
  assert.equal(savedTimes(null, gap, device).startTime, '2026-03-08T02:30:00');
});

test('all-day keys and unplanned placeholders remain independent from device offset', () => {
  const device = 'America/Los_Angeles';
  const allDay = { type: 'event' as const, all_day: true, start_time: '2026-02-01', end_time: '2026-02-03T00:00:00' };
  const fields = initialTimes(allDay, new Date(), device);
  assert.equal(fields.date, '2026-02-01');
  assert.equal(fields.endDate, '2026-02-03');
  assert.equal(toDateKey(scheduleDisplayDate({ all_day: true, start_time: '2026-02-01T00:00:00+14:00' })), '2026-02-01');
  assert.equal(toDateKey(scheduleDisplayDate({ all_day: true, start_time: '2026-02-01T23:00:00-11:00' })), '2026-02-01');
  const task = { type: 'todo' as const, all_day: false, is_unscheduled: true, start_time: '2032-01-01T21:26:09Z' };
  const hidden = initialTimes(task, new Date(), device);
  assert.equal(hidden.date, '');
  assert.equal(hidden.startTime, '09:00');
  const form = { ...hidden, type: task.type, all_day: false, isUnscheduled: true };
  assert.deepEqual(savedTimes(task, form, device), { startTime: task.start_time, endTime: '' });
  assert.deepEqual(savedTimes(task, { ...form, isUnscheduled: false, date: '2026-04-01' }, device),
    { startTime: '2026-04-01T09:00:00', endTime: '' });
});

test('invalid legacy rows cannot turn into timed events on another date', () => {
  for (const invalid of ['2026-02-30T05:10:00Z', '2026-04-31T05:10:00-04:00', '2026-03-02T24:00:00Z', '2026-03-02T25:10:00']) {
    assert.equal(parseScheduleStart(invalid, 'Asia/Shanghai'), null, invalid);
    assert.equal(scheduleFields(invalid), null, invalid);
    assert.equal(Number.isNaN(parseScheduleDate(invalid).getTime()), true, invalid);
    assert.equal(scheduleDateInTimezone(invalid, 'Asia/Shanghai'), '', invalid);
  }
});

test('editing metadata alone preserves each accepted representation of all-day values', () => {
  for (const suffix of ['', 'T00:00', 'T00:00:00', 'T00:00:00.000']) {
    const original = { type: 'event' as const, start_time: '2026-01-01' + suffix, end_time: '2026-01-02' + suffix, all_day: true };
    const fields = initialTimes(original, new Date(), 'America/Los_Angeles');
    const form = { ...fields, type: original.type, all_day: true, isUnscheduled: false };
    const saved = savedTimes(original, form, 'America/Los_Angeles');
    assert.deepEqual(saved, { startTime: original.start_time, endTime: original.end_time });
    validateScheduleTime({ type: 'event', start_time: saved.startTime, end_time: saved.endTime, all_day: true });
  }
});

test('wall dates below year 100 do not become twentieth-century dates', () => {
  for (const year of ['0001', '0004', '0099', '0100']) {
    const wall = year + '-01-01T00:00:00';
    assert.equal(parseScheduleStart(wall, 'UTC')?.toISOString(), wall + '.000Z');
  }
});

test('a skipped time producing an empty or backwards interval never creates a conflict', () => {
  const row = { title: 'spring', type: 'event' as const, all_day: false };
  const gap = { ...row, id: 'gap', start_time: '2026-03-08T02:40:00', end_time: '2026-03-08T03:20:00' };
  const peer = { ...row, id: 'peer', start_time: '2026-03-08T07:00:00Z', end_time: '2026-03-08T08:00:00Z' };
  for (const end_time of [gap.end_time, '2026-03-08T03:40:00']) {
    assert.deepEqual(getConflictPairs([{ ...gap, end_time }, peer], 0, 'America/New_York'), []);
  }
  assert.equal(getConflictPairs([{ ...gap, end_time: '2026-03-08T03:41:00' }, peer], 0, 'America/New_York').length, 1);
});

test('legacy absolute fractions remain readable without permitting new high-precision writes', () => {
  const old = { type: 'event' as const, all_day: false, start_time: '2026-11-01T05:45:19Z', end_time: '2026-11-01T06:15:03.123456Z' };
  const zone = 'America/New_York';
  const form = initialTimes(old, new Date(), zone);
  assert.equal(form.endTime, '01:15');
  assert.equal(parseScheduleStart(old.end_time, zone)?.toISOString(), '2026-11-01T06:15:03.123Z');
  const saved = savedTimes(old, { ...form, type: old.type, isUnscheduled: false, all_day: false }, zone);
  assert.deepEqual(saved, { startTime: old.start_time, endTime: old.end_time });
  assert.throws(() => validateScheduleTime(old), /格式/);
});

test('the optional lunar label does not make a proleptic calendar date unreadable', async () => {
  const { getCalendarDayMeta } = await import('../src/components/calendar/calendarMeta.js');
  for (const date of ['1582-10-05', '1582-10-14']) assert.equal(getCalendarDayMeta(parseScheduleDate(date)).lunarLabel, '');
  assert.ok(getCalendarDayMeta(parseScheduleDate('2026-02-17')).festivals.includes('春节'));
});

test('the edit form keeps an end in the second repeated hour when the first start moves', () => {
  const zone = 'America/New_York';
  const old = { type: 'event' as const, all_day: false, start_time: '2026-11-01T01:45:20-04:00', end_time: '2026-11-01T01:15:00-05:00' };
  const fields = initialTimes(old, new Date(), zone);
  const end = linkedEditEnd(old, fields, '01:40', zone);
  assert.deepEqual(end, { endDate: '2026-11-01', endTime: '01:15' });
  assert.deepEqual(savedTimes(old, { ...fields, ...end, startTime: '01:40', type: 'event', all_day: false, isUnscheduled: false }, zone),
    { startTime: '2026-11-01T05:40:00.000Z', endTime: old.end_time });
  assert.deepEqual(linkedEditEnd(old, fields, '02:30', zone), {
    endDate: '2026-11-01', endTime: '03:30', linkedEndInstant: '2026-11-01T08:30:00.000Z',
  });
});

test('agenda ordering and labels retain crossed days, both sides of a fold and skipped wall times', () => {
  assert.equal(scheduleRangeText('2026-11-01T05:15:00Z', '2026-11-01T06:15:00Z', 'America/New_York'),
    '01:15 (UTC-04:00)–01:15 (UTC-05:00)');
  assert.equal(scheduleRangeText('2026-12-31T09:15:00', '2027-01-01T09:15:00'), '09:15–2027-01-01 09:15');
  assert.ok(displayClockOrder('2026-03-08T02:40:00') < displayClockOrder('2026-03-08T03:20:00'));
  const near = parseScheduleDate('2026-12-28');
  const far = ['0099-10-10', '1582-10-08', '9999-12-31'].map(x => parseScheduleDate(x));
  const dates = agendaDays(near, near, [...far, new Date(NaN)], true).map(toDateKey);
  assert.ok(dates.length <= 400);
  assert.ok(far.every(value => dates.includes(toDateKey(value))));
  assert.equal(agendaDays(near, near, far, false).length, 4);
});

test('an unreadable legacy end cannot become an implicit deletion on a title edit', () => {
  const old = { type: 'event' as const, all_day: false, start_time: '2026-03-01T08:00:00Z', end_time: 'corrupt' };
  const fields = initialTimes(old, new Date(), 'UTC');
  const form = { ...fields, type: old.type, isUnscheduled: false, all_day: false };
  assert.throws(() => savedTimes(old, form, 'UTC'), /原结束时间/);
  assert.equal(savedTimes(old, { ...form, endTime: '12:34' }, 'UTC').endTime, '2026-03-01T12:34:00.000Z');
});

test('a generated end one hour later stays on the second side of an overlap', () => {
  const zone = 'America/New_York';
  const old = { type: 'event' as const, all_day: false, start_time: '2026-11-01T00:50:00-04:00', end_time: '2026-11-01T01:10:00-04:00' };
  const fields = initialTimes(old, new Date(), zone);
  const end = linkedEditEnd(old, fields, '01:40', zone);
  const saved = savedTimes(old, { ...fields, ...end, startTime: '01:40', type: 'event', all_day: false, isUnscheduled: false }, zone);
  assert.equal(saved.startTime, '2026-11-01T05:40:00.000Z');
  assert.equal(saved.endTime, '2026-11-01T06:40:00.000Z');
  assert.equal(Date.parse(saved.endTime) - Date.parse(saved.startTime), 3_600_000);
});

test('mixed absolute and floating endpoints need an explicit correction before saving', () => {
  const zone = 'America/New_York';
  for (const [start_time, end_time] of [
    ['2026-07-01T12:00:00Z', '2026-07-01T15:00:00'],
    ['2026-07-01T12:00:00', '2026-07-01T17:00:00Z'],
  ]) {
    const old = { type: 'event' as const, all_day: false, start_time, end_time };
    const form = { ...initialTimes(old, new Date(), zone), type: old.type, all_day: false, isUnscheduled: false };
    assert.throws(() => savedTimes(old, form, zone), /时区格式/);
    const saved = savedTimes(old, { ...form, endTime: '18:00' }, zone);
    validateScheduleTime({ type: 'event', start_time: saved.startTime, end_time: saved.endTime });
  }
});

test('agenda keeps instant order through a fallback and written clock order through a spring gap', () => {
  const absolute = ['2026-11-01T05:15:00Z', '2026-11-01T05:45:00Z', '2026-11-01T06:10:00Z', '2026-11-01T06:40:00Z', '2026-11-01T07:02:00Z'];
  const wall = ['01:50', '02:10', '02:40', '03:20', '03:50'].map(t => '2026-03-08T' + t + ':00');
  for (const values of [absolute, wall]) {
    assert.deepEqual([...values].reverse().sort((a, b) => displayClockOrder(a) - displayClockOrder(b)), values);
  }
});

test('calendar weeks start on the displayed Monday even across a clock or year boundary', () => {
  for (const [date, start, after] of [
    ['2030-10-30', '2030-10-28', '2030-11-04'], ['2030-11-03', '2030-10-28', '2030-11-04'],
    ['2030-11-04', '2030-11-04', '2030-11-11'], ['2031-01-01', '2030-12-30', '2031-01-06'],
    ['2024-03-31', '2024-03-25', '2024-04-01'], ['2024-02-29', '2024-02-26', '2024-03-04'],
  ]) {
    const day = parseDateKey(date)!;
    const original = day.getTime();
    const monday = mondayOfWeek(day);
    assert.equal(toDateKey(monday), start);
    assert.equal(toDateKey(addCalendarDays(monday, 7)), after);
    assert.equal(day.getTime(), original);
  }
  const distant = mondayOfWeek(parseDateKey('0099-12-23')!);
  assert.equal(distant.getDay(), 1);
  assert.equal(distant.getFullYear(), 99);
});
