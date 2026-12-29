import type { ReminderCycle, ReminderTask, ReminderTaskType } from '../reminder-types';
import { isValidDateKey } from '../utils/date-key';
import { hasFinalJsonStatus, isRecord, JsonRequestError, requestJson, type JsonFetcher } from './json-client';

const collection = '/api/cycle-reminders';
const resource = (id: string) => collection + '/' + encodeURIComponent(id);
const invalid = (status = 200) => new JsonRequestError('周期提醒返回格式异常，请重新读取。', status);
const id = (value: unknown): value is string => typeof value === 'string' && !!value.trim() && value !== '.' && value !== '..';
const optionalDate = (value: unknown) => value == null || (typeof value === 'string' && isValidDateKey(value));

const integer = (value: unknown, max: number) =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= max;

function configValid(type: ReminderTaskType, config: Record<string, unknown>, full: boolean) {
  if ((full || 'reminderTime' in config) && (typeof config.reminderTime !== 'string' ||
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(config.reminderTime))) return false;
  if ((full || 'priority' in config) && (typeof config.priority !== 'string' ||
      !['high', 'medium', 'low'].includes(config.priority))) return false;
  if ((full || 'reminderOffsets' in config) && (!Array.isArray(config.reminderOffsets) ||
      config.reminderOffsets.some(n => !Number.isInteger(n) || n < 0))) return false;
  if (type === 'credit_card') return integer(config.paymentDay, 31) && integer(config.statementDay, 31)
    && (config.paymentMonthOffset === 0 || config.paymentMonthOffset === 1);
  if ((full || 'actionGuide' in config) && typeof config.actionGuide !== 'string') return false;
  if (type === 'sim') return integer(config.intervalDays, 3650) &&
    typeof config.lastOperationDate === 'string' && isValidDateKey(config.lastOperationDate) &&
    ['provider', 'numberMasked', 'region'].every(key => (!full && !(key in config)) || typeof config[key] === 'string');
  if ((full || 'templateKey' in config) && typeof config.templateKey !== 'string') return false;
  if (!full && !('rule' in config)) return true;
  const rule = config.rule;
  if (!isRecord(rule) || typeof rule.anchorDate !== 'string' || !isValidDateKey(rule.anchorDate) ||
      ((full || 'advancePolicy' in rule) && rule.advancePolicy !== 'calendar' && rule.advancePolicy !== 'completion')) return false;
  if (rule.frequency === 'once') return true;
  if (!integer(rule.interval, 120)) return false;
  if (rule.frequency === 'interval') return rule.unit === 'day' || rule.unit === 'month' || rule.unit === 'year';
  return integer(rule.dayOfMonth, 31) && (rule.frequency === 'monthly' ||
    (rule.frequency === 'yearly' && integer(rule.month, 12)));
}

function cycle(value: unknown, taskId: string, full: boolean): value is ReminderCycle {
  if (!isRecord(value) || typeof value.dueDate !== 'string' || !isValidDateKey(value.dueDate) ||
      typeof value.status !== 'string' || !['pending', 'completed', 'expired', 'cancelled'].includes(value.status)) return false;
  return (!(full || 'id' in value) || id(value.id))
    && (!(full || 'taskId' in value) || value.taskId === taskId)
    && (value.completedAt == null || typeof value.completedAt === 'string');
}

// Older lists can omit the revision and optional metadata. Never turn a malformed
// list into an empty state, or silently drop a present but invalid precondition.
function task(value: unknown, owner: string): ReminderTask {
  if (!isRecord(value) || typeof value.id !== 'string' || !id(value.id)
    || ('userId' in value && value.userId !== owner)
    || typeof value.name !== 'string' || typeof value.enabled !== 'boolean'
    || (value.type !== 'generic' && value.type !== 'credit_card' && value.type !== 'sim')
    || ('revision' in value && (typeof value.revision !== 'string' || !/^[a-f0-9]{64}$/.test(value.revision)))
    || ('timezone' in value && !id(value.timezone))
    || !optionalDate(value.nextReminderDate) || !optionalDate(value.lastReminderDate)
    || ((value.revision || value.currentCycle != null) && !cycle(value.currentCycle, value.id, !!value.revision))
    || !isRecord(value.config) || !configValid(value.type, value.config, !!value.revision)) throw invalid();
  return value as unknown as ReminderTask;
}

