import type { ProofFile, ProofSummary } from '../types/completion';
import { hasFinalJsonStatus, isRecord, JsonRequestError, requestJson, type JsonFetcher } from './json-client';
import { isValidDateKey } from '../utils/date-key';
import { definiteRejection, unknownWrite } from '../utils/writeRecovery';

export type { ProofFile, ProofSummary } from '../types/completion';
export type ProofSource = {
  owner: string; sourceType: 'schedule' | 'reminder'; sourceId: string; instanceId: string | null;
  completionId?: string; legacy?: boolean;
};
export type CompletionFields = {
  amountCents: number | null; currency: string; billDate: string | null; note: string; completedDate?: string;
};
type Attachment = Partial<ProofFile>;
const allowedTypes = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
export const proofAccept = allowedTypes.join(',');
const validId = (id: unknown): id is string => typeof id === 'string' && !!id.trim() && id !== '.' && id !== '..';
const invalid = () => new Error('无法核对完成记录，请重新读取。');
const failed = (data: Record<string, unknown>) => !!data.error || ('success' in data && data.success !== true);

/** null clears the amount. Invalid input must not be sent as a clear. */
export function proofAmount(value: string): number | null | undefined {
  const text = value.trim();
  if (!text) return null;
  if (!/^\d+(?:\.\d{1,2})?$/.test(text) || Number(text) > 100_000_000) return undefined;
  return Math.round(Number(text) * 100);
}

export function validProofFields(value: Record<string, unknown>): value is Record<string, unknown> & Omit<ProofSummary, 'attachments'> {
  return (value.note === null || typeof value.note === 'string')
    && (value.amountCents === null || (typeof value.amountCents === 'number' && Number.isSafeInteger(value.amountCents) && value.amountCents >= 0))
    && typeof value.currency === 'string' && /^[A-Z]{3}$/.test(value.currency)
    && (value.billDate === null || value.billDate === '' || (typeof value.billDate === 'string' && isValidDateKey(value.billDate)));
}

export function validProofFile(value: unknown): value is ProofFile {
  return isRecord(value) && validId(value.id) && typeof value.originalName === 'string' && !!value.originalName.trim()
    && typeof value.mimeType === 'string' && !!value.mimeType && typeof value.sizeBytes === 'number'
    && Number.isSafeInteger(value.sizeBytes) && value.sizeBytes > 0;
}

export function proofProblem(files: File[], retained = 0) {
  if (files.length + retained > 5) return '完成证明最多保留 5 个附件，请重新选择。';
  if (files.some(file => file.size > 10 * 1024 * 1024 || file.size === 0)) return '附件不能为空，每个附件不能超过 10MB。';
  if (files.some(file => !allowedTypes.includes(file.type))) return '请选择 JPEG、PNG、WebP 图片或 PDF。';
  return '';
}

function belongs(record: Record<string, unknown>, target: ProofSource) {
  return matchesProofSource(record, target) && record.reopenedAt == null;
}

export function matchesProofSource(record: Record<string, unknown>, target: ProofSource) {
  return validId(record.id) && (!target.completionId || record.id === target.completionId)
    && (!('userId' in record) || record.userId === target.owner)
    && (['sourceType', 'sourceId', 'instanceId'] as const).every(key =>
      (target.legacy && !(key in record)) || target[key] === record[key]);
}

export function fieldsMatch(record: Record<string, unknown>, fields: CompletionFields, legacy = false) {
  // An older registration can return just an id. If a field is present its
  // value still needs to agree with the draft.
  const omitted = (key: string) => legacy && !(key in record);
  return (omitted('note') || ((record.note === null || typeof record.note === 'string') && (record.note ?? '').trim() === fields.note.trim()))
    && (omitted('amountCents') || record.amountCents === fields.amountCents)
    && (omitted('currency') || record.currency === fields.currency)
    && (omitted('billDate') || ('billDate' in record && (record.billDate ?? '') === (fields.billDate ?? '')))
    && (!fields.completedDate || omitted('completedAt') || (typeof record.completedAt === 'string'
      && Number.isFinite(Date.parse(record.completedAt)) && record.completedAt.slice(0, 10) === fields.completedDate));
}

