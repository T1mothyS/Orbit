import test from 'node:test';
import assert from 'node:assert/strict';
import { planEditTimes, changedPlanTimes, movedPlanEnd } from '../src/components/plan-edit-time.js';
import { previewAiPlanOperation, updateAiPlanOperation } from './ai-plan.js';

const zone = 'America/Los_Angeles';
const start = '2026-11-01T08:30:22.019Z';
const end = '2026-11-01T09:30:42.250Z';
const op = { key: '0', type: 'create' as const,
  data: { type: 'event', title: '秋日行程', start_time: start, end_time: end } };

test('draft edit keeps both sides of a repeated hour and all unedited precision', () => {
  const item = previewAiPlanOperation(op);
  const form = planEditTimes(item, zone);
  assert.deepEqual([form.startDate, form.startTime, form.endDate, form.endTime], ['2026-11-01', '01:30', '2026-11-01', '01:30']);
  assert.deepEqual(changedPlanTimes(item, form, zone), {});
  const patch = changedPlanTimes(item, { ...form, endTime: '01:45' }, zone);
  assert.deepEqual(patch, { endTime: '2026-11-01T09:45:00.000Z' });
  const edited = updateAiPlanOperation(op, patch);
  assert.deepEqual(edited.data, { ...op.data, end_time: '2026-11-01T09:45:00.000Z' });
  assert.equal(op.data.end_time, end);
});

test('a draft cannot silently substitute an absolute clock in a gap or invert a range', () => {
  const item = previewAiPlanOperation(op);
  const form = planEditTimes(item, zone);
  assert.throws(() => changedPlanTimes(item, { ...form, endDate: '2026-03-08', endTime: '02:20' }, zone), /不存在/);
  assert.throws(() => changedPlanTimes(item, { ...form, endDate: '2026-10-31' }, zone), /不能早于/);
  assert.deepEqual(changedPlanTimes(item, { ...form, endTime: '' }, zone), { endTime: null });
});

test('floating draft clocks and cycle dates have no instant conversion', () => {
  const item = { ...previewAiPlanOperation(op), startTime: '2026-03-08T02:30:02', endTime: null };
  const form = planEditTimes(item, zone);
  assert.deepEqual([form.startDate, form.startTime], ['2026-03-08', '02:30']);
  assert.deepEqual(changedPlanTimes(item, { ...form, startTime: '02:40' }, zone), { startTime: '2026-03-08T02:40:00' });
  const cycle = { ...item, type: 'update' as const, scheduleId: 'reminder-cycle:one', startTime: '2026-05-02T00:00:00Z' };
  const fields = planEditTimes(cycle, zone);
  assert.equal(fields.startDate, '2026-05-02');
  assert.equal(fields.allDay, true);
  assert.deepEqual(changedPlanTimes(cycle, { ...fields, startDate: '2026-05-03' }, zone), { startTime: '2026-05-03T00:00:00' });
});

test('moving an existing all-day plan keeps the written span over the year boundary', () => {
  const plan = { ...op, data: { ...op.data, all_day: true, start_time: '2032-12-30T00:00:00', end_time: '2033-01-02T00:00:00' } };
  const item = previewAiPlanOperation(plan);
  const form = planEditTimes(item, zone);
  const startDate = '2032-12-31';
  const endDate = movedPlanEnd(item, startDate);
  assert.equal(endDate, '2033-01-03');
  const patch = changedPlanTimes(item, { ...form, startDate, endDate }, zone);
  const updated = updateAiPlanOperation(plan, patch);
  assert.deepEqual(updated.data, { ...plan.data, start_time: '2032-12-31T00:00:00', end_time: '2033-01-03T00:00:00' });
  assert.throws(() => updateAiPlanOperation(plan, { endTime: '2032-12-29T00:00:00' }), /结束日期/);
  assert.equal(movedPlanEnd(item, '9999-12-31'), '');
});

test('a cycle move with no chosen date cannot borrow the original date from the calendar', () => {
  const item = { ...previewAiPlanOperation(op), type: 'update' as const, scheduleId: 'reminder-cycle:second',
    startTime: null, effectiveTime: { startTime: start, endTime: end, allDay: true, scheduleType: 'event' as const, isUnscheduled: false } };
  const form = planEditTimes(item, zone);
  assert.equal(form.startDate, '');
  assert.equal(form.endDate, '');
  assert.deepEqual(changedPlanTimes(item, { ...form, startDate: '2026-11-22' }, zone), { startTime: '2026-11-22T00:00:00' });
});

test('floating endpoints retain their written order across the host daylight gap', () => {
  const start_time = '2026-03-08T02:40:00';
  const end_time = '2026-03-08T03:20:00';
  const one = { ...op, data: { ...op.data, start_time, end_time } };
  const renamed = updateAiPlanOperation(one, { title: '春季行程' });
  assert.deepEqual(renamed.data, { ...one.data, title: '春季行程' });
  assert.throws(() => updateAiPlanOperation(one, { startTime: end_time, endTime: start_time }), /早于/);
});

test('a changed absolute draft endpoint cannot become a floating time next to an instant', () => {
  assert.throws(() => updateAiPlanOperation(op, { endTime: '2026-11-03T11:00:00' }), /时区格式/);
  assert.equal(updateAiPlanOperation(op, { title: '秋季行程' }).data.start_time, start);
});
