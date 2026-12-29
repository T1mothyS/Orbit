import { CHECKIN_FIELDS, isOpenCheckinForHome, type CheckinEntry, type CheckinRecord, type CheckinValues } from '../utils/checkin';
import { isValidDateKey } from '../utils/date-key';
import { hasScheduleOffset, parseScheduleDate, parseScheduleStart } from '../utils/schedule-time';
import { definiteRejection } from '../utils/writeRecovery';
import { hasFinalJsonStatus, isRecord, requestJson, type JsonFetcher } from './json-client';

const text = (v: unknown): v is string => typeof v === 'string';
const id = (v: unknown): v is string => text(v) && !!v.trim();
export const validCheckinTimestamp = (v: unknown): v is string => text(v) && hasScheduleOffset(v)
  && Number.isFinite(parseScheduleDate(v).getTime()) && Number.isFinite(Date.parse(v));
const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every(text);

export function validCheckin(entry: unknown): entry is CheckinEntry {
  if (!isRecord(entry) || !id(entry.projectId) || !id(entry.instanceId)
      || !text(entry.day) || !isValidDateKey(entry.day) || !validCheckinTimestamp(entry.startsAt)
      || !validCheckinTimestamp(entry.opensAt) || !validCheckinTimestamp(entry.endsAt)
      || Date.parse(entry.opensAt) > Date.parse(entry.startsAt) || Date.parse(entry.endsAt) <= Date.parse(entry.startsAt)
      || !text(entry.state) || !['open', 'upcoming', 'missed', 'recorded'].includes(entry.state)) return false;
  return validCheckinFields(entry.config);
}

export function validCheckinFields(config: unknown) {
  return isRecord(config) && id(config.name) && text(config.category) && text(config.description)
    && text(config.unit) && typeof config.multi === 'boolean' && strings(config.options)
    && strings(config.fields) && config.fields.length > 0 && strings(config.required)
    && [...config.fields, ...config.required].every(field => CHECKIN_FIELDS.some(allowed => field === allowed));
}

// A planned slot is tied to a particular project revision and time, even if the
// card has moved out of the top three or the account has crossed midnight.
export function sameSlot(entry: CheckinEntry, original: CheckinEntry) {
  return entry.instanceId === original.instanceId && entry.projectId === original.projectId
    && entry.day === original.day && entry.startsAt === original.startsAt
    && entry.opensAt === original.opensAt && entry.endsAt === original.endsAt;
}

export function sameOpenSlot(entry: CheckinEntry, original: CheckinEntry) {
  return sameSlot(entry, original) && isOpenCheckinForHome(entry, Date.now());
}

export function validCheckinRecord(value: unknown): value is CheckinRecord {
  return isRecord(value) && id(value.id) && text(value.day) && isValidDateKey(value.day)
    && (value.projectId === null || id(value.projectId)) && (value.revisionId === null || id(value.revisionId))
    && (value.instanceId === null || id(value.instanceId)) && (value.plannedAt === null || validCheckinTimestamp(value.plannedAt))
    && Number.isSafeInteger(value.version) && Number(value.version) > 0
    && validCheckinTimestamp(value.submittedAt) && validCheckinTimestamp(value.updatedAt) && validCheckinTimestamp(value.actualAt)
    && (value.outcome === 'completed' || value.outcome === 'incomplete' || value.outcome === 'offTarget')
    && (value.numberValue === null || Number.isFinite(value.numberValue)) && text(value.note)
    && strings(value.choices) && strings(value.photoIds);
}

// Older plans allowed same-day entries outside the currently computed window.
// They can be displayed but cannot establish a receipt for a new submission.
export function matchesCheckinRecord(value: unknown, slot: CheckinEntry): value is CheckinRecord {
  return validCheckinRecord(value) && value.projectId === slot.projectId
    && value.instanceId === slot.instanceId && value.day === slot.day && value.plannedAt === slot.startsAt
    && id(value.revisionId) && value.revisionId === slot.instanceId.split('.', 1)[0];
}

export function recordFor(value: unknown, slot: CheckinEntry): value is CheckinRecord {
  return matchesCheckinRecord(value, slot)
    && Date.parse(value.actualAt) >= Date.parse(slot.opensAt) && Date.parse(value.actualAt) < Date.parse(slot.endsAt);
}

// The current day includes all open slots, even those planned for an adjacent date.
// A missing row cannot distinguish an uncommitted write from a changed plan.
export async function readCheckinSlot(fetcher: JsonFetcher, signal: AbortSignal | undefined, slot: CheckinEntry, timezone: string) {
  const deadline = AbortSignal.timeout(15_000);
  const { data, status } = await requestJson('/api/checkin/day', {
    fetcher, signal: signal ? AbortSignal.any([signal, deadline]) : deadline, fallback: '打卡暂时无法核对。',
  });
  if (!hasFinalJsonStatus(data, status) || data.timezone !== timezone || !Array.isArray(data.instances)
      || !text(data.day) || !isValidDateKey(data.day) || data.day !== data.today) return;
  const matches = data.instances.filter(entry => isRecord(entry) && entry.instanceId === slot.instanceId);
  const entry: unknown = matches[0];
  if (matches.length !== 1 || !validCheckin(entry) || !sameSlot(entry, slot)) return;
  if (entry.record == null && isOpenCheckinForHome(entry, Date.now())) return 'open' as const;
  if (entry.state === 'recorded' && recordFor(entry.record, slot)) return entry.record;
}

type Receipt = { state: 'created'; record: CheckinRecord } | { state: 'existing'; record: CheckinRecord } | { state: 'unknown' };

// Only a new, matching receipt grants the existing success and undo actions.
// An idempotent duplicate can carry another tab's values.
export async function savePlannedCheckin(fetcher: JsonFetcher, slot: CheckinEntry, timezone: string,
  values: CheckinValues, actualAt?: string, rememberChoices?: boolean): Promise<Receipt> {
  if (!isOpenCheckinForHome(slot, Date.now())) throw new Error('打卡时段已结束或已变更，请重新查看。');
  try {
    const { data, status } = await requestJson('/api/checkin/records', {
      method: 'POST', fetcher, signal: AbortSignal.timeout(20_000), fallback: '打卡暂未保存。',
      body: { ...values, projectId: slot.projectId, instanceId: slot.instanceId, actualAt, rememberChoices },
    });
    const record = data.record;
    if (!hasFinalJsonStatus(data, status) || !recordFor(record, slot)) return { state: 'unknown' };
    if (data.created === false) return { state: 'existing', record };
    if (data.created === true && record.version === 1 && record.outcome === values.outcome
        && record.numberValue === values.numberValue && record.note === values.note.trim()
        && JSON.stringify(record.choices) === JSON.stringify([...new Set(values.choices.map(value => value.trim()))])
        && JSON.stringify(record.photoIds) === JSON.stringify(values.photoIds)
        && record.updatedAt === record.submittedAt
        && Date.parse(record.actualAt) <= Date.parse(record.submittedAt)
        && Date.parse(record.submittedAt) < Date.parse(slot.endsAt)
        && (actualAt ? parseScheduleStart(actualAt, timezone)?.getTime() === Date.parse(record.actualAt)
          : record.actualAt === record.submittedAt)) {
      return { state: 'created', record };
    }
  } catch (error) {
    if (definiteRejection(error)) throw error;
  }
  return { state: 'unknown' };
}
