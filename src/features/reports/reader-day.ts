import { hasFinalJsonStatus, isRecord, requestJson, type JsonFetcher } from '../../services/json-client';
import { isValidDateKey } from '../../utils/date-key';
import { weatherText, type DotDay, type DotMail } from '../../utils/dot-reader';

export interface DayBrief {
  weather: string;
  inbox: Pick<DotMail, 'label' | 'entries'>;
}

const text = (v: unknown): v is string => typeof v === 'string';
const label = (v: unknown): v is string => text(v) && v.trim() !== '';
const optional = (v: unknown) => v === undefined || text(v);
const invalid = () => new Error('个人简报暂不可用');

export function readableDay(value: unknown): value is DotDay {
  if (!isRecord(value) || !optional(value.error) || !Number.isSafeInteger(value.remaining)
    || Number(value.remaining) < 0 || !Array.isArray(value.tasks) || !Array.isArray(value.events)) return false;
  // dotDay truncates each nonempty list separately, then sums the two overflows.
  if (value.remaining && !value.tasks.length && !value.events.length) return false;
  return value.events.every(event => isRecord(event) && text(event.title) && text(event.time)
    && typeof event.ended === 'boolean' && optional(event.location) && optional(event.href)
    && (event.conflict === undefined || typeof event.conflict === 'boolean'))
    && value.tasks.every(task => isRecord(task) && label(task.title) && label(task.href)
      && label(task.id) && task.id !== '.' && task.id !== '..' && text(task.label))
    && new Set(value.tasks.map(task => task.id)).size === value.tasks.length;
}

function numberOrNull(v: unknown): v is number | null {
  return v === null || (typeof v === 'number' && Number.isFinite(v));
}

function forecast(value: unknown) {
  if (!isRecord(value)) throw invalid();
  if (value.state === 'unconfigured') return weatherText({ state: value.state });
  if (!text(value.place)) throw invalid();
  if (value.state === 'unavailable') return weatherText({ state: value.state, place: value.place });
  const { state, place, description, low, high, rain = null, cached = false } = value;
  if (state !== 'available' || !text(description) || !numberOrNull(low) || !numberOrNull(high)
    || !numberOrNull(rain) || typeof cached !== 'boolean') throw invalid();
  return weatherText({ state, place, description, low, high, rain, cached });
}

function summary(value: unknown): DayBrief['inbox'] {
  if (!isRecord(value) || !label(value.label)) throw invalid();
  const { entries, rows } = value;
  if (rows !== undefined && (!Array.isArray(rows) || !rows.every(text))) throw invalid();
  if (entries === undefined) {
    if (!Array.isArray(rows)) throw invalid();
    return { label: value.label };
  }
  if (!Array.isArray(entries)) throw invalid();
  return { label: value.label, entries: entries.map(item => {
    if (!isRecord(item) || !text(item.sender) || !label(item.subject)
      || (item.action !== undefined && !text(item.action))) throw invalid();
    return { sender: item.sender, subject: item.subject, action: item.action };
  }) };
}

// Keep only the fields the visible issue needs. Never retain an older brief on failure.
export async function readDayBrief(fetcher: JsonFetcher, date: string, edition: string, signal: AbortSignal): Promise<DayBrief> {
  if (!isValidDateKey(date) || !/^[a-f0-9]{64}$/.test(edition)) throw invalid();
  const { data, status } = await requestJson('/api/daily-reports/' + date + '/personal?' + new URLSearchParams({ edition }), {
    fetcher, signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]), fallback: '个人简报暂不可用',
  });
  if (!hasFinalJsonStatus(data, status)) throw invalid();
  return { weather: forecast(data.weather), inbox: summary(data.inbox) };
}
