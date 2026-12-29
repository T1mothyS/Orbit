import assert from 'node:assert/strict';
import test from 'node:test';
import { parseActivityReport, readActivity, readActivityMonth, readReportChange } from '../src/services/activity-reports.js';

const filters = { taskType: 'todo', reportSource: 'cloud' };
const window = {
  timezone: 'UTC', period: 'week', anchor: '2031-01-06', start: '2031-01-06', end: '2031-01-12',
  startAt: '2031-01-06T00:00:00.000Z', endAt: '2031-01-13T00:00:00.000Z', asOf: '2031-01-12T15:00:00.000Z',
};
const activity = {
  created: 0, actualCompleted: 0, backlog: 0, overdue: 0, aging: 0,
  averageCompletionHours: null, completionSamples: 0, rescheduled: null, notesAdded: 0,
  notesOptimized: null, aiConfirmed: null, reminderCompleted: 0, toolUses: 0,
  heatmap: Array.from({ length: 7 }, () => Array(24).fill(0)), categories: [],
  daily: [], coverage: { since: window.asOf, mode: 'none' }, metricDetails: {}, upcoming: [],
};
const snapshot = {
  filters, window, activity, trackingSince: window.asOf, historyTracked: false,
  tasks: { total: 0, pending: 0, completed: 0, unknownCompletedAt: 0, rate: null },
  reports: { total: 0, candidates: 0 }, knowledge: { active: 0, added: 0, reads: 0, citations: 0 },
  details: [], reportDetails: [], knowledgeDetails: [],
};
const signal = new AbortController().signal;
const live = { period: 'week', date: window.start, from: '', to: '' };
const report = {
  id: 'a/b', rangeStart: window.startAt, rangeEnd: window.endAt,
  insights: [], insightError: null, snapshotHash: 'sample', snapshot,
};

test('activity reads apply exact preferences without guessing the all filter or replaying a partial query', async () => {
  const calls: string[] = [];
  const read = await readActivity(async (url, init) => {
    calls.push(url);
    assert.equal(init.method, 'GET');
    assert.equal(init.cache, 'no-store');
    assert.ok(init.signal);
    return Response.json(calls.length === 1 ? { statisticsFilters: filters } : snapshot);
  }, live, signal);
  assert.deepEqual(calls, ['/api/orbit/preferences',
    '/api/orbit/statistics?period=week&taskType=todo&reportSource=cloud&date=2031-01-06']);
  assert.equal(read.data.activity.rescheduled, null);
  assert.equal(read.data.historyTracked, false);
  for (const bad of [{}, { statisticsFilters: { ...filters, reportSource: 'other' } }]) {
    const queries: string[] = [];
    await assert.rejects(readActivity(async url => {
      queries.push(url);
      return Response.json(bad);
    }, live, signal), /统计/);
    assert.deepEqual(queries, ['/api/orbit/preferences']);
  }
});

test('a partial, unrelated or malformed report cannot be used as an empty dashboard', async () => {
  for (const [body, status] of [
    [{ ...snapshot, window: { ...window, period: 'month' } }, 200],
    [{ ...snapshot, window: { ...window, anchor: '2031-01-07' } }, 200],
    [snapshot, 206], [snapshot, 202], [{ ...snapshot, filters: { ...filters, taskType: 'all' } }, 200],
    [{ ...snapshot, window: { ...window, timezone: 'not-a-zone' } }, 200],
    [{ ...snapshot, window: { ...window, end: '9999-01-01' } }, 200],
    [{ ...snapshot, window: { ...window, start: '2031-01-08' } }, 200],
    [{ ...snapshot, knowledgeDetails: [null] }, 200], [{ ...snapshot, reports: null }, 200],
    ...[{ heatmap: [[1, 2]] }, { metricDetails: { created: [null] } }, { daily: [null] },
      { notesAdded: -1 }, { completionSamples: false }, { categories: [null] }, { coverage: null },
    ].map(changes => [{ ...snapshot, activity: { ...activity, ...changes } }, 200] as const),
  ] as const) {
    await assert.rejects(readActivity(async url => url.endsWith('preferences')
      ? Response.json({ statisticsFilters: filters }) : Response.json(body, { status }), live, signal), /报告/);
  }
});

test('a selected report keeps its original range and filters, independent of live preferences', async () => {
  const calls: string[] = [];
  const read = await readActivity(async url => {
    calls.push(url);
    return Response.json(report);
  }, { reportId: report.id }, signal);
  assert.deepEqual(calls, ['/api/orbit/activity-reports/a%2Fb']);
  assert.deepEqual(read.report?.snapshot.filters, filters);
  const { filters: _old, ...old } = snapshot;
  assert.deepEqual(parseActivityReport({ ...report, snapshot: old }).snapshot, old);
  for (const changes of [
    { id: 'other' }, { rangeEnd: window.startAt }, { snapshot: null },
    { insights: [{ text: '记录', metrics: [], objects: [1] }] }, { deliveries: [null] },
  ]) assert.throws(() => parseActivityReport({ ...report, ...changes }, report.id), /报告/);
  for (const changed of [true, false]) assert.equal(await readReportChange(async url => {
    assert.equal(url, '/api/orbit/activity-reports/a%2Fb/current');
    return Response.json({ changed });
  }, report.id, signal), changed);
  for (const changed of [undefined, 1, 'no']) {
    await assert.rejects(readReportChange(async () => Response.json({ changed }), report.id, signal), /报告/);
  }
});

