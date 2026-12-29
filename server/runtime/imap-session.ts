// One observer per single-use connection. An error event can arrive between
// commands or after close. Never forward its message or remove the last listener.
export function watchImap(client: {
  on?(event: 'error' | 'close', handler: () => void): unknown;
  logout(): Promise<unknown>;
  close?(): void;
}) {
  let stopped = false;
  let loggingOut = false;
  let interrupt: ((reason: Error) => void) | undefined;

  function check() {
    if (stopped) throw new Error('IMAP_SESSION_STOPPED');
  }
  function halt() {
    stopped = true;
    interrupt?.(new Error('IMAP_SESSION_STOPPED'));
  }
  function stop() {
    if (stopped) return;
    halt();
    try { client.close?.(); } catch { /* still stopped */ }
  }
  client.on?.('error', stop);
  // EOF can close a socket without an error. ImapFlow also emits close from
  // inside LOGOUT. Keep errors and the deadline active even during logout.
  client.on?.('close', () => { if (!loggingOut && !stopped) halt(); });

  async function logout() {
    check();
    loggingOut = true;
    // The LOGOUT command may return false on protocol failure, even though
    // the public type also permits clients that return no value.
    if (await client.logout() === false) throw new Error('IMAP_LOGOUT_FAILED');
  }

  // Only pure local work (MIME parsing) can time out without disconnecting.
  // Never let a late protocol command share the session with its successor.
  async function wait<T>(ms: number, work: () => Promise<T>, localTimeout?: Error): Promise<T> {
    check();
    if (interrupt) throw new Error('IMAP_CONCURRENT_WAIT');
    const failure = new Promise<never>((_, reject) => { interrupt = reject; });
    const timer = setTimeout(localTimeout ? () => interrupt?.(localTimeout) : stop, ms);
    try {
      // Attach rejection handlers before the command can emit synchronously.
      const result = await Promise.race([failure, Promise.resolve().then(() => { check(); return work(); })]);
      check();
      return result;
    } finally {
      clearTimeout(timer);
      interrupt = undefined;
    }
  }

  return { wait, check, logout, stop, get stopped() { return stopped; } };
}
