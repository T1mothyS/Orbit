/** Small, same-origin JSON exchanges only. No streaming, files, retry or session side effects. */
type FailureKind = 'unauthorized' | 'forbidden' | 'conflict' | 'limited' | 'unavailable'
  | 'rejected' | 'invalid' | 'network';

function failureKind(status: number): FailureKind {
  if (!status) return 'network';
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  if (status === 409 || status === 423) return 'conflict';
  if (status === 429) return 'limited';
  if (status >= 500) return 'unavailable';
  return status >= 200 && status < 300 ? 'invalid' : 'rejected';
}

export class JsonRequestError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string,
    readonly reported = false, readonly kind = failureKind(status)) {
    super(message);
  }
}

/** Retain the declared type for clients that support an older HTML entry point.
 * Never expose the body of a non-JSON response in an error. */
export class JsonBodyError extends JsonRequestError {
  readonly mediaType: string | undefined;
  constructor(response: Response) {
    super('服务暂时不可用或返回格式无效，请稍后核对。', response.status);
    this.mediaType = response.headers?.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase();
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// Only for synchronous endpoints that promise a complete HTTP 200 result.
// Callers still validate their payload and any required success receipt.
export function hasFinalJsonStatus(data: Record<string, unknown>, status: number) {
  return status === 200 && !data.error && (!('success' in data) || data.success === true);
}

export type JsonFetcher = ((input: string, init: RequestInit) => Promise<Response>) & {
  assertCurrent?: () => void;
};
type JsonOptions = {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: Record<string, unknown>;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  fetcher?: JsonFetcher;
  fallback?: string;
  /** Opt in for APIs returning error: { code, message } alongside older flat errors. */
  nestedError?: boolean;
};

/** A response body can finish after a token swap but before the storage event. */
export function checkRequest(fetcher: JsonFetcher, signal?: AbortSignal, error?: unknown) {
  signal?.throwIfAborted();
  fetcher.assertCurrent?.();
  if (error instanceof Error && error.name === 'AbortError') throw error;
}

export async function requestJson(path: string, options: JsonOptions = {}) {
  const { method = 'GET', body, signal, fetcher = fetch, fallback = '请求失败，请稍后重试。' } = options;
  checkRequest(fetcher, signal);
  if (!path.startsWith('/api/') || /[\\#\s]/.test(path)
    || !new URL(path, 'https://orbit.invalid').pathname.startsWith('/api/')) {
    throw new TypeError('需要站内 API 路径。');
  }
  const init: RequestInit = {
    method, signal, mode: 'same-origin', credentials: 'same-origin', redirect: 'error', cache: 'no-store',
    headers: { ...options.headers, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  };
  let response: Response;
  try { response = await fetcher(path, init); }
  catch (error) {
    checkRequest(fetcher, signal, error);
    const offline = error instanceof Error && /\boffline\b/i.test(error.message);
    throw new JsonRequestError(offline ? '网络离线（offline），暂时无法确认结果。' : '网络连接中断，暂时无法确认结果。', 0);
  }
  checkRequest(fetcher, signal);
  let data: unknown;
  try { data = await response.json(); }
  catch (error) {
    checkRequest(fetcher, signal, error);
    if (response.ok && error instanceof TypeError) {
      throw new JsonRequestError('连接中断，返回内容未能读完，请先核对结果。', response.status, undefined, false, 'network');
    }
    // A proxy or a truncated response may still convey a useful HTTP status.
  }
  checkRequest(fetcher, signal);
  if (!isRecord(data)) throw new JsonBodyError(response);
  if (!response.ok) {
    const nested = options.nestedError && isRecord(data.error) ? data.error : undefined;
    const value = nested?.code ?? data.code;
    const code = typeof value === 'string' && value.trim() ? value : undefined;
    const text = nested?.message ?? data.error;
    const message = typeof text === 'string' ? text.trim() : '';
    throw new JsonRequestError(message || fallback, response.status, code, Boolean(message || code));
  }
  return { data, status: response.status, headers: response.headers };
}
