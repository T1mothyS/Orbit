import { selectableModels } from '../utils/ai-selection';
import { definiteRejection, unknownWrite } from '../utils/writeRecovery';
import { hasFinalJsonStatus, isRecord, JsonRequestError, requestJson, type JsonFetcher } from './json-client';

const path = '/api/schedule-model';
const deadline = (signal: AbortSignal) => AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
const modelName = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.trim() === value;

export async function readScheduleModel(fetcher: JsonFetcher, signal: AbortSignal) {
  const { data, status } = await requestJson(path, {
    fetcher, signal: deadline(signal), fallback: '模型设置加载失败',
  });
  if (!hasFinalJsonStatus(data, status) || !modelName(data.model)) {
    throw new JsonRequestError('暂时无法确认当前日程模型。', status);
  }
  return data.model;
}

export async function readScheduleCatalog(fetcher: JsonFetcher, refresh: boolean, signal: AbortSignal) {
  const { data, status } = await requestJson(refresh ? '/api/models?refresh=1' : '/api/models', {
    fetcher, signal: deadline(signal), fallback: '模型列表读取失败',
  });
  const invalid = new JsonRequestError('模型列表未更新。', status);
  // The legacy endpoint can report failure alongside HTTP 200 and models: [].
  if (!hasFinalJsonStatus(data, status) || !Array.isArray(data.models)) throw invalid;
  // WorkBuddy's modelId remains the preference value even if a row also has an id.
  const options = selectableModels(data.models.map(item =>
    isRecord(item) && item.modelId ? { ...item, id: item.modelId } : item));
  if (options.length !== data.models.length || options.some(item => !modelName(item.id))) throw invalid;
  return Array.from(new Map(options.map(item => [item.id, item])).values());
}

export async function saveScheduleModel(fetcher: JsonFetcher, model: string) {
  try {
    const { data, status } = await requestJson(path, {
      fetcher, method: 'POST', body: { model }, signal: AbortSignal.timeout(20_000), fallback: '模型保存失败',
    });
    if (!hasFinalJsonStatus(data, status) || data.success !== true || data.model !== model) throw unknownWrite();
    return model;
  } catch (reason) {
    if (definiteRejection(reason)) throw reason;
    throw unknownWrite(reason);
  }
}
