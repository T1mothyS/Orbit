import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readProposalReview, readResearch, type ResearchRun, type ThesisProposal } from '../src/services/research.js';

const createdAt = '2032-02-03T05:06:00Z';
const run: ResearchRun = {
  id: 'run-a', subjectTitle: '地图', subjectKey: 'maps/2020', status: 'completed', question: '公开情况？',
  resultBody: '已整理', eventRevisionId: 'rev', createdAt,
};
const proposal: ThesisProposal = { id: 'a', runId: run.id, subjectKey: run.subjectKey, body: '补充示意',
  status: 'draft', baseVersionId: null, createdAt };
const version = { id: 'first', subjectKey: run.subjectKey, body: '已有观点', confirmedAt: createdAt, previousVersionId: null };
const entry = { id: 'item', url: null, sourceFact: '合成来源', publisherKey: '公开', reviewState: 'verified', publishedAt: null };
const context = { eventTitle: '图例', revisionNo: 2, evidence: [entry] };
const signal = new AbortController().signal;

test('research and proposal pages are independent but must not disagree on a shared run', async () => {
  const read = (runs: unknown, proposals: unknown, status = 200) => readResearch(async (path, init) => {
    assert.equal(init.method, 'GET');
    assert.equal(init.body, undefined);
    if (path === '/api/research/runs?limit=100') return Response.json({ runs });
    assert.equal(path, '/api/research/proposals?limit=100');
    return Response.json({ proposals }, { status });
  }, signal);
  assert.deepEqual(await read([], []), { runs: [], proposals: [] });
  assert.deepEqual((await read([], [proposal])).proposals, [proposal]);
  assert.deepEqual((await read([run], [proposal])).runs, [run]);
  for (const rows of [null, {}, [run, run], [{ ...run, status: 'done' }], [{ ...run, question: {} }]]) {
    await assert.rejects(read(rows, [proposal]), /研究记录/);
  }
  for (const rows of [null, [false], [proposal, proposal], [{ ...proposal, subjectKey: 'else' }], [{ ...proposal, body: [] }]]) {
    await assert.rejects(read([run], rows), /研究记录/);
  }
  for (const status of [202, 206]) await assert.rejects(read([run], [], status), /完整结果/);
});

const details = (listed: ResearchRun | undefined, result: unknown, history: unknown = { versions: [version] }, status = 200) =>
  readProposalReview(async (path, init) => {
    assert.equal(init.method, 'GET');
    assert.equal(init.body, undefined);
    if (path === '/api/research/runs/run-a') return Response.json(result, { status });
    assert.equal(path, '/api/research/theses/maps%2F2020');
    return Response.json(history);
  }, proposal, listed, signal);

test('a legacy subject that cannot be opened does not hide other research', async () => {
  for (const subjectKey of ['.', '..']) {
    const legacyRun = { ...run, id: 'old', subjectKey };
    const legacy = { ...proposal, id: 'old-proposal', subjectKey, runId: legacyRun.id };
    const { runs, proposals } = await readResearch(async path => Response.json(
      path.includes('proposals') ? { proposals: [legacy, proposal] } : { runs: [legacyRun, run] },
    ), signal);
    assert.deepEqual(runs, [legacyRun, run]);
    assert.deepEqual(proposals, [legacy, proposal]);
    let reads = 0;
    await assert.rejects(readProposalReview(async () => {
      reads++;
      throw new Error('unexpected read');
    }, legacy, legacyRun, signal), /无法读取/);
    assert.equal(reads, 0);
  }
});

test('research details support independent paging and the original context-only response', async () => {
  const expected = { source: run, context, versions: [version] };
  assert.deepEqual(await details(undefined, { run, context }), expected);
  assert.deepEqual(await details(run, { context }), expected);
  await assert.rejects(details(undefined, { context }), /研究记录/);
  const free = { ...run, eventRevisionId: null };
  assert.deepEqual(await details(free, { run: free, context: null }, { versions: [] }),
    { source: free, context: null, versions: [] });
});

test('mismatched research, version history and incomplete evidence must not be used for review', async () => {
  for (const change of [{ id: 'other' }, { subjectKey: 'other' }, { eventRevisionId: 'rev-b' },
    { resultBody: null }, { status: 'pending' }]) {
    await assert.rejects(details(run, { run: { ...run, ...change }, context }), /研究记录/);
  }
  for (const history of [{}, { versions: null }, { versions: [version, version] },
    { versions: [{ ...version, subjectKey: 'other' }] }, { versions: [], success: false }]) {
    await assert.rejects(details(run, { run, context }, history), /研究记录/);
  }
  for (const bad of [undefined, null, {}, { ...context, revisionNo: 0 }, { ...context, evidence: [entry, entry] },
    { ...context, evidence: [{}] }, { ...context, evidence: [{ ...entry, sourceFact: [] }] }]) {
    await assert.rejects(details(run, { run, context: bad }), /研究记录/);
  }
  await assert.rejects(details(run, { run, context }, { versions: [] }, 206), /研究记录/);
});