// Check submitted fields, allowing the server to supply its type-specific
// default guide for a blank description. Property order is not significant.
function matchesConfig(expected: ReminderTask['config'], actual: ReminderTask['config']) {
  return Object.entries(expected).every(([key, value]) => {
    const saved = actual[key as keyof typeof actual];
    if (key === 'actionGuide' && !value) return true;
    if (key === 'rule' && isRecord(value) && isRecord(saved)) {
      return Object.entries(value).every(([field, entry]) => saved[field] === entry);
    }
    return Array.isArray(value) ? JSON.stringify(value) === JSON.stringify(saved) : value === saved;
  });
}

function revisionFields(task: ReminderTask) {
  return task.revision ? { expectedRevision: task.revision } : {};
}

export function cycleReminders(owner: string, fetcher: JsonFetcher) {
  async function list(signal: AbortSignal) {
    const { data, status } = await requestJson(collection, {
      fetcher, signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]), fallback: '读取周期提醒失败',
    });
    if (!hasFinalJsonStatus(data, status) || !Array.isArray(data.tasks)) throw invalid(status);
    const tasks = data.tasks.map(value => task(value, owner));
    if (new Set(tasks.map(t => t.id)).size !== tasks.length) throw invalid();
    return tasks;
  }

  async function period(taskId: string, cycleId: string, signal: AbortSignal) {
    const { data, status } = await requestJson(resource(taskId) + '/history', {
      fetcher, signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]), fallback: '读取周期历史失败',
    });
    if (!hasFinalJsonStatus(data, status) || !Array.isArray(data.history)) throw invalid(status);
    const found = data.history.filter(row => isRecord(row) && row.id === cycleId);
    if (!found.length) throw new Error('周期实例不存在或无权访问');
    if (found.length !== 1 || !cycle(found[0], taskId, true) || !isValidDateKey(found[0].periodStart)) throw invalid();
    return found[0];
  }

  async function save(previous: ReminderTask | null, changes: {
    type?: ReminderTaskType; name?: string; enabled?: boolean; config?: ReminderTask['config']; currentDueDate?: string;
  }) {
    const { data, status } = await requestJson(previous ? resource(previous.id) : collection, {
      method: previous ? 'PATCH' : 'POST', fetcher, signal: AbortSignal.timeout(30_000),
      body: { ...changes, ...(previous && revisionFields(previous)) }, fallback: '保存周期提醒失败',
    });
    if (!hasFinalJsonStatus(data, status)) throw invalid(status);
    const saved = task(data.task, owner);
    if ((previous && saved.id !== previous.id)
        || (previous?.revision && (!saved.revision || previous.currentCycle?.id !== saved.currentCycle?.id))
        || (previous?.revision && previous.type === 'generic'
          && saved.currentCycle?.dueDate !== (changes.currentDueDate ?? previous.currentCycle?.dueDate))
        || saved.type !== (previous?.type ?? changes.type)
        || (changes.name !== undefined && changes.name.trim() !== saved.name)
        || (changes.enabled !== undefined && changes.enabled !== saved.enabled)
        || (changes.config && !matchesConfig(changes.config, saved.config))
        || (changes.currentDueDate && saved.currentCycle?.dueDate !== changes.currentDueDate)) throw invalid();
    return saved;
  }

  async function remove(previous: ReminderTask) {
    const { data, status } = await requestJson(resource(previous.id), {
      method: 'DELETE', fetcher, signal: AbortSignal.timeout(30_000),
      body: previous.revision ? revisionFields(previous) : undefined, fallback: '删除周期提醒失败',
    });
    if (!hasFinalJsonStatus(data, status) || data.success !== true) throw invalid(status);
  }
  return { list, period, save, remove };
}
