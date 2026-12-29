import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { canStartWriter, runWriter } from './maintenance.js';
import { OptionalModuleError } from './optional-module.js';
import { observeJob, type JobOutcome } from './job-status.js';

export interface JobDefinition {
  name: string;
  expression: string;
  timezone?: string;
  run: () => void | JobOutcome | Promise<void | JobOutcome>;
  exclusive?: boolean;
}
type Task = { stop(): void | Promise<void>; destroy(): void | Promise<void> };
export type ScheduleJob = (job: JobDefinition, run: () => Promise<void>) => Task;

const requireLocal = createRequire(import.meta.url);

// Registration and maintenance resume are synchronous. In node-cron 4.2.1
// both entry points are CommonJS but have separate task registries. Resolve
// the same entry as import 'node-cron' and let Node cache the loaded module.
type Cron = typeof import('node-cron');
let loaded: Cron | undefined;
function loadCron() {
  if (loaded) return loaded;
  try {
    const cron = requireLocal(fileURLToPath(import.meta.resolve('node-cron'))) as Cron;
    if (typeof cron.schedule === 'function') {
      loaded = cron;
      return cron;
    }
  } catch {
    // Loading errors can contain local module paths.
  }
  throw new OptionalModuleError('定时任务组件', 'load');
}

const scheduleWithCron: ScheduleJob = (job, run) => loadCron().schedule(job.expression, run, { timezone: job.timezone });

export function createJobRunner(
  definitions: JobDefinition[],
  onError: (name: string, error: unknown) => void,
  schedule: ScheduleJob = scheduleWithCron,
) {
  let tasks: Task[] = [];
  let running = false;
  let generation = 0;
  let pausing: Promise<void> | undefined;
  let stopping: Promise<void> | undefined;
  const active = new Map<string, Promise<void>>();

  function prepare() {
    if (!definitions.length || schedule !== scheduleWithCron) return;
    loadCron();
    // node-cron registers the handle before starting it. A bad time zone
    // would throw even while destroying that handle. Check the whole group first.
    for (const { timezone } of definitions) {
      if (timezone === undefined) continue;
      try { new Intl.DateTimeFormat('en-US', { timeZone: timezone }); }
      catch { throw new RangeError('定时任务时区无效，请检查 APP_TIMEZONE'); }
    }
  }

  function pause(): Promise<void> {
    if (pausing) return pausing;
    running = false;
    const owned = tasks;
    tasks = [];
    const stoppingTimers = Promise.allSettled(owned.map(async task => {
      try { await task.stop(); } finally { await task.destroy(); }
    })).then(results => {
      const failed = results.find(result => result.status === 'rejected');
      if (failed?.status === 'rejected') throw failed.reason;
    });
    pausing = stoppingTimers.finally(() => { pausing = undefined; });
    return pausing;
  }

  function stop(): Promise<void> {
    if (stopping) return stopping;
    stopping = (async () => {
      try { await pause(); }
      finally { await Promise.allSettled(active.values()); }
    })().finally(() => { stopping = undefined; });
    return stopping;
  }
  return {
    get running() { return running; },
    prepare,
    start() {
      if (stopping || pausing) throw new Error('Background jobs are still stopping');
      if (running) return;
      prepare();
      running = true;
      const currentGeneration = ++generation;
      try {
        for (const job of definitions) tasks.push(schedule(job, () => {
          if (!running || generation !== currentGeneration || active.has(job.name) || !canStartWriter()) return Promise.resolve();
          const invoke = () => Promise.resolve().then(() => observeJob(job.name, job.run));
          const work = (job.exclusive ? invoke() : runWriter(invoke)).catch(error => onError(job.name, error));
          active.set(job.name, work);
          const release = () => active.delete(job.name);
          void work.then(release, release);
          return work;
        }));
      } catch (error) {
        void stop().catch(failure => onError('stop-after-start-failure', failure));
        throw error;
      }
    },
    pause,
    stop,
  };
}
