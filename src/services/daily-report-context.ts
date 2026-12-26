import { JsonRequestError, requestJson } from './json-client';
import { isContextObject, type ContextObject } from '../utils/daily-report-context';

export interface CloudContextEnvelope {
  version: number;
  context: ContextObject;
  createdAt: string | null;
  updatedAt: string | null;
  readFailed: boolean;
}

export class CloudContextRequestError extends JsonRequestError {}

export async function requestCloudContext(headers: Record<string, string>,
  save?: { context: ContextObject; expectedVersion: number }, fetcher: typeof fetch = fetch, signal?: AbortSignal): Promise<CloudContextEnvelope> {
  const { data: result, status } = await requestJson('/api/daily-report/cloud-context', {
    method: save ? 'PUT' : 'GET', body: save, headers, signal, fetcher, fallback: '读取或保存资料失败',
  }).catch(error => {
    if (error instanceof JsonRequestError) throw new CloudContextRequestError(error.message, error.status, error.code, error.reported, error.kind);
    throw error;
  });

  const envelope = result.context;
  if (result.error || ('success' in result && result.success !== true) || !isContextObject(envelope) || !Number.isSafeInteger(envelope.version) || (envelope.version as number) < 0
    || !isContextObject(envelope.context) || typeof envelope.readFailed !== 'boolean') throw new CloudContextRequestError('服务返回的资料格式无效', status);
  if (envelope.readFailed) throw new CloudContextRequestError('已保存的资料读取异常，请先恢复资料，不能用空内容覆盖', 409, 'CONTEXT_READ_FAILED');
  if (save && envelope.version !== save.expectedVersion + 1) {
    throw new CloudContextRequestError('无法确认保存后的资料版本，草稿已保留，请核对。', status);
  }
  return envelope as unknown as CloudContextEnvelope;
}
