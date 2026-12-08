import assert from 'node:assert/strict';
import test from 'node:test';
import { addCalendarDays, addCalendarMonths, calendarDay, calendarValue, isCalendarDate } from '../../src/ui/dateValue';
import { isClockTime } from '../../src/ui/TimePicker';

test('date values preserve the exact Gregorian date and reject rollover', () => {
  for (const date of ['0001-01-01', '2000-02-29', '2024-02-29', '2011-12-30', '9999-12-31']) {
    assert.equal(calendarValue(calendarDay(date)!), date);
  }
  for (const date of ['', '0000-01-01', '1900-02-29', '2026-02-29', '2026-04-31', '2026-13-01', '2026-9-01', '2026-12-08T00:00']) {
    assert.equal(isCalendarDate(date), false, date);
  }
});

test('calendar navigation handles leap years, short months and rollover across December', () => {
  const january = calendarDay('2024-01-31')!;
  assert.equal(calendarValue(addCalendarMonths(january, 1)), '2024-02-29');
  assert.equal(calendarValue(addCalendarMonths(january, -1)), '2023-12-31');
  assert.equal(calendarValue(addCalendarDays(calendarDay('2024-02-29')!, 1)), '2024-03-01');
});

test('24-hour time accepts every minute and rejects incomplete or out-of-range input', () => {
  for (let hour = 0; hour < 24; hour++) {
    for (let minute = 0; minute < 60; minute++) {
      assert.equal(isClockTime(`${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`), true);
    }
  }
  for (const time of ['', '1:15', '01:5', '24:00', '19:60', '23:59:00', '00:00Z']) assert.equal(isClockTime(time), false, time);
});
