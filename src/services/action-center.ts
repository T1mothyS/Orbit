import { isDisplayTimezone } from '../utils/display-timezone';
import { hasFinalJsonStatus, isRecord, JsonRequestError, requestJson, type JsonFetcher } from './json-client';
import { validProofFields, validProofFile } from './completion-proof';
import type { ActionCenterResult, ActionItem, ActionItemStatus } from '../types/action-center';
import { isValidDateKey } from '../utils/date-key';

// Older servers returned the same groups before they supplied an account date and zone.
export type ActionSnapshot = Omit<ActionCenterResult, 'next' | 'date' | 'timezone' | 'generatedAt'> &
  Partial<Pick<ActionCenterResult, 'date' | 'timezone' | 'generatedAt'>>;

const invalid = (status = 200) => new JsonRequestError('今日事项返回不完整，请重新读取。', status);
const text = (value: unknown) => typeof value === 'string';
const identifier = (value: unknown) => typeof value === 'string' && !!value.trim();
const optionalText = (value: unknown) => value == null || text(value);

function validAction(value: unknown, status: ActionItemStatus, suspended: boolean): value is ActionItem {
  if (!isRecord(value) || !identifier(value.id) || !identifier(value.sourceId) || value.status !== status ||
      !text(value.title) || !text(value.dueAt) || !optionalText(value.plannedAt) || !optionalText(value.endAt) ||
      typeof value.allDay !== 'boolean' || !text(value.nextAction) || typeof value.isUnscheduled !== 'boolean' ||
      (status !== 'completed' && value.isUnscheduled !== suspended) ||
      (value.priority !== 'high' && value.priority !== 'low' && value.priority !== 'medium') ||
      !(value.completedAt === null || text(value.completedAt)) ||
      !(value.completionId === null || identifier(value.completionId))) return false;
  if (value.sourceType === 'reminder') {
    // History may contain a completed record from before per-cycle IDs.
    const historical = status === 'completed' && value.instanceId === null;
    if (value.itemType !== 'recurring' || (!identifier(value.instanceId) && !historical) || value.isUnscheduled) return false;
  } else if (value.sourceType !== 'schedule' || value.instanceId !== null ||
      (value.itemType !== 'event' && value.itemType !== 'todo')) return false;
  const proof = value.proof;
  return proof === null || (isRecord(proof) && validProofFields(proof) &&
    Array.isArray(proof.attachments) && proof.attachments.every(validProofFile));
}

function group(value: unknown, status: ActionItemStatus, suspended = false): ActionItem[] {
  if (!Array.isArray(value) || !value.every(item => validAction(item, status, suspended)) ||
      new Set(value.map(item => item.id)).size !== value.length) throw invalid();
  return value;
}

export async function readActionCenter(fetcher: JsonFetcher, days: number, signal: AbortSignal): Promise<ActionSnapshot> {
  const { data, status } = await requestJson('/api/action-center?upcomingDays=' + days, {
    fetcher, signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]), fallback: '暂时无法读取今日事项。',
  });
  const { generatedAt, timezone, date } = data;
  if (!hasFinalJsonStatus(data, status) || data.upcomingDays !== days ||
      (generatedAt !== undefined && (typeof generatedAt !== 'string' || !Number.isFinite(Date.parse(generatedAt)))) ||
      (date !== undefined && (typeof date !== 'string' || !isValidDateKey(date))) ||
      (timezone !== undefined && !isDisplayTimezone(timezone))) throw invalid(status);
  return {
    generatedAt, timezone, date, upcomingDays: days,
    today: group(data.today, 'today'), tomorrow: group(data.tomorrow, 'upcoming'),
    upcoming: group(data.upcoming, 'upcoming'), overdue: group(data.overdue, 'overdue'),
    unscheduled: group(data.unscheduled, 'today', true), completedToday: group(data.completedToday, 'completed'),
  };
}
