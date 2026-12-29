import assert from 'node:assert/strict';
import test from 'node:test';
import { readSavedReports, readStatisticsFilters, saveStatisticsFilters } from '../src/services/statistics-settings.js';

const filters = { taskType: 'todo', reportSource: 'local' } as const;
const signal = new AbortController().signal;
const fetchValue = (body: unknown, status = 200) => async () => Response.json(body, { status });

test('statistics settings read the declared filter only, including explicit defaults', async () => {
  const defaults = { taskType: 'all', reportSource: 'all' };
  for (const statisticsFilters of [filters, defaults]) {
    const actual = await readStatisticsFilters(async (url, init) => {
      assert.equal(url, '/api/orbit/preferences');
      assert.equal(init.method, 'GET');
      assert.equal(init.cache, 'no-store');
      return Response.json({ statisticsFilters, unrelated: true });
    }, signal);
    assert.deepEqual(actual, statisticsFilters);
  }
  for (const statisticsFilters of [null, undefined, {}, { ...filters, taskType: 'ALL' }, { ...filters, reportSource: 'other' }]) {
    await assert.rejects(readStatisticsFilters(fetchValue({ statisticsFilters }), signal), /统计/);
  }
  for (const status of [202, 206]) {
    await assert.rejects(readStatisticsFilters(fetchValue({ statisticsFilters: filters }, status), signal), /统计/);
  }
});

test('statistics settings send only the two filter values and require positive confirmation', async () => {
  const echo = { statisticsFilters: filters };
  for (const body of [{ success: true }, echo]) {
    const saved = await saveStatisticsFilters(async (url, init) => {
      assert.equal(url, '/api/orbit/preferences');
      assert.equal(init.method, 'PATCH');
      assert.deepEqual(JSON.parse(String(init.body)), echo);
      return Response.json(body);
    }, filters);
    assert.deepEqual(saved, filters);
  }
  for (const body of [{}, { success: false }, { ...echo, success: false }, { error: 'failed', success: true },
    { success: true, statisticsFilters: { ...filters, reportSource: 'all' } }]) {
    await assert.rejects(saveStatisticsFilters(fetchValue(body), filters), { name: 'UnknownWrite' });
  }
  for (const status of [202, 206, 503]) {
    await assert.rejects(saveStatisticsFilters(fetchValue({ success: true }, status), filters), { name: 'UnknownWrite' });
  }
  await assert.rejects(saveStatisticsFilters(fetchValue({ error: '合成格式拒绝' }, 400), filters), /合成格式拒绝/);
});

test('only an explicit array of distinct, positive report intervals can replace saved report links', async () => {
  const row = { id: 'a', rangeStart: '2028-02-29T01:00:00.000Z', rangeEnd: '2028-03-01T00:00:00.000Z' };
  for (const reports of [[], [row]]) {
    assert.deepEqual(await readSavedReports(fetchValue({ reports }), signal), reports);
  }
  for (const reports of [undefined, {}, [null], [row, row], [{ ...row, id: '' }],
    [{ ...row, rangeStart: '2027-02-29T00:00:00Z' }], [{ ...row, rangeStart: row.rangeEnd }],
    [{ ...row, rangeStart: '2028-02-29T00:00:00' }]]) {
    await assert.rejects(readSavedReports(fetchValue({ reports }), signal), /报告/);
  }
  await assert.rejects(readSavedReports(fetchValue({ reports: [row] }, 206), signal), /报告/);
});

test('interrupted statistics preference transactions retain a useful message and stop on tab exit', async () => {
  await assert.rejects(saveStatisticsFilters(fetchValue({ error: '服务暂不可用' }, 503), filters), {
    name: 'UnknownWrite', message: '服务暂不可用',
  });
  const stop = new AbortController();
  await assert.rejects(saveStatisticsFilters(async (_url, init) => {
    assert(!init.signal?.aborted);
    stop.abort();
    assert(init.signal?.aborted);
    return Response.json({ success: true });
  }, filters, stop.signal), { name: 'UnknownWrite' });
});
