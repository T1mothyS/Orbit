import test from 'node:test';
import assert from 'node:assert/strict';
import type { AiSchedulePlan } from '../src/utils/chat-types';
import { draftPatch, hasDraftChanges, reviewDraft, startDraft } from '../src/components/plan-draft.js';
import { previewAiPlanOperation, updateAiPlanOperation } from './ai-plan.js';
import { includesDraft, mergeDraftReceipt, savePlanDraft, samePlanRows } from '../src/services/plan-draft.js';
import { JsonRequestError } from '../src/services/json-client.js';
import { validPlan } from '../src/services/chat-timeline.js';

const zone = 'America/Los_Angeles';
const row = { key: '0', type: 'create' as const, title: '整理资料', location: '办公室',
  startTime: '2026-11-01T08:30:06.125Z', endTime: '2026-11-01T09:30:25.630Z', scheduleType: 'event' as const };
const plan: AiSchedulePlan = { id: 'p1', state: 'pending', revision: 2, warnings: [], expiresAt: '2032-10-15T03:30:00Z', operations: [row] };
const updated = { ...plan, revision: 3, operations: [{ ...row, title: '整理文章' }] };

test('the plan reader keeps legacy original dates but never renders an unusable comparison', async () => {
  const withPrior = { ...row, type: 'update' as const, scheduleId: 'meeting', before: { title: '旧标题', startTime: row.startTime } };
  const base = { ...plan, operations: [withPrior] };
  assert.equal(validPlan(base), true);
  const accepted: string[] = [];
  for (const [key, value] of Object.entries({
    original: { before: { title: { value: '标题' } } },
    flags: { allDay: 'false' },
    projected: { effectiveTime: { startTime: 3 } },
    timings: { effectiveTime: { scheduleType: 'todo', isUnscheduled: 'false' } },
  })) {
    const next = { ...updated, operations: [{ ...withPrior, title: '新标题', ...value }] };
    if (validPlan(next)) accepted.push(key);
    else await assert.rejects(savePlanDraft(async () => Response.json({ success: true, plan: next }),
      base, '0', { title: '新标题' }), { name: 'UnknownWrite' });
  }
  assert.deepEqual(accepted, []);
});

test('a draft save carries the original revision and needs the matching edited plan', async () => {
  const patch = { title: '整理文章' };
  const response = { success: true, planId: plan.id, plan: updated };
  assert.deepEqual(await savePlanDraft(async (path, init) => {
    assert.equal(path, '/api/ai-chat/plans/p1/operations/0');
    assert.equal(init.method, 'PATCH');
    assert.deepEqual(JSON.parse(String(init.body)), { expectedRevision: 2, ...patch });
    return Response.json(response);
  }, plan, '0', patch), updated);
  for (const override of [
    { success: false }, { error: '未确认' }, { planId: 'p2' }, { plan }, { plan: { ...updated, revision: 4 } },
    { plan: { ...updated, state: 'cancelled' } }, { plan: { ...updated, id: 'p2' } },
    { plan: { ...updated, operations: [row] } }, { plan: { ...updated, warnings: null } },
    { plan: { ...updated, operations: [{ ...row, title: '整理文章', notes: {} }] } },
  ]) {
    await assert.rejects(savePlanDraft(async () => Response.json({ ...response, ...override }), plan, '0', patch), { name: 'UnknownWrite' });
  }
  await assert.rejects(savePlanDraft(async () => Response.json(response, { status: 206 }), plan, '0', patch), { name: 'UnknownWrite' });
  await assert.rejects(savePlanDraft(async () => Response.json({ error: '稍后核对' }, { status: 503 }), plan, '0', patch),
    { name: 'UnknownWrite', message: '稍后核对' });
  await assert.rejects(savePlanDraft(async () => Response.json({ error: '计划已更新' }, { status: 409 }), plan, '0', patch),
    error => error instanceof JsonRequestError && error.status === 409);
});

test('only the matching, older pending row can receive a draft acknowledgement', () => {
  const message = { type: 'plan', plan };
  assert.deepEqual(mergeDraftReceipt(message, updated), { type: 'plan', plan: updated });
  for (const plan of [updated, { ...updated, revision: 4 }, { ...updated, revision: 2, state: 'completed' },
    { ...updated, revision: 2, id: 'p2' }]) {
    const current = { ...message, plan };
    assert.equal(mergeDraftReceipt(current, updated), current);
  }
  assert.equal(samePlanRows(plan, { ...updated, operations: [] }), false);
  assert.equal(samePlanRows(plan, { ...updated, operations: [{ ...row, key: 'other' }] }), false);
  assert.equal(samePlanRows(plan, { ...updated, operations: [{ ...row, type: 'update', scheduleId: 'e2' }] }), false);
});

