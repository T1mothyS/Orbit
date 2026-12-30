import { hasFinalJsonStatus, isRecord, JsonRequestError, requestJson, type JsonFetcher } from './json-client';

export interface ResearchRun {
  id: string; subjectKey: string; subjectTitle: string; question: string;
  status: 'pending' | 'claimed' | 'completed' | 'failed';
  resultBody: string | null; eventRevisionId: string | null; createdAt: string;
}
export interface ThesisProposal {
  id: string; runId: string; subjectKey: string; body: string;
  baseVersionId: string | null; status: 'draft' | 'confirmed' | 'rejected';
  createdAt: string;
}
interface ThesisVersion {
  id: string; subjectKey: string; body: string; confirmedAt: string; previousVersionId: string | null;
}
interface ResearchContext {
  eventTitle: string; revisionNo: number;
  evidence: Array<{ id: string; url: string | null; sourceFact: string; publisherKey: string; reviewState: string; publishedAt: string | null }>;
}

const text = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
const key = (value: unknown) => text(value) && value !== '.' && value !== '..';
const time = (value: unknown) => text(value) && Number.isFinite(Date.parse(value));
const invalid = () => new JsonRequestError('研究记录不完整或与所选提案不符，请重新读取。', 200);

function run(row: unknown): row is ResearchRun {
  return isRecord(row) && key(row.id) && text(row.subjectKey) && text(row.subjectTitle)
    && text(row.question) && time(row.createdAt) && (row.eventRevisionId === null || key(row.eventRevisionId))
    && (row.status === 'pending' || row.status === 'claimed' || row.status === 'completed' || row.status === 'failed')
    && (row.resultBody === null || typeof row.resultBody === 'string');
}

function proposal(row: unknown): row is ThesisProposal {
  return isRecord(row) && key(row.id) && text(row.subjectKey) && key(row.runId)
    && text(row.body) && time(row.createdAt) && (row.baseVersionId === null || key(row.baseVersionId))
    && (row.status === 'draft' || row.status === 'confirmed' || row.status === 'rejected');
}

function version(row: unknown): row is ThesisVersion {
  return isRecord(row) && key(row.id) && key(row.subjectKey) && time(row.confirmedAt)
    && text(row.body) && (row.previousVersionId === null || key(row.previousVersionId));
}

function evidence(row: unknown): row is ResearchContext['evidence'][number] {
  return isRecord(row) && key(row.id) && (row.url === null || typeof row.url === 'string')
    && text(row.sourceFact) && text(row.publisherKey) && text(row.reviewState)
    && (row.publishedAt === null || typeof row.publishedAt === 'string');
}

function items<T extends { id: string }>(rows: unknown, valid: (v: unknown) => v is T): rows is T[] {
  return Array.isArray(rows) && rows.every(valid) && new Set(rows.map(row => row.id)).size === rows.length;
}

function context(value: unknown): value is ResearchContext {
  return isRecord(value) && text(value.eventTitle) && typeof value.revisionNo === 'number'
    && Number.isSafeInteger(value.revisionNo) && value.revisionNo > 0 && items(value.evidence, evidence);
}

async function read(path: string, fetcher: JsonFetcher, signal: AbortSignal) {
  const { status, data } = await requestJson('/api/research/' + path, {
    fetcher, signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]), fallback: '研究记录读取失败',
  });
  if (!hasFinalJsonStatus(data, status)) throw new JsonRequestError('研究记录未返回完整结果。', status);
  return data;
}

export async function readResearch(fetcher: JsonFetcher, signal: AbortSignal) {
  const [{ runs }, { proposals }] = await Promise.all([
    read('runs?limit=100', fetcher, signal), read('proposals?limit=100', fetcher, signal),
  ]);
  if (!items(runs, run) || !items(proposals, proposal)) throw invalid();
  const subjects = new Map(runs.map(item => [item.id, item.subjectKey]));
  if (proposals.some(p => subjects.has(p.runId) && subjects.get(p.runId) !== p.subjectKey)) throw invalid();
  return { runs, proposals };
}

export async function readProposalReview(
  fetcher: JsonFetcher, selected: ThesisProposal, listed: ResearchRun | undefined, signal: AbortSignal,
) {
  // The catalogue accepts older subject names that the detail API cannot address.
  if (!key(selected.subjectKey)) throw new Error('无法读取这个研究对象的历史，请选择其他提案。');
  const [{ versions }, detail] = await Promise.all([
    read('theses/' + encodeURIComponent(selected.subjectKey), fetcher, signal),
    read('runs/' + encodeURIComponent(selected.runId), fetcher, signal),
  ]);
  if (!items(versions, version) || versions.some(v => v.subjectKey !== selected.subjectKey)) throw invalid();
  // Lists are independently paged. Older detail responses contain only
  // context, so only use those when the exact run is already in the list.
  const source = 'run' in detail ? detail.run : listed;
  if (!run(source) || source.id !== selected.runId || source.subjectKey !== selected.subjectKey
    || source.status !== 'completed' || !text(source.resultBody)
    || (listed && (listed.id !== source.id || listed.eventRevisionId !== source.eventRevisionId))) throw invalid();
  const bound = detail.context;
  if (bound !== null && !context(bound)) throw invalid();
  if (!!source.eventRevisionId !== !!bound) throw invalid();
  return { source, context: bound, versions };
}
