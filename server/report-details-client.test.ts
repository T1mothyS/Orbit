import test from 'node:test';
import assert from 'node:assert/strict';
import { readReportDetail } from '../src/features/reports/report-data.js';

const date = '2026-11-09', edition = 'a'.repeat(64);
const item = { date, id: 'issue', contentHash: edition, deliveryStatus: 'RECEIVED', html: '<p>正文</p>' };
const story = { time: date + 'T08:00Z', publisher: '合成来源', title: '合成稿件', url: 'https://example.invalid' };

function read(body: unknown, status = 200) {
  return readReportDetail(async (url, init) => {
    assert.equal(url, '/api/daily-reports/' + date + '?view=received&edition=' + edition);
    assert.equal(init.method, 'GET');
    assert.equal(init.cache, 'no-store');
    assert.ok(init.signal);
    return Response.json(body, { status });
  }, date, undefined, edition);
}

test('report detail reads legacy HTML or a matching edition, without admitting unconfirmed issues', async () => {
  const local = await readReportDetail(async () => Response.json({ report: item }), date, 'local');
  assert.equal(local.report?.source, 'local');
  assert.equal(local.report.html, item.html);
  assert.deepEqual(local.reports, []);
  for (const hidden of [null, { ...item, shadow: true }, { ...item, deliveryStatus: undefined }, { ...item, deliveryStatus: 'CANDIDATE' }]) {
    assert.equal((await read({ report: hidden })).report, null);
  }
  const report = { ...item, source: 'cloud', dotUpdate: 0, html: '', stories: [story] };
  for (const config of [{ rich: true }, { hours: Array(24).fill(1) }]) {
    const result = await read({ report: { ...report, ...config }, reports: [report, { ...item, shadow: true }] });
    assert.deepEqual(result.report?.stories, [story]);
    assert.equal(result.reports.length, 1);
  }
});

test('selection, envelope, body and same-day menu are confirmed together', async () => {
  for (const status of [202, 206]) await assert.rejects(read({ report: item }, status), /正文或版次/);
  for (const body of [{}, { report: item, success: false }, { report: item, view: 'shadow' },
    { report: item, reports: {} }, { report: item, reports: [{ ...item, date: '2026-11-10' }] }]) {
    await assert.rejects(read(body), /日报/);
  }
  for (const change of [
    { contentHash: 'b'.repeat(64) }, { date: '2026-11-10' }, { source: 'other' }, { html: undefined }, { html: ' ' },
    { stories: {} }, { hours: [], stories: [] }, { stories: [null] }, { rich: true }, { stories: [{ ...story, title: {} }] },
    { stories: [{ ...story, sources: [{}] }] }, { stories: [{ ...story, section: 'unknown' }] },
    { day: { rows: true } }, { mediaReceipt: {} },
  ]) await assert.rejects(read({ report: { ...item, ...change } }), /日报/);
  await assert.rejects(readReportDetail(async () => Response.json({ report: item }), date, 'cloud'), /正文或版次/);
  await assert.rejects(readReportDetail(async () => assert.fail(), '2026-02-30'), /日期/);
});

test('an abandoned detail read cannot replace the active issue', async () => {
  const stop = new AbortController();
  await assert.rejects(readReportDetail(async () => {
    stop.abort();
    return Response.json({ report: item });
  }, date, undefined, null, stop.signal), { name: 'AbortError' });
});

test('the rich reader receives usable captions, points and source labels before recording a read', async () => {
  const image = { filename: '1'.repeat(64) + '.jpg', caption: '合成图', illustration: true };
  const quote = { symbol: 'HSI', name: '合成序列', provider: '合成来源', unit: '点',
    source: story.url, change: null, points: [{ date, value: 2 }] };
  const market = { quotes: [quote], missing: [] };
  const report = { ...item, rich: true, stories: [{ ...story, image }], market };
  assert.deepEqual((await read({ report })).report?.market, market);
  for (const change of [
    { market: {} }, { market: { quotes: [], missing: [null] } },
    { market: { ...market, quotes: [{ ...quote, points: [] }] } },
    { market: { ...market, quotes: [{ ...quote, points: [{ date, value: '2' }] }] } },
    { market: { ...market, quotes: [{ ...quote, change: [] }] } },
    { marketNote: { text: {} } }, { stories: [{ ...story, image: { ...image, caption: {} } }] },
  ]) await assert.rejects(read({ report: { ...report, ...change } }), /日报/);
});

test('a same-day edition picker needs distinct selectable editions including the visible one', async () => {
  const current = { ...item, dotUpdate: 0, rich: true, stories: [story] };
  const later = { ...item, dotUpdate: 1, id: 'later', contentHash: 'b'.repeat(64) };
  const newer = { ...item, dotUpdate: 2, id: 'newer', contentHash: 'c'.repeat(64) };
  assert.equal((await read({ report: current, reports: [current, later] })).reports.length, 2);
  for (const menu of [[later, newer], [current, { ...later, contentHash: edition }], [current, { ...later, id: current.id }],
    [{ ...current, source: 'cloud' }, later]]) {
    await assert.rejects(read({ report: current, reports: menu }), /版次/);
  }
});

test('hourly counts are optional but a supplied series must cover 24 non-negative whole counts', async () => {
  const complete = Array(24).fill(0);
  assert.deepEqual((await read({ report: { ...item, hours: complete } })).report?.hours, complete);
  for (const hours of [[], [1], [...complete, 1], [...complete.slice(1), -1], [...complete.slice(1), 0.5]]) {
    await assert.rejects(read({ report: { ...item, hours } }), /日报/);
  }
});
