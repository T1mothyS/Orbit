import { isRecord, JsonRequestError, requestJson, type JsonFetcher } from './json-client';

export interface User { id: string; email: string; role: 'admin' | 'user' }
export const TOKEN_KEY = 'aicalendar_token';

export function sessionHeaders(token: string | null): Record<string, string> {
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export function getStoredAuthHeaders() {
  return sessionHeaders(localStorage.getItem(TOKEN_KEY));
}

function readUser(data: Record<string, unknown>, status: number): User {
  const user = data.user;
  if (data.error || ('success' in data && data.success !== true) || !isRecord(user)
    || typeof user.id !== 'string' || !user.id.trim()
    || typeof user.email !== 'string' || !user.email.trim()
    || (user.role !== 'user' && user.role !== 'admin') || user.disabled) {
    throw new JsonRequestError('无法确认账号信息，请稍后重试。', status);
  }
  return { id: user.id, email: user.email, role: user.role };
}

export async function identifySession(token: string, signal: AbortSignal, fetcher?: JsonFetcher) {
  const { data, status } = await requestJson('/api/auth/me', { headers: sessionHeaders(token), signal, fetcher });
  return readUser(data, status);
}

export async function createSession(path: '/api/auth/login' | '/api/auth/register',
  body: Record<string, string>, signal: AbortSignal, fetcher?: JsonFetcher) {
  const { data, status } = await requestJson(path, { method: 'POST', body, signal, fetcher, fallback: '登录失败' });
  if (typeof data.token !== 'string' || !/^[!-~]+$/.test(data.token) || ['null', 'undefined'].includes(data.token)) {
    throw new JsonRequestError('无法确认登录结果，请稍后重试。', status);
  }
  return { token: data.token, user: readUser(data, status) };
}

export async function sendRegistrationCode(body: Record<string, string>, signal: AbortSignal, fetcher?: JsonFetcher) {
  const { data, status } = await requestJson('/api/auth/send-register-code', {
    method: 'POST', body, signal, fetcher, fallback: '发送验证码失败',
  });
  if (data.success !== true || data.error) throw new JsonRequestError('无法确认验证码是否已发出，请先检查邮箱。', status);
}

export async function changePassword(token: string, currentPassword: string, newPassword: string,
  signal: AbortSignal, fetcher?: JsonFetcher) {
  const { data, status } = await requestJson('/api/auth/change-password', {
    method: 'POST', headers: sessionHeaders(token), signal, fetcher, body: { currentPassword, newPassword },
    fallback: '暂时无法更新密码，请稍后重试。',
  });
  if (data.success !== true || data.reauthRequired !== true || data.error) {
    throw new JsonRequestError('密码修改结果无法确认。', status);
  }
}

/** Only callers validating this very session may end it. A feature denial has no such authority. */
export function sessionRejected(error: unknown, endpoint: 'me' | 'password') {
  return error instanceof JsonRequestError && error.reported && (
    error.status === 401 || error.status === 403
    || (endpoint === 'password' && error.status === 409 && error.code === 'ACCOUNT_CHANGED')
  );
}

/** Bind the current page to its original account without consuming a file or stream. */
export function accountRequest(token: string | null, lifetime: AbortSignal, fetcher: typeof fetch = fetch,
  readToken = () => localStorage.getItem(TOKEN_KEY)) {
  const assertCurrent = () => {
    lifetime.throwIfAborted();
    if (!token || token !== readToken()) throw new DOMException('登录状态已变化。', 'AbortError');
  };
  const request: typeof fetch = async (input, init = {}) => {
    const original = input instanceof Request ? input : undefined;
    const caller = init.signal ?? original?.signal;
    const signal = caller ? AbortSignal.any([lifetime, caller]) : lifetime;
    signal.throwIfAborted();
    assertCurrent();
    const headers = new Headers(init.headers ?? original?.headers);
    headers.set('Authorization', sessionHeaders(token).Authorization);
    try {
      return await fetcher(input, { ...init, headers, signal, mode: 'same-origin', credentials: 'same-origin' });
    } finally {
      signal.throwIfAborted();
      assertCurrent();
    }
  };
  return Object.assign(request, { assertCurrent });
}
