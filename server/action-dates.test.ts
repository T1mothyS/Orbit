import test from 'node:test';
import assert from 'node:assert/strict';
import type { ActionItem } from '../src/types/action-center.js';
import { actionPlan, actionTime } from '../src/features/actions/actionDates.js';

const shanghai = { timezone: 'Asia/Shanghai', date: '2033-01-01' };
const event: ActionItem = {
  id: 'schedule:book', sourceType: 'schedule', sourceId: 'book', instanceId: null, title: '还书',
  dueAt: '2032-12-31T16:30:00.000Z', endAt: '2032-12-31T17:05:00Z', status: 'today', priority: 'medium',
  nextAction: '', itemType: 'event', allDay: false, isUnscheduled: false, completedAt: null, completionId: null, proof: null,
};

test('action labels pair instants, floating clocks and civil dates with the correct weekday', () => {
  assert.equal(actionPlan(event, shanghai), '01/01 · 周六 00:30–01:05');
  assert.equal(actionTime('2032-12-31 16:30:00+0000', shanghai), '01/01 · 周六 00:30');
  assert.equal(actionTime('2032-02-29T23:30:00', shanghai), '2032/02/29 · 周日 23:30');
  assert.equal(actionPlan({ ...event, allDay: true }, shanghai), '2032/12/31 · 周五 全天');
  assert.equal(actionTime('2032-02-30T23:30:00', shanghai), '时间待核对');
  assert.equal(actionTime('2033-01-01T12:00', shanghai, 'invalid'), '01/01 · 周六 12:00 · 结束时间待核对');
  assert.equal(actionTime('2033-01-01T12:00', {}), '2033/01/01 · 周六 12:00');
});

test('an event spanning a repeated hour, local midnight or a new year keeps both endpoints intelligible', () => {
  const la = { timezone: 'America/Los_Angeles', date: '2032-11-07' };
  assert.equal(actionTime('2032-11-07T08:55Z', la, '2032-11-07T09:05Z'), '11/07 · 周日 01:55 (UTC-07:00)–01:05 (UTC-08:00)');
  assert.equal(actionTime('2033-01-01T23:45', shanghai, '2033-01-02T00:05'), '01/01 · 周六 23:45 – 次日 00:05');
  assert.equal(actionTime('2032-12-31T15:00Z', shanghai, '2032-12-31T16:05Z'),
    '2032/12/31 · 周五 23:00 – 2033/01/01 · 周六 00:05');
});

test('an unscheduled placeholder and a completed cycle projected from a receipt do not become planned dates', () => {
  assert.equal(actionPlan({ ...event, isUnscheduled: true, itemType: 'todo' }, shanghai), '');
  const cycle: ActionItem = { ...event, sourceType: 'reminder', itemType: 'recurring', instanceId: 'cycle', allDay: true,
    status: 'completed', completedAt: event.dueAt, endAt: null };
  assert.equal(actionPlan(cycle, shanghai), '');
  assert.equal(actionPlan({ ...cycle, dueAt: '2033-01-01T23:59:59', plannedAt: '2032-12-31T00:00' }, shanghai),
    '安排 2032/12/31 · 周五 · 到期 2033/01/01 · 周六');
});

test('all-day event endpoints stay on the written days without assuming end-day inclusion', () => {
  const long = { ...event, allDay: true, dueAt: '2032-12-31', endAt: '2033-01-02T00:00:00' };
  const view = { date: '2032-12-31', timezone: 'Pacific/Kiritimati' };
  assert.equal(actionPlan(long, view), '全天 · 开始 2032/12/31 · 周五 · 结束 2033/01/02 · 周日');
  assert.equal(actionPlan({ ...long, endAt: '2032-12-31T00:00:00Z' }, view), '12/31 · 周五 全天');
  assert.equal(actionPlan({ ...long, itemType: 'todo' }, view), '12/31 · 周五 全天');
  assert.equal(actionPlan({ ...long, endAt: '2032-12-30' }, view), '12/31 · 周五 全天 · 结束日期待核对');
  assert.equal(actionPlan({ ...long, endAt: 'invalid' }, view), '12/31 · 周五 全天 · 结束日期待核对');
});

test('a rollback past midnight renders both offsets and the two local calendar dates', () => {
  const local = { date: '2009-11-01', timezone: 'America/St_Johns' };
  assert.equal(actionTime('2009-11-01T02:30:15Z', local, '2009-11-01T02:32:15Z'),
    '11/01 · 周日 00:00 (UTC-02:30) – 10/31 · 周六 23:02 (UTC-03:30)');
});