test('choosing a newer title keeps the local note and other changed fields', () => {
  const draft = startDraft(plan, row, zone);
  draft.form.title = '校对资料';
  draft.form.notes = '带印章';
  const current = { ...updated, operations: [{ ...updated.operations[0], location: '阅览室' }] };
  const first = reviewDraft(draft, current);
  assert.equal(first.kind, 'compare');
  assert.equal(first.ready, false);
  assert.deepEqual(first.changes.filter(change => change.conflict).map(change => change.field), ['title']);
  const merged = reviewDraft(draft, current, { title: 'latest' });
  assert.equal(merged.kind, 'compare');
  assert.equal(merged.ready, true);
  assert.equal(merged.combined.form.location, '阅览室');
  assert.equal(hasDraftChanges(merged.combined), true);
  assert.deepEqual(draftPatch(merged.combined), { title: '整理文章', notes: '带印章' });
  assert.equal(draft.form.title, '校对资料');
});

test('repeated times are a group, preserving both offsets when keeping the original timing', () => {
  const draft = startDraft(plan, row, zone);
  draft.form.endTime = '01:45';
  const current = { ...updated, operations: [{ ...row, startTime: '2026-11-01T09:30:06.125Z' }] };
  const merged = reviewDraft(draft, current, { timing: 'mine' });
  assert.equal(merged.kind, 'compare');
  assert.equal(merged.changes[0].conflict, true);
  assert.match(merged.changes[0].mine, /UTC-07:00/);
  assert.match(merged.changes[0].latest, /UTC-08:00/);
  assert.deepEqual(draftPatch(merged.combined), { title: row.title, type: 'event', isUnscheduled: false, allDay: false,
    startTime: row.startTime, endTime: '2026-11-01T09:45:00.000Z' });
  const theirs = reviewDraft(draft, current, { timing: 'latest' });
  assert.equal(theirs.kind, 'compare');
  assert.deepEqual(draftPatch(theirs.combined), { title: row.title });
  assert.equal(hasDraftChanges(theirs.combined), false);
  merged.combined.form.endTime = merged.combined.original.endTime;
  assert.equal(hasDraftChanges(merged.combined), true);
  assert.equal(draftPatch(merged.combined).startTime, row.startTime);
});

test('a kept multi-day group survives a later single day, timed edit or suspension', () => {
  const span = { key: row.key, type: row.type, data: { title: row.title, type: 'event', all_day: true,
    start_time: '2032-12-31T00:00:00', end_time: '2033-01-02T00:00:00' } };
  const original = { ...plan, operations: [previewAiPlanOperation(span)] };
  const draft = startDraft(original, original.operations[0], zone);
  draft.form.startDate = '2033-01-07';
  for (const data of [
    { ...span.data, end_time: null },
    { title: row.title, type: 'event', all_day: false, start_time: row.startTime, end_time: row.endTime },
    { title: row.title, type: 'todo', all_day: false, is_unscheduled: true, start_time: row.startTime },
  ]) {
    const remote = { ...span, data };
    const current = { ...updated, operations: [previewAiPlanOperation(remote)] };
    const merge = reviewDraft(draft, current, { timing: 'mine' });
    assert.equal(merge.kind, 'compare');
    assert.equal(merge.ready, true);
    assert.equal(merge.changes[0].conflict, true);
    const patch = draftPatch(merge.combined);
    const saved = updateAiPlanOperation(remote, patch);
    assert.equal(saved.data.start_time, '2033-01-07T00:00:00');
    assert.equal(saved.data.end_time, '2033-01-09T00:00:00');
    assert.equal(includesDraft(previewAiPlanOperation(saved), patch), true);
    assert.throws(() => updateAiPlanOperation(remote, { ...patch, endTime: '2033-01-06T00:00:00' }), /结束日期/);
  }
  const timed = { ...span, data: { ...span.data, all_day: false, start_time: row.startTime, end_time: row.endTime } };
  assert.equal(updateAiPlanOperation(timed, { allDay: true }).data.end_time, null);
});

test('a raw null for an omitted end cannot acknowledge removal of an inherited end', async () => {
  const operation = {
    type: 'update' as const, key: row.key, scheduleId: 'walk', data: { title: row.title, type: 'event' },
    before: { title: row.title, startTime: row.startTime, endTime: row.endTime, scheduleType: 'event', allDay: false, isUnscheduled: false },
  };
  const prior = previewAiPlanOperation(operation);
  const base = { ...plan, operations: [prior] };
  const change = { title: row.title, endTime: null };
  const remote = updateAiPlanOperation(operation, { location: '新地点' });
  const next = previewAiPlanOperation(remote);
  assert.equal(next.endTime, null);
  assert.equal(next.effectiveTime?.endTime, row.endTime);
  assert.equal(includesDraft(next, change), false);
  const current = { ...updated, operations: [next] };
  await assert.rejects(savePlanDraft(async () => Response.json({ success: true, plan: current }), base, row.key, change),
    { name: 'UnknownWrite' });
  const draft = startDraft(base, prior, zone);
  draft.form.endTime = '';
  assert.deepEqual(draftPatch(draft), change);
  const merge = reviewDraft(draft, current);
  assert.equal(merge.kind, 'compare');
  assert.equal(merge.ready, true);
  assert.equal(merge.combined.form.location, '新地点');
  const patch = draftPatch(merge.combined);
  const saved = previewAiPlanOperation(updateAiPlanOperation(remote, patch));
  assert.equal(saved.effectiveTime?.endTime, null);
  assert.equal(includesDraft(saved, patch), true);
});