export async function saveProof(request: JsonFetcher, target: ProofSource, fields: CompletionFields) {
  const edit = target.completionId;
  const path = edit ? '/api/completions/' + encodeURIComponent(edit)
    : '/api/cycle-reminders/' + encodeURIComponent(target.sourceId) + '/complete';
  try {
    const { data, status } = await requestJson(path, {
      method: edit ? 'PUT' : 'POST', fetcher: request, signal: AbortSignal.timeout(30_000),
      body: edit ? fields : { cycleId: target.instanceId, ...fields }, fallback: '保存完成记录失败',
    });
    const saved = data.completion;
    if (!hasFinalJsonStatus(data, status) || !isRecord(saved) || !belongs(saved, target)
      || !validId(saved.id) || !fieldsMatch(saved, fields, target.legacy)) throw unknownWrite();
    return saved.id;
  } catch (error) {
    if (definiteRejection(error)) throw error;
    throw unknownWrite();
  }
}

function attachment(value: unknown, target: ProofSource, id: string): Attachment {
  if (!isRecord(value) || ('completionId' in value && value.completionId !== id)
      || ('userId' in value && value.userId !== target.owner)
      || ('sha256' in value && (typeof value.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(value.sha256)))) throw invalid();
  if (!target.legacy && (value.completionId !== id || !validProofFile(value) || !value.sha256)) throw invalid();
  return value;
}

export async function readProof(request: JsonFetcher, target: ProofSource) {
  const { data, status } = await requestJson('/api/history?sourceId=' + encodeURIComponent(target.sourceId), {
    fetcher: request, signal: AbortSignal.timeout(15_000), fallback: '无法核对完成记录',
  });
  if (!hasFinalJsonStatus(data, status) || !Array.isArray(data.completions)) throw invalid();
  const matches = data.completions.filter(row => {
    if (!isRecord(row) || !validId(row.id) || row.sourceId !== target.sourceId ||
        (row.instanceId !== null && !validId(row.instanceId)) || ('userId' in row && row.userId !== target.owner)) throw invalid();
    if (target.completionId ? row.id !== target.completionId : row.instanceId !== target.instanceId) return false;
    if (row.reopenedAt != null) {
      if (typeof row.reopenedAt !== 'string' || !Number.isFinite(Date.parse(row.reopenedAt))) throw invalid();
      return false;
    }
    if (!belongs(row, target)) throw invalid();
    return true;
  });
  const row: unknown = matches[0];
  if (row === undefined && !target.completionId) return null;
  if (matches.length !== 1 || !isRecord(row) || !validId(row.id) || !Array.isArray(row.attachments)) throw invalid();
  const id = row.id;
  const attachments = row.attachments.map(value => attachment(value, target, id));
  if (!target.legacy && (!validProofFields(row) || new Set(attachments.map(file => file.id)).size !== attachments.length)) throw invalid();
  return { id, record: row, attachments };
}

export function fileDetails(files: Attachment[]): ProofFile[] {
  return files.map(file => {
    if (!validProofFile(file)) throw invalid();
    const { id, originalName, sizeBytes, mimeType, sha256 } = file;
    return { id, originalName, sizeBytes, mimeType, sha256 };
  });
}

async function fingerprint(file: File) {
  const bytes = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return Array.from(new Uint8Array(bytes), value => value.toString(16).padStart(2, '0')).join('');
}

