import { hasScheduleOffset, parseScheduleDate } from '../utils/schedule-time';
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