test('a plan draft compares submitted titles to the original, then to the chosen revision', () => {
  const draft = startDraft(plan, row, zone);
  assert.equal(hasDraftChanges(draft), false);
  draft.form.title = '  ' + row.title + ' ';
  assert.equal(hasDraftChanges(draft), false);
  const result = reviewDraft(draft, updated);
  assert.equal(result.kind, 'compare');
  assert.equal(result.ready, true);
  assert.equal(result.combined.form.title, updated.operations[0].title);
  assert.equal(hasDraftChanges(result.combined), false);
  result.combined.form.startDate = '2032-01-';
  assert.equal(hasDraftChanges(result.combined), true);
  result.combined.form.startDate = result.combined.original.startDate;
  assert.equal(hasDraftChanges(result.combined), false);
});

for (const mine of ['11:00', '10:00']) {
  test('returning to the latest wall time after keeping ' + mine + ' releases the plan guard', () => {
    const original = { ...row, startTime: '2032-10-20T09:00:00', endTime: '2032-10-20T12:00:00' };
    const draft = startDraft({ ...plan, operations: [original] }, original, zone);
    draft.form.startTime = mine;
    const newer = { ...original, startTime: '2032-10-20T10:00:00' };
    const merged = reviewDraft(draft, { ...updated, operations: [newer] }, { timing: 'mine' });
    assert.equal(merged.kind, 'compare');
    assert.equal(merged.ready, true);
    if (mine !== '10:00') assert.equal(hasDraftChanges(merged.combined), true);
    merged.combined.form.startTime = '10:00';
    assert.equal(draftPatch(merged.combined).startTime, newer.startTime);
    assert.equal(hasDraftChanges(merged.combined), false);
    const later = { ...updated, revision: 4, operations: [{ ...newer, startTime: '2032-10-20T10:15:00' }] };
    const refreshed = reviewDraft(merged.combined, later);
    assert.equal(refreshed.kind, 'compare');
    assert.equal(refreshed.ready, true);
    assert.equal(refreshed.combined.form.startTime, '10:15');
    assert.equal(hasDraftChanges(refreshed.combined), false);
  });
}

test('the retained seconds still count if both starts display the same minute', () => {
  const original = { ...row, startTime: '2032-10-20T09:00:14.130', endTime: '2032-10-20T12:00:00' };
  const draft = startDraft({ ...plan, operations: [original] }, original, zone);
  draft.form.endTime = '11:30';
  const newer = { ...original, startTime: '2032-10-20T09:00:14.230' };
  const merged = reviewDraft(draft, { ...updated, operations: [newer] }, { timing: 'mine' });
  assert.equal(merged.kind, 'compare');
  merged.combined.form.endTime = merged.combined.original.endTime;
  assert.equal(draftPatch(merged.combined).startTime, original.startTime);
  assert.equal(hasDraftChanges(merged.combined), true);
});

for (const [name, fields] of [
  ['all-day event', { allDay: true }],
  ['timed task', { scheduleType: 'todo' as const }],
  ['cycle move', { type: 'update' as const, scheduleId: 'reminder-cycle:october' }],
] as const) {
  test('a kept ' + name + ' can return to the latest day with its untouched, derived end date', () => {
    const original = { ...row, ...fields, startTime: '2032-10-20T00:00:00', endTime: null };
    const draft = startDraft({ ...plan, operations: [original] }, original, zone);
    draft.form.startDate = '2032-10-22';
    const newer = { ...original, startTime: '2032-10-21T00:00:00' };
    const merged = reviewDraft(draft, { ...updated, operations: [newer] }, { timing: 'mine' });
    assert.equal(merged.kind, 'compare');
    assert.equal(merged.ready, true);
    assert.equal(hasDraftChanges(merged.combined), true);
    merged.combined.form.startDate = '2032-10-21';
    assert.equal(draftPatch(merged.combined).startTime, newer.startTime);
    assert.equal(hasDraftChanges(merged.combined), false);
  });
}

test('keeping an all-day span still protects a different end and manually entered hidden fields', () => {
  const old = { ...row, allDay: true, startTime: '2032-10-20T00:00:00', endTime: '2032-10-22T00:00:00' };
  const newer = { ...old, startTime: '2032-10-21T00:00:00', endTime: '2032-10-23T00:00:00' };
  const draft = startDraft({ ...plan, operations: [old] }, old, zone);
  draft.form.startDate = '2032-10-21';
  for (const endTime of ['2032-10-24T00:00:00', newer.endTime]) {
    const merged = reviewDraft(draft, { ...updated, operations: [{ ...newer, endTime }] }, { timing: 'mine' });
    assert.equal(merged.kind, 'compare');
    assert.equal(draftPatch(merged.combined).endTime, newer.endTime);
    assert.equal(hasDraftChanges(merged.combined), endTime !== newer.endTime);
    merged.combined.form.endDate = '2032-10-25';
    assert.equal(hasDraftChanges(merged.combined), true);
  }
});
