let pendingRoutingWrite: Promise<unknown> = Promise.resolve();

/** Routing endpoints replace a snapshot, so serialize reads and writes within this client. */
export function withAiRoutingWrite<T>(write: () => Promise<T>): Promise<T> {
  const next = pendingRoutingWrite.then(write);
  pendingRoutingWrite = next.catch(() => undefined);
  return next;
}
