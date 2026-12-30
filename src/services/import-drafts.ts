import { hasScheduleOffset, parseScheduleDate } from '../utils/schedule-time';
import { definiteRejection } from '../utils/writeRecovery';
import { hasFinalJsonStatus, isRecord, JsonRequestError, requestJson, type JsonFetcher } from './json-client';

export interface Draft {
  kind: 'schedule' | 'recurring';
  title: string;
  dueDate: string;
  dueTime?: string | null;
  templateKey?: string;
  recurrence?: { frequency: string; interval?: number | null; unit?: string; advancePolicy?: string };
  reminderOffsets: number[];
  actionGuide?: string;
  notes?: string;
  confidence?: Record<string, number>;
  warnings: string[];
}

export interface ImportRecord { id: string; status?: 'draft'; draft: Draft; expiresAt: string }

// An unconfirmed date is editable. Keep the original date text for the picker to validate at confirmation.
function validDraft(value: unknown): value is Draft {
  if (!isRecord(value) || (value.kind !== 'schedule' && value.kind !== 'recurring')
    || typeof value.title !== 'string' || typeof value.dueDate !== 'string'
    || (value.dueTime != null && typeof value.dueTime !== 'string')
    || ![value.templateKey, value.actionGuide, value.notes].every(field => field === undefined || typeof field === 'string')
    || !Array.isArray(value.warnings) || !value.warnings.every(warning => typeof warning === 'string')
    || !Array.isArray(value.reminderOffsets) || !value.reminderOffsets.every(day => Number.isInteger(day) && day >= 0 && day <= 365)
    || (value.confidence !== undefined && (!isRecord(value.confidence)
      || !Object.values(value.confidence).every(x => typeof x === 'number' && Number.isFinite(x))))) return false;
  const rule = value.recurrence;
  return rule === undefined || (isRecord(rule) && typeof rule.frequency === 'string'
    // Stored drafts can contain null when a nonnumeric interval was serialized.
    && (rule.interval == null || (typeof rule.interval === 'number' && Number.isFinite(rule.interval)))
    && (rule.unit === undefined || typeof rule.unit === 'string')
    && (rule.advancePolicy === undefined || typeof rule.advancePolicy === 'string'));
}

function pending(value: unknown): value is ImportRecord {
  return isRecord(value) && typeof value.id === 'string' && !!value.id.trim()
    && (value.status === undefined || value.status === 'draft') && validDraft(value.draft)
    && typeof value.expiresAt === 'string' && hasScheduleOffset(value.expiresAt)
    && Number.isFinite(parseScheduleDate(value.expiresAt).getTime());
}

export async function readImportDrafts(fetcher: JsonFetcher, signal: AbortSignal) {
  const { data, status } = await requestJson('/api/ai/imports?status=draft', {
    fetcher, signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]), fallback: '导入草稿读取失败',
  });
  if (!hasFinalJsonStatus(data, status) || !Array.isArray(data.imports) || !data.imports.every(pending)
    || new Set(data.imports.map(item => item.id)).size !== data.imports.length) {
    throw new JsonRequestError('导入草稿列表不完整。', status);
  }
  return data.imports;
}

function sameDraft(a: Draft, b: Draft) {
  return a.kind === b.kind && a.title === b.title && a.dueDate === b.dueDate && a.dueTime === b.dueTime
    && a.actionGuide === b.actionGuide && a.notes === b.notes && a.templateKey === b.templateKey
    && a.recurrence?.frequency === b.recurrence?.frequency && a.recurrence?.interval === b.recurrence?.interval
    && a.recurrence?.unit === b.recurrence?.unit && a.recurrence?.advancePolicy === b.recurrence?.advancePolicy
    && a.reminderOffsets.length === b.reminderOffsets.length
    && a.reminderOffsets.every((day, index) => day === b.reminderOffsets[index]);
}

function confirmedImport(data: unknown, status: number, id: string, sent: Draft) {
  if (!isRecord(data) || !hasFinalJsonStatus(data, status)) return false;
  const { import: record, created } = data;
  if (!isRecord(record) || record.id !== id || record.status !== 'confirmed'
    || !validDraft(record.draft) || !sameDraft(record.draft, sent)
    || !isRecord(created) || typeof created.id !== 'string' || !created.id.trim()) return false;
  return sent.kind === 'schedule'
    ? created.type === 'todo' && created.title === sent.title
      && created.start_time === sent.dueDate + 'T' + (sent.dueTime || '00:00') + ':00'
    : created.type === 'generic' && created.name === sent.title.trim()
      && isRecord(created.config) && isRecord(created.config.rule) && created.config.rule.anchorDate === sent.dueDate;
}

// A lost response may follow a completed write. Check the original operation once, never repeat the POST.
export async function confirmImportDraft(fetcher: JsonFetcher, id: string, draft: Draft) {
  const key = encodeURIComponent(id);
  let detail = '';
  try {
    const { data, status, headers } = await requestJson('/api/ai/imports/' + key + '/confirm', {
      method: 'POST', fetcher, body: { draft }, signal: AbortSignal.timeout(60_000), fallback: '确认导入失败',
    });
    // Older direct responses can contain just the success flag. Never let it mask a conflicting receipt.
    const legacy = status === 200 && data.success === true && Object.keys(data).length === 1;
    if (!headers.has('content-range') && (legacy || confirmedImport(data, status, id, draft))) return;
  } catch (error) {
    if (definiteRejection(error) || (error instanceof Error && error.name === 'AbortError')) throw error;
    if (error instanceof JsonRequestError && error.reported) detail = error.message;
  }

  let uncommitted = false;
  try {
    const { data, status, headers } = await requestJson('/api/operations/ai-import/' + key, {
      fetcher, signal: AbortSignal.timeout(15_000), fallback: '暂时无法核对导入结果',
    });
    if (hasFinalJsonStatus(data, status) && !headers.has('content-range') && data.operationId === id) {
      if (data.state === 'committed' && confirmedImport(data.result, status, id, draft)) return;
      uncommitted = data.state === 'uncommitted' && data.result == null;
    }
  } catch { /* An unavailable status does not prove that the write failed. */ }
  const message = uncommitted ? '尚未创建。请核对草稿后再确认。'
    : '创建结果待核对。请先查看' + (draft.kind === 'schedule' ? '日程' : '周期事务') + '，避免重复创建。';
  throw new Error(detail ? message + ' ' + detail : message);
}