// The service stores one attachment per content hash on a completion, even
// when the same content is selected under a second name.
export async function reconcileFiles(files: File[], attachments: Attachment[], removedIds: string[] = []) {
  const remaining: File[] = [];
  const remove = new Set(removedIds.filter(id => attachments.some(file => file.id === id)));
  if (!attachments.length) return { remaining: files, removals: [] };
  for (const file of files) {
    const hash = await fingerprint(file);
    const present = attachments.find(item => item.sha256 === hash);
    if (present) {
      if (present.id) remove.delete(present.id);
    } else {
      if (attachments.some(item => !item.sha256 && (item.sizeBytes == null || item.sizeBytes === file.size))) throw invalid();
      remaining.push(file);
    }
  }
  return { remaining, removals: [...remove] };
}

function readFile(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    const fail = () => reject(new Error('无法读取附件，请重新选择。'));
    reader.onload = () => typeof reader.result === 'string' && reader.result ? resolve(reader.result) : fail();
    reader.onerror = reader.onabort = fail;
    reader.readAsDataURL(file);
  });
}

// File uploads retain their separate size and timeout policy. A successful
// status or an array alone cannot confirm that all selected files arrived.
export async function uploadProof(request: JsonFetcher, target: ProofSource, selected: File[]) {
  const id = target.completionId;
  if (!validId(id)) throw invalid();
  const files = await Promise.all(selected.map(async file => ({
    name: file.name, mimeType: file.type, base64: await readFile(file),
  })));
  request.assertCurrent?.();
  try {
    const response = await request('/api/completions/' + encodeURIComponent(id) + '/attachments', {
      method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(60_000), body: JSON.stringify({ files }),
    });
    const data: unknown = await response.json();
    request.assertCurrent?.();
    if (!isRecord(data)) throw unknownWrite();
    if (!response.ok) {
      const message = typeof data.error === 'string' ? data.error.trim() : '';
      const code = typeof data.code === 'string' ? data.code : undefined;
      throw new JsonRequestError(message || '上传附件失败', response.status, code, !!(message || code));
    }
    if (failed(data) || !Array.isArray(data.attachments) || data.attachments.length !== selected.length) throw unknownWrite();
    const returned = data.attachments.map(row => attachment(row, target, id));
    const received = new Map<string, File>();
    for (const [index, proof] of returned.entries()) {
      const file = selected[index];
      if (!validId(proof.id) || (proof.sizeBytes != null && proof.sizeBytes !== file.size)
        || (proof.mimeType != null && proof.mimeType !== file.type)
        || (proof.sha256 && globalThis.crypto?.subtle && proof.sha256 !== await fingerprint(file))) throw invalid();
      // A reduced legacy receipt has no hash. Reusing an id is valid only
      // when the actual selected files have identical content.
      const prior = received.get(proof.id);
      if (prior && await fingerprint(prior) !== await fingerprint(file)) throw invalid();
      received.set(proof.id, file);
    }
    request.assertCurrent?.();
    return returned;
  } catch (reason) {
    if (definiteRejection(reason)) throw reason;
    throw unknownWrite();
  }
}

export async function downloadProof(request: JsonFetcher, file: Pick<ProofFile, 'id' | 'originalName'>) {
  if (!validId(file.id)) throw invalid();
  const response = await request('/api/attachments/' + encodeURIComponent(file.id), {
    redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) throw new Error('附件读取失败，请重试。');
  const contents = await response.blob();
  request.assertCurrent?.();
  const url = URL.createObjectURL(contents);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = file.originalName;
  try { anchor.click(); } finally { window.setTimeout(() => URL.revokeObjectURL(url), 1000); }
}

export async function removeProof(request: JsonFetcher, id: string) {
  if (!validId(id)) throw invalid();
  try {
    const { data, status } = await requestJson('/api/attachments/' + encodeURIComponent(id), {
      method: 'DELETE', fetcher: request, signal: AbortSignal.timeout(30_000), fallback: '删除旧附件失败',
    });
    if (!hasFinalJsonStatus(data, status) || data.success !== true) throw unknownWrite();
  } catch (reason) {
    if (definiteRejection(reason)) throw reason;
    throw unknownWrite();
  }
}
