import { isRecord, JsonRequestError, requestJson, type JsonFetcher } from './json-client';

export interface ChatAttachment {
  id: string;
  name: string;
  mime: string;
  size: number;
  state: string;
  error?: string;
  sent?: boolean;
}

function invalid(): never {
  throw new Error('附件响应格式不正确');
}

function attachment(value: unknown, cid: string): ChatAttachment {
  if (!isRecord(value) || value.conversationId !== cid
    || typeof value.id !== 'string' || !value.id || typeof value.name !== 'string'
    || typeof value.mime !== 'string' || !value.mime || typeof value.sent !== 'boolean'
    || typeof value.size !== 'number' || !Number.isSafeInteger(value.size) || value.size <= 0
    || (value.error != null && typeof value.error !== 'string')
    || (value.state !== 'ready' && value.state !== 'failed' && value.state !== 'processing')) invalid();

  const { id, name, mime, size, state, error, sent } = value;
  // Local File objects and progress must never come from a server response.
  return { id, name, mime, size, state, sent, ...(typeof error === 'string' ? { error } : {}) };
}

const resource = (id: string) => '/api/orbit/attachments/' + encodeURIComponent(id);

export function chatAttachments(cid: string, fetcher: JsonFetcher) {
  const collection = '/api/orbit/conversations/' + encodeURIComponent(cid) + '/attachments';
  function receipt(value: unknown, id: string) {
    if (!isRecord(value) || value.error || value.success === false) invalid();
    const file = attachment(value.attachment, cid);
    if (file.id !== id || file.sent || file.state === 'processing') invalid();
    return file;
  }

  async function list() {
    const { data } = await requestJson(collection, {
      fetcher, signal: AbortSignal.timeout(20_000), fallback: '读取附件失败',
    });
    if (data.error || data.success === false || !Array.isArray(data.attachments)) invalid();
    const files = data.attachments.map(value => attachment(value, cid));
    if (new Set(files.map(file => file.id)).size !== files.length) invalid();
    return files.filter(file => !file.sent);
  }

  async function retry(id: string) {
    const { data } = await requestJson(resource(id) + '/retry', {
      fetcher, method: 'POST', signal: AbortSignal.timeout(60_000), fallback: '解析失败',
    });
    return receipt(data, id);
  }

  async function remove(id: string, uncertainUpload = false) {
    try {
      const { data } = await requestJson(resource(id), {
        fetcher, method: 'DELETE', signal: AbortSignal.timeout(20_000), fallback: '移除失败',
      });
      if (data.success !== true || data.error) invalid();
    } catch (error) {
      // A cancelled POST might never have created a server-side file.
      if (uncertainUpload && error instanceof JsonRequestError && error.status === 400
        && error.reported && error.message === '附件不存在') return;
      throw error;
    }
  }
  return { collection, list, receipt, remove, retry };
}

// A binary response may finish after the account changes, even after fetch resolved.
export async function attachmentBlob(id: string, fetcher: JsonFetcher) {
  const response = await fetcher(resource(id), { signal: AbortSignal.timeout(60_000), redirect: 'error' });
  if (!response.ok) throw new Error('附件已删除或无法读取');
  const blob = await response.blob();
  fetcher.assertCurrent?.();
  return blob;
}
