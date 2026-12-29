import { hasFinalJsonStatus, isRecord, JsonRequestError, requestJson, type JsonFetcher } from '../../services/json-client';
import { isLibrarySort, type LibrarySort } from './library-shared';

const endpoint = '/api/library/preferences';

function confirmedSort(data: Record<string, unknown>, status: number) {
  if (!hasFinalJsonStatus(data, status) || !isRecord(data.preference) || !isLibrarySort(data.preference.sort)) {
    throw new JsonRequestError('服务返回的排序偏好无效。', status);
  }
  return data.preference.sort;
}

export async function readLibrarySort(fetcher: JsonFetcher, signal: AbortSignal) {
  const { data, status } = await requestJson(endpoint, {
    fetcher, signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    nestedError: true, fallback: '排序偏好加载失败。',
  });
  return confirmedSort(data, status);
}

export async function saveLibrarySort(fetcher: JsonFetcher, sort: LibrarySort) {
  const { data, status } = await requestJson(endpoint, {
    fetcher, method: 'PUT', body: { sort }, signal: AbortSignal.timeout(15_000),
    nestedError: true, fallback: '排序偏好保存失败。',
  });
  if (confirmedSort(data, status) !== sort) throw new JsonRequestError('返回的顺序与选择不同。', status);
}
