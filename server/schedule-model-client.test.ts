import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readScheduleCatalog, readScheduleModel, saveScheduleModel } from '../src/services/schedule-model.js';
import { uncertainWrite } from '../src/utils/writeRecovery.js';

const signal = new AbortController().signal;
const selected = 'custom/v1';

test('schedule selection requires a complete echo and never fills in a missing preference', async () => {
  const read = (data: object, status = 200) => readScheduleModel(async (path, init) => {
    assert.equal(path, '/api/schedule-model');
    assert.equal(init.method, 'GET');
    return Response.json(data, { status });
  }, signal);
  assert.equal(await read({ model: selected }), selected);
  for (const model of [undefined, null, false, '', ' ', ['first'], {}]) await assert.rejects(read({ model }), /当前日程模型/);
  for (const status of [202, 206]) await assert.rejects(read({ model: selected }, status), /当前日程模型/);
  await assert.rejects(read({ model: selected, success: false }), /当前日程模型/);
});

test('normal and forced catalogue reads preserve legacy ids, order and errors', async () => {
  const read = (data: object, refresh = false, status = 200) => readScheduleCatalog(async (path, init) => {
    assert.equal(path, refresh ? '/api/models?refresh=1' : '/api/models');
    assert.equal(init.method, 'GET');
    return Response.json(data, { status });
  }, refresh, signal);
  const models = [{ id: 'first', modelId: 'alpha', name: '甲' }, { id: 'beta' }, { orbit: { id: 'third', name: '丙' } }];
  assert.deepEqual(await read({ models }), [
    { id: 'alpha', name: '甲' }, { id: 'beta', name: 'beta' }, { id: 'third', name: '丙' },
  ]);
  assert.deepEqual(await read({ models: [] }), []);
  assert.deepEqual(await read({ models: [models[0], models[0]] }, true), [{ id: 'alpha', name: '甲' }]);
  for (const rows of [undefined, {}, [models[0], null], [models[0], {}], [{ modelId: ' ' }]]) {
    await assert.rejects(read({ models: rows }), /未更新/);
  }
  for (const refresh of [false, true]) {
    await assert.rejects(read({ models: [], error: 'catalogue unavailable' }, refresh), /未更新/);
    await assert.rejects(read({ models }, refresh, 206), /未更新/);
  }
});

test('saving the schedule preference requires a matching confirmed receipt', async () => {
  const save = (data: object, status = 200) => saveScheduleModel(async (path, init) => {
    assert.equal(path, '/api/schedule-model');
    assert.equal(init.method, 'POST');
    assert.deepEqual(JSON.parse(String(init.body)), { model: selected });
    return Response.json(data, { status });
  }, selected);
  const ok = { success: true, model: selected };
  assert.equal(await save(ok), selected);
  for (const status of [201, 202, 206, 503]) await assert.rejects(save(ok, status), uncertainWrite);
  for (const data of [{}, { model: selected }, { ...ok, success: false }, { ...ok, model: 'other' }]) {
    await assert.rejects(save(data), uncertainWrite);
  }
  await assert.rejects(save({ error: '模型名称无效' }, 400), err =>
    err instanceof Error && err.message === '模型名称无效' && !uncertainWrite(err));
  await assert.rejects(saveScheduleModel(async () => { throw new TypeError('offline'); }, selected), uncertainWrite);
});
