import { hasFinalJsonStatus, JsonRequestError, requestJson, type JsonFetcher } from './json-client';
import { definiteRejection, unknownWrite } from '../utils/writeRecovery';

const path = '/api/orbit/preferences';

// Only the composer consumes this setting. The same endpoint also carries
// model selection and report filters, with their own compatibility rules.
export async function readKnowledgePreference(fetcher: JsonFetcher, signal: AbortSignal) {
  const { data, status } = await requestJson(path, {
    fetcher, signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]), fallback: '自动检索设置暂时无法读取。',
  });
  if (!hasFinalJsonStatus(data, status) || typeof data.autoKnowledge !== 'boolean') {
    throw new JsonRequestError('未能确认自动检索设置。', status);
  }
  return data.autoKnowledge;
}

export async function saveKnowledgePreference(fetcher: JsonFetcher, autoKnowledge: boolean) {
  try {
    const { data, status } = await requestJson(path, {
      fetcher, method: 'PATCH', body: { autoKnowledge }, signal: AbortSignal.timeout(20_000),
      fallback: '自动检索设置未保存，请重试。',
    });
    if (!hasFinalJsonStatus(data, status) || data.success !== true) throw unknownWrite();
  } catch (error) {
    if (definiteRejection(error)) throw error;
    throw unknownWrite();
  }
}
