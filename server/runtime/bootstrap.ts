import { dotEnabled } from './dot-local.js';
import { beginShutdown, coordinateMaintenance, drainForShutdown, releaseRuntimeDirectory, setRuntimeRestart } from './maintenance.js';
import type { Express } from 'express';
import type { Server } from 'node:http';
import type { RuntimeConfig } from './config.js';

export async function loadEnvironment(): Promise<void> {
  const dotenv = await import('dotenv');
  dotenv.config();
}

interface RuntimeJobs { prepare?(): void; start(): void; stop(): Promise<void>; pause?(): Promise<void> }

interface RuntimeDependencies {
  managedStorage?: boolean;
  loopbackOnly?: true;
  startDotWindow?:()=>()=>void;
  app: Express;
  initializeServer: () => Promise<void>;
  runtimeConfig: Pick<RuntimeConfig, 'PORT' | 'backgroundJobsEnabled'>;
  backgroundJobs: RuntimeJobs;
  proactiveJobs?: RuntimeJobs;
  runtimeProactiveEnabled?: boolean;
  androidPushJobs?: RuntimeJobs;
  runtimeAndroidPushEnabled?: boolean;
  performanceCollection?: { start(): void; stop(): void };
  logServiceStarted: () => void;
}

export function createRuntime(deps: RuntimeDependencies) {
  let server: Server | undefined;
  let starting: Promise<Server> | undefined;
  let stopping: Promise<void> | undefined;
  let terminated = false;
  let closeDot:()=>void=()=>{};
  const closeServer = async () => {
    const owned = server;
    server = undefined;
    if (owned?.listening) await new Promise<void>((resolve, reject) => {
      owned.close(error => error ? reject(error) : resolve());
      owned.closeIdleConnections();
    });
  };
  const scheduled = [
    ...(deps.runtimeConfig.backgroundJobsEnabled ? [deps.backgroundJobs] : []),
    ...(deps.runtimeProactiveEnabled && deps.proactiveJobs ? [deps.proactiveJobs] : []),
    ...(deps.runtimeAndroidPushEnabled && deps.androidPushJobs ? [deps.androidPushJobs] : []),
  ];
  const startJobs = () => {
    for (const runner of scheduled) runner.start();
    deps.performanceCollection?.start();
  };
  if (deps.managedStorage) coordinateMaintenance({
    async pause() {
      closeDot();
      deps.performanceCollection?.stop();
      const results = await Promise.allSettled(scheduled.map(job => job.pause ? job.pause() : job.stop()));
      const failed = results.find(result => result.status === 'rejected');
      if (failed?.status === 'rejected') throw failed.reason;
    },
    resumeScheduling: startJobs,
  });
  return {
    async start(): Promise<Server> {
      if (stopping) await stopping;
      if (terminated) throw new Error('Orbit must be started in a new process after shutdown');
      if (starting) return starting;
      if (server?.listening) return server;
      starting = (async () => {
        try {
          const local = process.env.ORBIT_DOT_LOCAL === 'true';
          if (local && (!dotEnabled() || scheduled.length)) throw new Error('DOT_UNSAFE_RUNTIME');
          // Resolve enabled schedulers before opening or migrating any store.
          for (const runner of scheduled) runner.prepare?.();
          await deps.initializeServer();
          server = await new Promise<Server>((resolve, reject) => {
            // An ephemeral port on a wildcard address need not reserve the
            // same port on the exact IPv4 address used by the test clients.
            const listener = local || deps.loopbackOnly
              ? deps.app.listen(Number(deps.runtimeConfig.PORT), '127.0.0.1')
              : deps.app.listen(deps.runtimeConfig.PORT);
            listener.once('error', reject);
            listener.once('listening', () => {
              listener.off('error', reject);
              resolve(listener);
            });
          });
          if (!deps.managedStorage) startJobs();
          deps.logServiceStarted();
          if(deps.managedStorage && !stopping && !local && process.env.ORBIT_DOT_OWNER_ONCE==='true') {
            try { closeDot=deps.startDotWindow?.() ?? closeDot; }
            catch { console.error('DOT_WINDOW_CLOSED'); }
          }
          return server;
        } catch (error) {
          if (deps.managedStorage) beginShutdown();
          deps.performanceCollection?.stop();
          await Promise.allSettled([deps.backgroundJobs.stop(),deps.proactiveJobs?.stop(),deps.androidPushJobs?.stop(), closeServer()]);
          throw error;
        }
      })();
      try { return await starting; } finally { starting = undefined; }
    },
    async stop(): Promise<void> {
      closeDot();
      if (stopping) return stopping;
      if (deps.managedStorage) beginShutdown();
      stopping = (async () => {
        // A signal arriving during initialization still closes the eventual listener.
        if (starting) await starting.catch(() => undefined);
        deps.performanceCollection?.stop();
        if (deps.managedStorage) {
          await drainForShutdown();
          await Promise.all(scheduled.map(job => job.stop()));
          // Long-lived read-only streams do not participate in writer drain.
          const owned = server;
          const closing = closeServer();
          owned?.closeAllConnections();
          await closing;
          releaseRuntimeDirectory();
          terminated = true;
        } else {
          const results = await Promise.allSettled([deps.backgroundJobs.stop(), deps.proactiveJobs?.stop(), deps.androidPushJobs?.stop(), closeServer()]);
          const failed = results.find(result => result.status === 'rejected');
          if (failed?.status === 'rejected') throw failed.reason;
        }
      })();
      try { await stopping; } finally { stopping = undefined; }
    },
  };
}

// One owner per application, including repeated bootstrap calls.
const runtimes = new WeakMap<Express, ReturnType<typeof createRuntime>>();
export async function startRuntime(deps: RuntimeDependencies) {
  let runtime = runtimes.get(deps.app);
  if (!runtime) {
    const owned = createRuntime(deps);
    let attached = false;
    const detach = () => {
      process.off('SIGINT', shutdown);
      process.off('SIGTERM', shutdown);
      attached = false;
    };
    const shutdown = () => {
      void runtime!.stop().catch(error => {
        console.error('[Shutdown] 服务器关闭失败:', error);
        process.exitCode = 1;
      });
    };
    runtime = {
      async start() {
        if (!attached) {
          process.on('SIGINT', shutdown);
          process.on('SIGTERM', shutdown);
          attached = true;
        }
        try { return await owned.start(); }
        catch (error) { detach(); throw error; }
      },
      async stop() {
        try { await owned.stop(); } finally { detach(); }
      },
    };
    if (deps.managedStorage) setRuntimeRestart(shutdown);
    runtimes.set(deps.app, runtime);
  }
  const server = await runtime.start();
  console.log('[Startup] API 服务器已启动', server.address());
  return runtime;
}
