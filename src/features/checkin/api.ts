import type { CheckinEntry, CheckinConfig, CheckinRecord, CheckinValues } from '../../utils/checkin';

export type HeadersFactory = () => Record<string, string>;
export interface RecordTarget {
  projectId: string;
  config: CheckinConfig;
  day: string;
  today: string;
  timezone: string;
  instance?: CheckinEntry;
  record?: CheckinRecord;
  readOnly?: boolean;
}
export async function checkinRequest<T>(authHeaders: HeadersFactory, path: string, init?: RequestInit): Promise<T> {
  const response = await fetch('/api/checkin' + path, {
    ...init, headers: { ...authHeaders(), ...(init?.body ? { 'Content-Type': 'application/json' } : {}) },
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '打卡暂不可用，请重试');
  return data as T;
}
export function localCheckinTime(date: string | Date, timezone: string) {
  const values = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(date));
  const parts = Object.fromEntries(values.map(value => [value.type, value.value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}
export function updateCheckinRecord(authHeaders: HeadersFactory, target: RecordTarget, value: CheckinValues, actualAt?: string, rememberChoices?: boolean) {
  return checkinRequest<{ record: CheckinRecord; created: boolean }>(authHeaders, '/records' + (target.record ? '/' + target.record.id : ''), {
    method: target.record ? 'PATCH' : 'POST',
    body: JSON.stringify({ ...value, projectId: target.projectId, instanceId: target.instance?.instanceId, version: target.record?.version, actualAt, rememberChoices }),
  });
}
export function checkinChanged(mode: 'write' | 'read' = 'write') {
  window.dispatchEvent(mode === 'read'
    ? new CustomEvent('orbit:data-change', { detail: { readOnly: true } })
    : new Event('orbit:data-change'));
}
export function undoCheckin(authHeaders: HeadersFactory, id: string, version?: number) {
  const query = version === undefined ? '' : '?version=' + version;
  return checkinRequest(authHeaders, '/records/' + id + query, { method: 'DELETE' });
}

export function checkinTimeLabel(instant: string, anchor: string, timezone: string) {
  const [day, clock] = localCheckinTime(instant, timezone).split('T');
  return (day < anchor ? '昨日 ' : day > anchor ? '次日 ' : '') + clock;
}
