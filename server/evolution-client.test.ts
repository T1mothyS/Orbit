import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { readEvolution } from '../src/services/project-evolution.js';
import type { EvolutionData } from '../src/types/project-evolution.js';
import { validateEvolution } from '../src/utils/evolution-contract.js';
import { validateEvolution as serverValidation } from './project-evolution.js';

const sample = JSON.parse(readFileSync('project-evolution/generated.json', 'utf8')) as EvolutionData;
const read = (data: unknown, status = 200) => readEvolution(async (url, init) => {
  assert.equal(url, '/api/project-evolution');
  assert.equal(init.method, 'GET');
  assert.equal(init.cache, 'no-store');
  assert.ok(init.signal);
  return Response.json(data, { status });
}, new AbortController().signal);

test('growth page and server read the same history and keep the supported empty response', async () => {
  assert.equal(validateEvolution, serverValidation);
  assert.deepEqual(await read(sample), sample);
  const reordered = { ...sample, facts: [...sample.facts].reverse() };
  serverValidation(reordered);
  const result = await read(reordered);
  assert.deepEqual(result.facts.map(f => f.id), sample.milestones.map(m => m.id));
  assert.deepEqual(reordered.facts, [...sample.facts].reverse());
  const empty = { ...sample, milestones: [], facts: [], snapshots: [] };
  assert.deepEqual(await read(empty), empty);
  for (const status of [202, 206]) await assert.rejects(read(sample, status), /成长记录不完整/);
});

test('growth history rejects missing references and fields which only look like strings after coercion', async () => {
  const cases: Array<(data: EvolutionData) => void> = [
    d => { d.facts.pop(); }, d => { d.snapshots.pop(); },
    d => { Object.assign(d, { baseline: [d.baseline] }); },
    d => { Object.assign(d.snapshots[0].nodes[0], { label: {} }); },
    d => { Object.assign(d.snapshots[0].nodes[0], { description: {} }); },
    d => { Object.assign(d.facts[0], { version: ['1.0.0'] }); },
    d => { Object.assign(d.facts[0], { date: [d.facts[0].date] }); },
    d => { d.facts[0].date = '2026-02-31T10:00:00+08:00'; },
    d => { d.facts[0].date = '2026-02-28T10:00:00'; },
    d => { Object.assign(d.milestones[0], { featureAreas: [['app']] }); },
    d => { Object.assign(d.milestones[0], { evidencePaths: [['docs/readme.md']] }); },
    d => { Object.assign(d.milestones[0], { tests: { count: 1, evidence: { title: 'missing' } } }); },
  ];
  for (const change of cases) {
    const copy = structuredClone(sample);
    change(copy);
    assert.throws(() => serverValidation(copy), /Evolution/);
    await assert.rejects(read(copy), /成长记录格式无效/);
  }
});
