import { AsyncLocalStorage } from 'node:async_hooks';
import { types } from 'node:util';

const scope = new AsyncLocalStorage<{ closed: boolean }>();
const asyncError = () => new Error('持久化事务不允许异步回调');

export function transactionScopeOpen(): boolean { return !scope.getStore()?.closed; }
export function assertTransactionScope(): void {
  if (!transactionScopeOpen()) throw asyncError();
}

/** Check both the caller and the lifetime in which a statement was prepared. */
export function statementGuard(): () => void {
  const owner = scope.getStore();
  return () => {
    if (owner?.closed) throw asyncError();
    assertTransactionScope();
  };
}

/** The body, including inspection of a returned thenable, has one synchronous lifetime. */
export function invokeSynchronous<T>(body: () => T): T {
  assertTransactionScope();
  if (types.isAsyncFunction(body) || types.isGeneratorFunction(body)) throw asyncError();
  const frame = { closed: false };
  return scope.run(frame, () => {
    try {
      const value = body();
      if (types.isGeneratorObject(value)) throw asyncError();
      if (types.isPromise(value)) {
        // A plain function can return an already started Promise. Report the error
        // synchronously, and observe any later rejection without invoking user .catch.
        Promise.prototype.then.call(value, undefined, () => {});
        throw asyncError();
      }
      if (typeof (value as { then?: unknown } | null)?.then === 'function') throw asyncError();
      return value;
    } finally {
      // Child resources inherit this object. A timer or Promise scheduled by the
      // body cannot silently acquire a fresh write permit after commit/rollback.
      frame.closed = true;
    }
  });
}
