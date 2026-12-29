import { test } from 'node:test';
import assert from 'node:assert/strict';
import { conversationPlanLabels, conversationScheduleLabel as label } from '../src/utils/schedule-label.js';
import { planScheduleBefore, previewAiPlanOperation } from './ai-plan.js';

test('chat cards keep calendar keys and floating hours even when the host skips a local clock', () => {
  const today = '2032-12-30';
  assert.equal(label(today, '2032-12-31T00:00Z', null, true), '明天 全天');
  assert.equal(label(today, '2032-12-31', null, true), '明天 全天');
  assert.equal(label(today, '2026-03-08T02:30:00'), '2026/03/08 · 周日 02:30');
  assert.equal(label(today, '2032-12-30T23:55', '2032-12-31T00:05'), '今天 23:55 – 次日 00:05');
  assert.equal(label(today, '2032-12-31T23:55', '2033-01-01T00:05'), '2032/12/31 · 周五 23:55 – 2033/01/01 · 周六 00:05');
  assert.equal(label(today, '2032-12-30T23:55', '2032-12-31T00:05', false, true), '今天 23:55');
  assert.equal(label(today, '2032-02-30T12:00'), '时间待核对');
});

test('absolute chat times stay paired with the device day', () => {
  const instant = new Date('2032-12-30T18:30:00Z');
  const pad = (part: number) => String(part).padStart(2, '0');
  const today = [instant.getFullYear(), pad(instant.getMonth() + 1), pad(instant.getDate())].join('-');
  const expected = '今天 ' + pad(instant.getHours()) + ':' + pad(instant.getMinutes());
  assert.equal(label(today, instant.toISOString()), expected);
  assert.equal(label(today, '2032-12-31 02:30:00+0800'), expected);
});

test('an older all-day card with an absent date or unusable end is labelled for review', () => {
  const today = '2032-12-30';
  assert.equal(label(today, null as unknown as string, '2032-12-31', true), '日期待核对');
  assert.equal(label(today, '2032-02-30', '2032-12-31', true), '日期待核对');
  assert.equal(label(today, today, {} as unknown as string, true), '今天 全天 · 结束日期待核对');
  assert.equal(label(today, today, '2032-12-29', true), '今天 全天 · 结束日期待核对');
});

test('a partial update uses captured all-day fields without changing the submitted values', () => {
  const before = planScheduleBefore({ title: '远足', type: 'event', all_day: true, start_time: '2032-12-31T00:00Z' });
  const data = { end_time: '2033-01-02T00:00Z' };
  const operation = previewAiPlanOperation({ key: '0', type: 'update', scheduleId: 'one', before, data });
  const result = conversationPlanLabels('2032-12-30', operation);
  assert.equal(result.originalTime, '明天 全天');
  assert.equal(result.timeLabel, '全天 · 开始 2032/12/31 · 周五 · 结束 2033/01/02 · 周日');
  assert.deepEqual(data, { end_time: '2033-01-02T00:00Z' });
  assert.equal(operation.startTime, null);
});

test('moving an unscheduled plan to the calendar requires an explicit start instead of its storage placeholder', () => {
  const before = planScheduleBefore({ title: '选日期', type: 'todo', all_day: false,
    is_unscheduled: true, start_time: '2000-01-01T00:00:00Z' });
  const preview = (patch: Record<string, unknown>) => {
    const operation = previewAiPlanOperation({ type: 'update', key: '0', scheduleId: 'pending',
      before, data: { type: 'todo', ...patch } });
    return conversationPlanLabels('2032-12-30', operation);
  };
  assert.equal(preview({ title: '待安排' }).timeLabel, '无具体日期 · 挂起待办');
  const missing = preview({ is_unscheduled: false });
  assert.equal(missing.originalTime, '无固定日期');
  assert.equal(missing.timeLabel, '时间待确认');
  assert.equal(preview({ is_unscheduled: false, start_time: '2032-12-31T12:30:00' }).timeLabel, '明天 12:30');
});

test('an older deletion card without a before snapshot can still show an explicit operation time', () => {
  const result = conversationPlanLabels('2032-12-30', {
    key: '0', type: 'delete', title: '旧卡', startTime: '2032-12-31T09:15',
  });
  assert.equal(result.timeLabel, '明天 09:15');
});
