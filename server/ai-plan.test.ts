import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildAiPlanSnapshot,
  normaliseAiPlanOperations,
  planScheduleBefore,
  previewAiPlanOperation,
  rawOperationsFromSnapshot,
  updateAiPlanOperation,
} from './ai-plan.js';

test('待确认计划为每个操作生成稳定编号并可编辑白名单字段', () => {
  const [operation] = normaliseAiPlanOperations([{
    type: 'create',
    data: {
      title: '整理资料',
      start_time: '2026-08-27T09:00:00',
      end_time: '2026-08-27T10:00:00',
      type: 'event',
    },
  }]);

  const updated = updateAiPlanOperation(operation, {
    title: '整理季度资料',
    startTime: '2026-08-27T10:30:00',
    endTime: '2026-08-27T11:30:00',
    location: '书房',
  });

  assert.equal(operation.key, '0');
  assert.equal(updated.key, '0');
  assert.equal(updated.data.title, '整理季度资料');
  assert.equal(updated.data.start_time, '2026-08-27T10:30:00');
  assert.equal(updated.data.end_time, '2026-08-27T11:30:00');
  assert.equal(updated.data.location, '书房');
  assert.throws(() => updateAiPlanOperation(operation, { category: 'work' }), /不允许编辑/);
});

test('无固定期限待办编辑时强制保持 todo 且清除结束时间', () => {
  const [operation] = normaliseAiPlanOperations([{
    type: 'create',
    data: {
      title: '长期待办',
      start_time: '2026-08-27T09:00:00',
      end_time: '2026-08-27T10:00:00',
      type: 'event',
      is_unscheduled: false,
    },
  }]);
  const updated = updateAiPlanOperation(operation, { isUnscheduled: true });
  assert.equal(updated.data.type, 'todo');
  assert.equal(updated.data.end_time, null);
  assert.equal(updated.data.all_day, false);
});

test('周期计划只允许编辑标题、起始日期、提醒时间和操作说明', () => {
  const [operation] = normaliseAiPlanOperations([{
    type: 'create_recurring',
    data: { title: '检查设备', notes: '记录结果' },
    recurrence: { frequency: 'interval', interval: 1, unit: 'month', anchorDate: '2026-08-27', reminderTime: '09:00' },
  }]);
  const updated = updateAiPlanOperation(operation, {
    title: '检查设备并记录',
    anchorDate: '2026-09-01',
    reminderTime: '10:30',
    actionGuide: '完成后登记结果',
  });
  assert.equal(updated.data.title, '检查设备并记录');
  assert.equal(updated.data.notes, '完成后登记结果');
  assert.equal(updated.recurrence?.anchorDate, '2026-09-01');
  assert.equal(updated.recurrence?.reminderTime, '10:30');
  assert.throws(() => updateAiPlanOperation(operation, { startTime: '2026-09-01T09:00:00' }), /不允许编辑/);
});

test('计划快照可从历史记录恢复原始操作', () => {
  const [operation] = normaliseAiPlanOperations([{ type: 'delete', scheduleId: 'schedule-1', data: {} }]);
  const snapshot = buildAiPlanSnapshot({
    id: 'plan-1',
    expiresAt: Date.now() + 60_000,
    warnings: [],
    targetCalendarId: 'personal',
    today: '2026-08-27',
    intent: 'delete',
    reply: '请确认',
    operations: [operation],
  });
  const restored = rawOperationsFromSnapshot(snapshot);
  assert.deepEqual(restored[0], operation);
});