function liveWindow(value: typeof window, selection = live) {
  return readActivity(async url => Response.json(url.endsWith('preferences')
    ? { statisticsFilters: filters } : { ...snapshot, window: value }), selection, signal);
}

test('report range rejects an instant window that disagrees with the selected calendar week', async () => {
  await assert.rejects(liveWindow({
    ...window, startAt: '2031-01-13T00:00:00.000Z', endAt: '2031-01-20T00:00:00.000Z',
  }), /报告/);
  await assert.rejects(liveWindow({ ...window, startAt: '2031-01-06T08:00:00.000Z' }), /报告/);
  await assert.rejects(liveWindow({ ...window, endAt: '2031-01-12T23:59:59.999Z' }), /报告/);
});

test('report range checks natural periods even when the anchor is inside a different interval', async () => {
  const january = { ...window, start: '2031-01-01', end: '2031-01-31',
    startAt: '2031-01-01T00:00:00.000Z', endAt: '2031-02-01T00:00:00.000Z' };
  await assert.rejects(liveWindow(january), /报告/);
  await assert.rejects(liveWindow({ ...window, period: 'month' }, { ...live, period: 'month' }), /报告/);
  await assert.rejects(liveWindow({ ...january, period: 'year' }, { ...live, period: 'year' }), /报告/);
  await liveWindow({ ...january, period: 'month' }, { ...live, period: 'month' });
  const year = { ...january, end: '2031-12-31', endAt: '2032-01-01T00:00:00.000Z' };
  await liveWindow({ ...year, period: 'year' }, { ...live, period: 'year' });
});

test('report range uses zoned calendar dates for short, long and skipped days, not a fixed duration', async () => {
  for (const [timezone, period, start, end, startAt, endAt] of [
    ['America/New_York', 'week', '2026-03-02', '2026-03-08', '2026-03-02T05:00:00Z', '2026-03-09T04:00:00Z'],
    ['America/New_York', 'week', '2026-10-26', '2026-11-01', '2026-10-26T04:00:00Z', '2026-11-02T05:00:00Z'],
    ['Asia/Amman', 'month', '2011-04-01', '2011-04-30', '2011-03-31T22:00:00Z', '2011-04-30T21:00:00Z'],
    ['Pacific/Kiritimati', 'month', '1994-12-01', '1994-12-31', '1994-12-01T10:00:00Z', '1994-12-31T10:00:00Z'],
  ]) {
    const value = { ...window, timezone, period, start, end, startAt, endAt, anchor: start };
    assert.deepEqual((await liveWindow(value, { ...live, period, date: start })).data.window, value);
  }
});

test('report range respects a custom half-open partial day and rejects a different display date', async () => {
  const custom = { ...window, period: 'custom', end: window.start,
    startAt: '2031-01-06T10:15:00.000Z', endAt: '2031-01-06T20:00:00.000Z' };
  const select = { period: 'custom', from: custom.startAt, to: custom.endAt, date: '' };
  await liveWindow(custom, select);
  await assert.rejects(liveWindow({ ...custom, end: window.end }, select), /报告/);
});

test('report reads keep the canonical UTC boundary before local year zero without accepting overflow', async () => {
  const range = {
    ...window, period: 'month', timezone: 'Asia/Shanghai', start: '0000-01-01', anchor: '0000-01-01', end: '0000-01-31',
    startAt: '-000001-12-31T15:54:17.000Z', endAt: '0000-01-31T15:54:17.000Z',
  };
  const previous = (w: typeof window) => ({
    ...report, rangeStart: w.startAt, rangeEnd: w.endAt, snapshot: { ...snapshot, window: w },
  });
  const old = previous(range);
  assert.deepEqual(parseActivityReport(old), old);
  assert.deepEqual((await liveWindow(range, { ...live, period: 'month', date: range.anchor })).data.window, range);
  for (const startAt of ['-000001-11-31T00:00:00.000Z', '-000001-12-30T24:00:00.000Z']) {
    assert.throws(() => parseActivityReport(previous({ ...range, startAt })), /报告/);
  }
});

test('Home month summary uses the service clock and validates the complete unfiltered month', async () => {
  const month = {
    ...window, period: 'month', anchor: '2032-02-01', timezone: 'Asia/Shanghai', start: '2032-02-01', end: '2032-02-29',
    startAt: '2032-01-31T16:00:00.000Z', endAt: '2032-02-29T16:00:00.000Z', asOf: '2032-01-31T16:01:00.000Z',
  };
  const data = { ...snapshot, filters: { taskType: 'all', reportSource: 'all' }, window: month };
  const reading = await readActivityMonth(async path => {
    assert.equal(path, '/api/orbit/statistics?period=month');
    return Response.json(data);
  }, signal);
  assert.deepEqual(reading.window, month);
  for (const bad of [
    { ...data, filters },
    { ...data, window },
    { ...data, window: { ...month, anchor: '2032-02-02' } },
    { ...data, window: { ...month, startAt: month.asOf } },
    { ...data, window: { ...month, endAt: '2032-02-29T15:59:59.999Z' } },
    { ...data, window: { ...month, period: 'custom' } },
    { ...data, window: { ...month, asOf: month.endAt } },
    { ...data, window: { ...month, end: '2032-02-28' } },
  ]) await assert.rejects(() => readActivityMonth(async () => Response.json(bad), signal));
});
