import { canStartWriter, runWriter } from './maintenance.js';
import cron from 'node-cron';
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

export function createJobRunner(
  definitions: JobDefinition[],
  onError: (name: string, error: unknown) => void,
  schedule: ScheduleJob = (job, run) => cron.schedule(job.expression, run, { timezone: job.timezone }),
) {
  let tasks: Task[] = [];
  let running = false;
  let generation = 0;
  let pausing: Promise<void> | undefined;
  let stopping: Promise<void> | undefined;
  const active = new Map<string, Promise<void>>();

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
    start() {
      if (stopping || pausing) throw new Error('Background jobs are still stopping');
      if (running) return;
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
