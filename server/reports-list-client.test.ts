import test from 'node:test';
import assert from 'node:assert/strict';
import { readReportPage } from '../src/features/reports/report-data.js';

const regular = { id: 'daily', date: '2026-11-09', headline: '示例', source: 'cloud',
  deliveryStatus: 'RECEIVED', dotUpdate: 0, contentHash: 'a'.repeat(64) };

function read(body: unknown, status = 200) {
  return readReportPage(async (url, init) => {
    assert.equal(url, '/api/daily-reports?limit=7&offset=8&view=received');
    assert.equal(init.method, 'GET');
    assert.ok(init.signal);
    return Response.json(body, { status });
  }, 7, 8, new AbortController().signal);
}

test('archive paging counts filtered records without presenting a candidate as a received edition', async () => {
  const extra = { ...regular, id: 'extra', dotUpdate: 1, contentHash: 'b'.repeat(64) };
  const page = await read({
    dot: true, offset: 8, limit: 7, view: 'received', hasMore: true, reports: [regular, extra,
      { ...regular, deliveryStatus: 'CANDIDATE' }, { ...regular, shadow: true },
      { ...regular, deliveryStatus: undefined }, { ...regular, deliveryStatus: 'PUBLISHED' }],
  });
  assert.deepEqual(page.reports, [regular, extra]);
  assert.equal(page.offset, 14);
  assert.equal(page.hasMore, true);
  assert.equal(page.dot, true);
  const old = await read({ reports: [{ id: 'earlier', date: regular.date, deliveryStatus: 'RECEIVED' }] });
  assert.equal(old.reports[0].source, 'local');
  assert.equal(old.hasMore, false);
  assert.deepEqual((await read({ reports: [] })).reports, []);
});

test('archive refuses partial, wrongly positioned and malformed responses before updating the list', async () => {
  for (const status of [202, 206]) await assert.rejects(read({ reports: [regular] }, status), /日报/);
  for (const value of [null, 'ok', {}, { reports: null }, { reports: [null] }, { success: false, reports: [] },
    { error: '合成错误', reports: [regular] }, { reports: [], offset: 4 }, { reports: [], hasMore: true },
    { reports: [], limit: 1 }, { reports: [], view: 'shadow' }, { reports: [], view: 'candidates' },
    { reports: [regular], hasMore: 1 }, { reports: [], dot: 1 }]) await assert.rejects(read(value));
  for (const patch of [{ id: null }, { date: '2026-02-30' }, { headline: {} }, { source: 'unknown' },
    { dotUpdate: -1 }, { contentHash: '' }, { hours: ['a'] }, { excerpt: [] }]) {
    await assert.rejects(read({ reports: [regular, { ...regular, ...patch }] }), /日报/);
  }
});

test('archive does not mix a list and conflicting counts or display invalid status fields', async () => {
  for (const extra of [{ total: 8 }, { total: 12, hasMore: false }, { total: 9, hasMore: true }, { total: '9' }]) {
    await assert.rejects(read({ reports: [regular], ...extra }), /日报/);
  }
  await assert.rejects(read({ reports: Array(8).fill(regular) }), /日报/);
  for (const patch of [{ emailStatus: {} }, { emailStatus: 'UNKNOWN' }, { emailNotificationId: [] }, { heroImageUrl: {} }]) {
    await assert.rejects(read({ reports: [{ ...regular, ...patch }] }), /日报/);
  }
  assert.equal((await read({ reports: [regular], total: 10 })).hasMore, true);
  assert.equal((await read({ reports: [], total: 7, hasMore: false })).hasMore, false);
});
