import { matchesProofSource } from './completion-proof';
import { hasFinalJsonStatus, isRecord, JsonRequestError, requestJson, type JsonFetcher } from './json-client';
import { scheduleRow } from './schedules';
import { scheduleFields } from '../utils/schedule-time';

function timeout(signal: AbortSignal) {
  return AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
}
const invalid = (status = 200) => new JsonRequestError('待办内容不完整或与所选事项不符，请重新读取。', status);

export async function readSuspended(fetcher: JsonFetcher, signal: AbortSignal) {
  const { data, status } = await requestJson('/api/schedules/unscheduled', {
    fetcher, signal: timeout(signal), fallback: '加载待办失败',
  });
  if (!hasFinalJsonStatus(data, status) || !Array.isArray(data.schedules)) throw invalid(status);
  const ids = new Set<string>();
  return data.schedules.map(value => {
    const row = scheduleRow(value);
    if (row.type !== 'todo' || !row.is_unscheduled || ids.has(row.id)) throw invalid();
    ids.add(row.id);
    return row;
  }).sort((a, b) => b.updated_at.localeCompare(a.updated_at) || a.id.localeCompare(b.id));
}

const timestamp = (value: unknown): value is string =>
  typeof value === 'string' && !!scheduleFields(value);

export async function readTaskHistory(fetcher: JsonFetcher, owner: string, id: string, signal: AbortSignal) {
  const { data, status } = await requestJson('/api/history?sourceType=schedule&sourceId=' + encodeURIComponent(id), {
    fetcher, signal: timeout(signal), fallback: '完成记录读取失败',
  });
  if (!hasFinalJsonStatus(data, status) || !Array.isArray(data.completions)) throw invalid(status);
  const ids = new Set<string>();
  return data.completions.map(item => {
    if (!isRecord(item) || typeof item.id !== 'string' || ids.has(item.id)
      || !matchesProofSource(item, { owner, sourceType: 'schedule', sourceId: id, instanceId: null, legacy: true })
      || !timestamp(item.completedAt) || (item.reopenedAt != null && !timestamp(item.reopenedAt))
      || (item.note != null && typeof item.note !== 'string')) throw invalid();
    ids.add(item.id);
    return { id: item.id, completedAt: item.completedAt, reopenedAt: item.reopenedAt, note: item.note };
  });
}
