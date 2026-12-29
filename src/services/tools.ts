import { hasFinalJsonStatus, isRecord, JsonRequestError, requestJson, type JsonFetcher } from './json-client';

export interface PublicTool {
  slug: string;
  title: string;
  summary: string;
  path: string;
  kind: 'mounted';
}

function isPublicTool(value: unknown): value is PublicTool {
  return isRecord(value) && value.kind === 'mounted'
    && typeof value.slug === 'string' && value.slug.length <= 80 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value.slug)
    && typeof value.title === 'string' && !!value.title.trim()
    && typeof value.summary === 'string' && !!value.summary.trim()
    && value.path === '/tools/' + value.slug + '/';
}

export async function readTools(fetcher: JsonFetcher, signal: AbortSignal): Promise<PublicTool[]> {
  const { data, status } = await requestJson('/api/tools', {
    fetcher, signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    fallback: '工具清单暂时不可用，请稍后再试',
  });
  const { tools } = data;
  if (!hasFinalJsonStatus(data, status)
      || !Array.isArray(tools) || !tools.every(isPublicTool)
      || new Set(tools.map(tool => tool.slug)).size !== tools.length) {
    throw new JsonRequestError('工具清单不完整，请重新读取。', status);
  }
  return tools;
}