test('time comparison keeps the captured fields separately from edits and the live schedule', () => {
  const source = { title: '走访', type: 'event' as const, all_day: false,
    start_time: '2032-12-31T03:30:00Z', end_time: '2032-12-31T04:00:00Z' };
  const before = planScheduleBefore(source);
  assert.deepEqual(planScheduleBefore({ ...source, location: '图书馆', notes: '下午闭馆' }),
    { ...before, location: '图书馆', notes: '下午闭馆' });
  const [update] = normaliseAiPlanOperations([{
    type: 'update', scheduleId: 's', before, data: { end_time: '2032-12-31T06:00:00Z' },
  }]);
  source.all_day = true;
  source.end_time = '2032-12-31T08:00:00Z';
  const preview = previewAiPlanOperation(update);
  assert.equal(preview.before?.allDay, false);
  assert.equal(preview.before?.endTime, '2032-12-31T04:00:00Z');
  assert.equal(preview.startTime, null);
  assert.deepEqual(preview.effectiveTime, {
    startTime: '2032-12-31T03:30:00Z', endTime: '2032-12-31T06:00:00Z',
    allDay: false, isUnscheduled: false, scheduleType: 'event',
  });
  const snapshot = buildAiPlanSnapshot({ id: 'p', expiresAt: 1, warnings: [], targetCalendarId: 'personal',
    today: '2032-12-30', intent: 'update', reply: '预览', operations: [update] });
  const [again] = rawOperationsFromSnapshot(JSON.parse(JSON.stringify(snapshot)));
  assert.deepEqual(previewAiPlanOperation(again), preview);
  assert.deepEqual(again.data, { end_time: '2032-12-31T06:00:00Z' });
  assert.equal(previewAiPlanOperation({ ...again, data: { end_time: null } }).effectiveTime?.endTime, null);
  assert.equal(previewAiPlanOperation({ ...again, data: { title: '更新' } }).effectiveTime?.endTime, before.endTime);
  assert.equal(previewAiPlanOperation({ ...again, before: { title: '旧记录', startTime: source.start_time } }).effectiveTime, undefined);
});

test('a title-only change must not erase the two written dates of an all-day plan', () => {
  const [operation] = normaliseAiPlanOperations([{
    type: 'create', data: {
      type: 'event', title: '假期', all_day: true,
      start_time: '2032-12-31T00:00:00', end_time: '2033-01-02T00:00:00',
    },
  }]);
  const renamed = updateAiPlanOperation(operation, { title: '元旦假期' });
  assert.deepEqual(renamed.data, { ...operation.data, title: '元旦假期' });
  assert.equal(updateAiPlanOperation(renamed, { endTime: null }).data.end_time, null);
});

test('a span inherited from a schedule remains inherited through a title change', () => {
  const [operation] = normaliseAiPlanOperations([{
    type: 'update', scheduleId: 'event',
    before: { scheduleType: 'event', startTime: '2032-12-31T00:00:00', endTime: '2033-01-02T00:00:00', allDay: true, isUnscheduled: false },
    data: { type: 'event', title: '假期', all_day: true },
  }]);
  const renamed = updateAiPlanOperation(operation, { title: '元旦假期' });
  assert.deepEqual(renamed.data, { ...operation.data, title: '元旦假期' });
  assert.equal(previewAiPlanOperation(renamed).effectiveTime?.endTime, operation.before?.endTime);
  assert.throws(() => updateAiPlanOperation(renamed, { startTime: '2033-01-03T00:00:00' }), /结束日期/);
});

test('a reloaded update inherits the original start and keeps a changed end across a second edit', () => {
  const before = planScheduleBefore({
    title: '走访', type: 'event', all_day: false, start_time: '2032-12-31T03:30:22.125Z', end_time: '2032-12-31T04:45:00Z',
  });
  const [update] = normaliseAiPlanOperations([{
    type: 'update', scheduleId: 's', before, data: { title: before.title, type: 'event' },
  }]);
  const edited = updateAiPlanOperation(update, { endTime: '2032-12-31T05:15:00.000Z' });
  const snapshot = buildAiPlanSnapshot({
    id: 'pending-3', expiresAt: Date.UTC(2032, 11, 31), warnings: [], targetCalendarId: 'calendar',
    today: '2032-12-30', intent: 'update', reply: '待确认', operations: [edited], revision: 4,
  });
  const [reloaded] = rawOperationsFromSnapshot(JSON.parse(JSON.stringify(snapshot)));
  const changed = updateAiPlanOperation(reloaded, { title: '整理材料' });
  assert.deepEqual(changed.data, { title: '整理材料', type: 'event', end_time: '2032-12-31T05:15:00.000Z' });
  assert.deepEqual(previewAiPlanOperation(changed).effectiveTime, {
    startTime: before.startTime, endTime: changed.data.end_time, allDay: false, isUnscheduled: false, scheduleType: 'event',
  });
  assert.throws(() => updateAiPlanOperation(changed, { endTime: '2032-12-31T02:09:00Z' }), /早于/);
  assert.throws(() => updateAiPlanOperation(changed, { endTime: '2033-02-29T02:09:00Z' }), /格式/);
});
