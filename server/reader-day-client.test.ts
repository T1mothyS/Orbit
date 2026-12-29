import test from 'node:test';
import assert from 'node:assert/strict';
import { readableDay, readDayBrief } from '../src/features/reports/reader-day.js';

const edition = 'a'.repeat(64);
const date = '2026-12-27';
const weather = { state: 'available', place: '合成地点', description: '晴', low: 0, high: 12 };
const entry = { sender: '测试', subject: '合成主题', action: '合成提示' };
const inbox = { label: '展示一封', entries: [entry] };
const response = { weather, inbox };

function read(body: unknown, status = 200) {
  return readDayBrief(async (url, init) => {
    assert.equal(url, '/api/daily-reports/' + date + '/personal?edition=' + edition);
    assert.equal(init.method, 'GET');
    assert.equal(init.cache, 'no-store');
    assert.ok(init.signal);
    return Response.json(body, { status });
  }, date, edition, new AbortController().signal);
}

test('visible issue uses displayed weather and mail fields only and accepts older row summaries', async () => {
  const data = await read({ weather: { ...weather, cached: true, rain: 70, code: 1 },
    inbox: { ...inbox, rows: ['unused'], entries: [{ ...entry, ignored: 'unused' }] } });
  assert.deepEqual(data, { weather: '合成地点 · 晴 · 0–12°C · 降雨 70% · 缓存预报', inbox });
  assert.deepEqual((await read(response)).inbox, inbox);
  assert.deepEqual(await read({ weather: { state: 'unconfigured' }, inbox: { label: '暂停', rows: [] } }),
    { weather: '', inbox: { label: '暂停' } });
  assert.equal((await read({ weather: { state: 'unavailable', place: '' }, inbox })).weather, '天气暂不可用');
});

test('invalid or incomplete personal summaries cannot be treated as a ready issue', async () => {
  for (const status of [202, 206]) await assert.rejects(read(response, status), /个人简报/);
  for (const body of [{}, { weather }, { inbox }, { ...response, success: false }, { ...response, error: '失败' },
    ...[{ ...weather, cached: 0 }, { ...weather, high: '12' }, { ...weather, place: {} }, {}]
      .map(weather => ({ weather, inbox })),
    ...[{}, { label: ' ' }, { ...inbox, entries: null }, { ...inbox, rows: [1] },
      ...[null, { ...entry, subject: {} }, { ...entry, sender: [] }, { ...entry, action: true }]
        .map(item => ({ ...inbox, entries: [item] }))].map(inbox => ({ weather, inbox })),
  ]) await assert.rejects(read(body), /个人简报/);
  let calls = 0;
  for (const [day, id] of [['2026-02-29', edition], [date, '']]) {
    await assert.rejects(readDayBrief(async () => { calls++; return Response.json(response); },
      day, id, new AbortController().signal), /个人简报/);
  }
  assert.equal(calls, 0);
});

test('day display checks task identity and refuses a malformed or ambiguous list', () => {
  const task = { id: 'a', title: '合成待办', label: '今日', href: '/today' };
  const event = { title: '合成日程', time: '全天', ended: false };
  const day = { tasks: [task], events: [event], remaining: 1 };
  assert.equal(readableDay(day), true);
  assert.equal(readableDay({ tasks: [], events: [], remaining: 0, error: '日程与待办读取失败' }), true);
  for (const partial of [{ tasks: null }, { tasks: [task, task] }, { tasks: [{ ...task, id: '' }] },
    { events: [{ ...event, conflict: 'yes' }] }, { events: [null] }, { remaining: -1 }]) {
    assert.equal(readableDay({ ...day, ...partial }), false);
  }
});

test('a day cannot have a hidden remainder with both of its visible lists empty', () => {
  const empty = { tasks: [], events: [], remaining: 0 };
  assert.equal(readableDay(empty), true);
  assert.equal(readableDay({ ...empty, remaining: 1 }), false);
  assert.equal(readableDay({ ...empty, remaining: 2,
    events: Array(5).fill({ title: '日程', time: '10:00', ended: false }) }), true);
});
