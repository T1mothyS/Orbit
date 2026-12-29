import { validCheckin } from './checkin-slots';
import { safeOrbitLink } from '../utils/orbit-links';
import type { HomeItem, HomeRecommendation, HomeSnapshot } from '../utils/home';
import { isValidDateKey } from '../utils/date-key';
import { isDisplayTimezone } from '../utils/display-timezone';
import { hasFinalJsonStatus, isRecord, JsonRequestError, requestJson, type JsonFetcher } from './json-client';

// Greeting and clock are rendered locally. Older responses may omit them.
export type HomeRules = Pick<HomeSnapshot, 'date' | 'timezone' | 'aiAvailable' | 'aiManualOnly' | 'items'>;
const text = (v: unknown): v is string => typeof v === 'string';
const id = (v: unknown): v is string => text(v) && !!v.trim();

function validItem(v: unknown): v is HomeItem {
  if (!isRecord(v) || !id(v.id) || !id(v.title) || !text(v.explanation) || !id(v.href)
      || !v.href.startsWith('/') || !safeOrbitLink(v.href)) return false;
  if (v.source === 'checkin') return (v.kind === undefined || v.kind === 'checkin') && validCheckin(v.checkin);
  if (v.checkin != null) return false;
  if (v.source === 'reminder') return v.kind === undefined || v.kind === 'recurring';
  return v.source === 'schedule' && (v.kind === undefined || v.kind === 'event' || v.kind === 'todo');
}

function validList(value: unknown): value is HomeItem[] {
  return Array.isArray(value) && value.every(validItem) && new Set(value.map(item => item.id)).size === value.length;
}

export async function readHome(fetcher: JsonFetcher, signal: AbortSignal): Promise<HomeRules> {
  const { data, status } = await requestJson('/api/home', {
    // Offer a retry at 15s but still accept a delayed first result across a minute tick.
    fetcher, signal: AbortSignal.any([signal, AbortSignal.timeout(90_000)]), fallback: '首页暂时无法更新。',
  });
  const { date, timezone, items, aiAvailable, aiManualOnly } = data;
  if (!hasFinalJsonStatus(data, status) || !text(date) || !isValidDateKey(date) || !isDisplayTimezone(timezone)
      || typeof aiAvailable !== 'boolean' || (aiManualOnly !== undefined && typeof aiManualOnly !== 'boolean')
      || !validList(items)) throw new JsonRequestError('首页事项不完整，请重新读取。', status);
  return { date, timezone, items, aiAvailable, aiManualOnly };
}

export async function rankHome(fetcher: JsonFetcher, signal: AbortSignal, refresh: boolean): Promise<HomeRecommendation> {
  const { data, status } = await requestJson('/api/home/recommendations', {
    method: 'POST', fetcher, body: { refresh },
    signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]), fallback: '首页推荐暂时无法更新。',
  });
  if (!hasFinalJsonStatus(data, status) || !validList(data.items)
      || (data.status === 'ready' && !data.items.length)
      || (data.status !== 'ready' && data.status !== 'rules' && data.status !== 'cooldown')) {
    throw new JsonRequestError('首页推荐暂不可用。', status);
  }
  return { status: data.status, items: data.items };
}
