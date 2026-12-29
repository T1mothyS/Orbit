import { JsonRequestError } from '../services/json-client';

// A disconnected write may already have committed. Never replay it on reconnect.
export function uncertainWrite(error: unknown) {
  return error instanceof TypeError || error instanceof SyntaxError ||
    (error instanceof Error && ['TimeoutError', 'AbortError', 'UnknownWrite'].includes(error.name));
}

// Callers that display the reported message may keep it without treating
// an interrupted write as a definite failure.
export function unknownWrite(reason?: unknown) {
  const message = reason instanceof JsonRequestError && reason.reported ? reason.message : '保存结果待核对';
  return Object.assign(new Error(message), { name: 'UnknownWrite' });
}

// An error body is not a write receipt. Older services may report a
// persistence interruption as an ordinary 400 without a structured code.
export function definiteRejection(reason: unknown): reason is JsonRequestError {
  if (!(reason instanceof JsonRequestError) || !reason.reported) return false;
  if (reason.code === 'ORBIT_MAINTENANCE') return true;
  if (reason.code === 'ORBIT_DURABILITY_UNKNOWN' || /无法确认|未确认|未完成回滚|已停止数据库访问|结果不明|结果未知|超时/.test(reason.message)) return false;
  return reason.status >= 400 && reason.status < 500 && reason.status !== 408 && reason.status !== 499;
}
