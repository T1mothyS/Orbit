import { AI_PROVIDERS } from '../utils/ai-selection';
import { parseHomePreferences, type HomePreferences } from '../utils/home';
import { selectionApi } from './ai-selection';
import { JsonRequestError, requestJson, type JsonFetcher } from './json-client';

const path = '/api/home/preferences';

function decode(data: Record<string, unknown>, status: number) {
  if (!data.error && data.success !== false && Object.hasOwn(data, 'selection')) {
    try { return parseHomePreferences(data); } catch { /* Keep the response private. */ }
  }
  throw new JsonRequestError('无法确认首页推荐设置，请刷新后核对。', status);
}

function matches(before: HomePreferences, after: HomePreferences) {
  if (before.enabled !== after.enabled || before.useContext !== after.useContext) return false;
  if (!before.selection || !after.selection) return before.selection === after.selection;
  const previous = before.selection, saved = after.selection;
  return previous.provider === saved.provider && AI_PROVIDERS.every(key => previous.models[key] === saved.models[key]);
}

export function homePreferencesApi(fetcher: JsonFetcher) {
  async function read() {
    const { data, status, headers } = await requestJson(path, {
      fetcher, signal: AbortSignal.timeout(20_000), fallback: '暂时无法读取首页设置。',
    });
    const revision = headers.get('X-Orbit-Home-Revision') ?? undefined;
    if (revision === '') throw new JsonRequestError('暂时无法读取首页设置。', status);
    return { current: decode(data, status), revision };
  }

  async function save({ current, revision }: Awaited<ReturnType<typeof read>>, patch: Partial<HomePreferences>) {
    const next = { ...current, ...patch };
    if (Object.hasOwn(patch, 'selection')) {
      await selectionApi(fetcher).checkHomeSelection(patch.selection?.provider);
      if (patch.selection) {
        next.selection = { ...patch.selection, models: { ...current.selection?.models, ...patch.selection.models } };
      }
    }
    const { data, status } = await requestJson(path, {
      fetcher, method: 'PUT', body: { ...next, expectedRevision: revision },
      signal: AbortSignal.timeout(20_000), fallback: '首页推荐设置保存失败',
    });
    const result = decode(data, status);
    if (!matches(next, result)) throw new JsonRequestError('无法确认首页推荐设置的保存结果，请刷新后核对。', status);
    return result;
  }

  return { read, save };
}
