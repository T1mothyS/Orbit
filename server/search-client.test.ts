import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_SEARCH_RESULTS, normalizeSearchQuery, SEARCH_SCOPES } from '../src/types/search.js';
import { readSearch } from '../src/services/search.js';
import { JsonRequestError } from '../src/services/json-client.js';

const query = '夏日  清单';
const counts = { schedule: 0, note: 1, report: 0, library: 0, setting: 0, reminder: 0, tool: 0, 'activity-report': 0, conversation: 0 };
const note = { id: 'entry', type: 'note', title: '清单', snippet: '夏日', target: { path: '/assistant?note=entry' } };
const reply = { query: '夏日 清单', results: [note], counts };

test('the two searches use the same query normalization and respect the list size after grouping', async () => {
  assert.equal(MAX_SEARCH_RESULTS, 40);
  assert.equal(normalizeSearchQuery('  夏  日\n  清单  '), '夏 日 清单');
  assert.equal(normalizeSearchQuery('文'.repeat(121)), '文'.repeat(120));
  assert.deepEqual(Object.keys(counts).sort(), SEARCH_SCOPES.filter(scope => scope !== 'all').sort());
  for (const limit of [8, MAX_SEARCH_RESULTS] as const) {
    const results = Array.from({ length: limit }, (_, i) => ({ ...note, id: String(i), type: SEARCH_SCOPES[1 + Math.floor(i / 10)] }));
    const body = { ...reply, results, counts: { ...counts, schedule: 10, note: 10, report: 10, library: 10, conversation: 1 } };
    const value = await readSearch(async (url, init) => {
      assert.equal(init.method, 'GET');
      assert.equal(url, '/api/search?q=' + encodeURIComponent('夏日') + '++' + encodeURIComponent('清单') + '&scope=all&limit=' + limit);
      return Response.json(body);
    }, query, limit, new AbortController().signal);
    assert.deepEqual(value, body);
  }
});

test('a partial search never reads as an empty or complete list', async () => {
  const signal = new AbortController().signal;
  const empty = { ...reply, results: [], counts: { ...counts, note: 0 } };
  assert.deepEqual(await readSearch(async () => Response.json(empty), query, 8, signal), empty);
  await assert.rejects(readSearch(async () => Response.json(empty, { status: 206 }), query, 8, signal), JsonRequestError);
  for (const value of [{}, { ...reply, query: '旧查询' }, { ...reply, success: false }, { ...reply, error: '未完成' },
    { ...reply, counts: {} }, { ...reply, counts: { ...counts, report: -1 } }, { ...reply, counts: { ...counts, note: 0, report: 1 } },
    { ...reply, results: [] }, { ...reply, counts: { ...counts, note: 2 }, results: [note, note] },
    { ...reply, counts: { ...counts, note: 9 }, results: Array.from({ length: 9 }, (_, i) => ({ ...note, id: String(i) })) },
    ...[null, {}, ...[{ snippet: {} }, { title: null }, { date: 3 }, { target: {} }, { type: 'all' }, { id: '' }]
      .map(fields => ({ ...note, ...fields }))].map(item => ({ ...reply, results: [item] })),
  ]) {
    await assert.rejects(readSearch(async () => Response.json(value), query, 8, signal), JsonRequestError);
  }
});

test('a cancelled search does not issue a request or return the old page', async () => {
  const pending = new AbortController();
  let calls = 0;
  const read = () => readSearch(async () => {
    calls++;
    pending.abort();
    return Response.json(reply);
  }, query, 8, pending.signal);
  await assert.rejects(read(), { name: 'AbortError' });
  await assert.rejects(read(), { name: 'AbortError' });
  assert.equal(calls, 1);
});
