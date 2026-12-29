import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  proofAmount, proofProblem, readProof, reconcileFiles, removeProof, saveProof, type ProofSource,
} from '../src/services/completion-proof.js';
import { uncertainWrite } from '../src/utils/writeRecovery.js';

const target = {
  owner: 'reader', sourceType: 'reminder', sourceId: 'book', instanceId: 'winter',
} satisfies ProofSource;
const fields = { note: '登记', completedDate: '2032-03-04', currency: 'CNY', billDate: null, amountCents: 20 };
const record = { id: 'winter-proof', ...fields, ...target, completedAt: '2032-03-04T04:00:00.000Z', userId: 'reader', reopenedAt: null };
const send = (data: unknown, status = 200) => async () => Response.json(data, { status });
const file = (body: string) => new File([body], body + '.pdf', { type: 'application/pdf' });
const attachment = { id: 'original', completionId: record.id, userId: 'reader', originalName: 'sample.pdf',
  mimeType: 'application/pdf', sizeBytes: 4, sha256: createHash('sha256').update('same').digest('hex') };

test('proof amounts compare cents while preserving zero, clear and invalid as distinct states', () => {
  assert.deepEqual(['', ' ', '0', '25', ' 25.00 ', '0.17', '1.345', '1e2', '-0', '100000000.01'].map(proofAmount),
    [null, null, 0, 2500, 2500, 17, undefined, undefined, undefined, undefined]);
});

test('proof writes require a matching completion receipt, preserve zero and classify an unconfirmed result', async () => {
  assert.equal(await saveProof(send({ completion: record }), target, fields), record.id);
  const change = { note: '', currency: 'EUR', billDate: '', amountCents: 0 };
  assert.equal(await saveProof(send({ completion: { ...record, ...change, note: null, billDate: null } }),
    { ...target, completionId: record.id }, change), record.id);
  for (const row of [
    { ...record, userId: 'another' }, { ...record, sourceType: 'schedule' }, { ...record, sourceId: 'different' },
    { ...record, instanceId: 'fall' }, { ...record, currency: 'EUR' }, { ...record, amountCents: null },
    { ...record, completedAt: '2032-02-04T04:00:00.000Z' }, { ...record, reopenedAt: '2032-04-30' }, { id: 'unknown' },
  ]) {
    await assert.rejects(saveProof(send({ completion: row }), target, fields), uncertainWrite);
  }
  await assert.rejects(saveProof(send({ error: '响应中断' }, 504), target, fields), uncertainWrite);
  await assert.rejects(saveProof(send({ error: '金额不正确' }, 400), target, fields), /金额不正确/);
  await assert.rejects(removeProof(send({ success: false }), attachment.id), uncertainWrite);
  assert.equal(await saveProof(send({ completion: { id: record.id } }), { ...target, legacy: true }, fields), record.id);
  await assert.rejects(saveProof(send({ completion: { id: record.id, currency: 'EUR' } }),
    { ...target, legacy: true }, fields), uncertainWrite);
  await assert.rejects(saveProof(send({ completion: { ...record, completedAt: '2032-03-04Tbad' } }), target, fields), uncertainWrite);
  await assert.rejects(saveProof(send({ completion: record, success: 0 }), target, fields), uncertainWrite);
});

test('proof verification cannot treat unrelated or malformed history as a confirmed save', async () => {
  const row = { ...record, attachments: [attachment] };
  const history = (completions: unknown[]) => readProof(send({ completions }), target);
  assert.equal((await history([row]))?.id, record.id);
  assert.equal(await history([]), null);
  assert.equal(await history([{ ...row, instanceId: 'other' }]), null);
  for (const rows of [
    [row, row], [null], [{ ...row, sourceId: 'unrelated' }], [{ ...row, attachments: null }],
    [{ ...row, attachments: [{ ...attachment, completionId: 'other' }] }],
    [{ ...row, attachments: [{ ...attachment, userId: 'other' }] }],
    [{ ...row, attachments: [attachment, attachment] }], [{ ...row, attachments: [{ ...attachment, sizeBytes: -1 }] }],
    [{ ...row, currency: 'usd' }], [{ ...row, billDate: '2032-02-30' }], [{ ...row, amountCents: 0.5 }],
  ]) await assert.rejects(history(rows));
  await assert.rejects(readProof(send({ completions: [] }), { ...target, completionId: record.id }));
});

test('proof selection keeps reselected content and does not guess from a filename or size', async () => {
  assert.equal(proofProblem([file('same')]), '');
  assert.match(proofProblem([file('same')], 5), /5 个/);
  assert.match(proofProblem([file('')]), /不能为空/);
  assert.match(proofProblem([new File(['text'], 'note.txt', { type: 'text/plain' })]), /PDF/);
  const files = [file('same'), file('diff')];
  const { remaining, removals } = await reconcileFiles(files, [attachment], [attachment.id]);
  assert.deepEqual(removals, []);
  assert.deepEqual(remaining.map(f => f.name), ['diff.pdf']);
  await assert.rejects(reconcileFiles(files, [{ sizeBytes: 4 }]), /核对/);
});

test('a pending or partial proof receipt cannot authorize another step or establish absence', async () => {
  for (const status of [202, 206]) {
    await assert.rejects(readProof(send({ completions: [] }, status), target), /重新读取/);
    await assert.rejects(saveProof(send({ completion: record }, status), target, fields), uncertainWrite);
    await assert.rejects(removeProof(send({ success: true }, status), attachment.id), uncertainWrite);
  }
});
