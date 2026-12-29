import { isValidDateKey } from './date-key.js';
import * as reminderStore from './reminder-store.js';

export function validDateOnly(value: unknown): value is string {
  return typeof value === 'string' && isValidDateKey(value);
}

export function normaliseReminderOffsets(input: unknown, maximum: number, fallback: number[]): number[] {
  if (!Array.isArray(input)) return fallback;
  return [...new Set<number>(input.map(Number).filter(value => Number.isInteger(value) && value >= 0 && value <= maximum))];
}

export function normaliseReminderConfig(type: reminderStore.ReminderTaskType, input: any, timezone: string = reminderStore.DEFAULT_CYCLE_REMINDER_TIMEZONE): reminderStore.ReminderConfig {
  if (type === 'credit_card') {
    const statementDay = Number(input?.statementDay);
    const paymentDay = Number(input?.paymentDay);
    const paymentMonthOffset = Number(input?.paymentMonthOffset) === 1 ? 1 : 0;
    if (statementDay < 1 || statementDay > 31 || paymentDay < 1 || paymentDay > 31) {
      throw new Error('账单日和还款日必须在 1 到 31 之间');
    }
    return {
      statementDay,
      paymentDay,
      paymentMonthOffset,
      reminderOffsets: normaliseReminderOffsets(input?.reminderOffsets, 60, [15, 7, 1, 0]),
      reminderTime: /^([01]\d|2[0-3]):[0-5]\d$/.test(input?.reminderTime) ? input.reminderTime : reminderStore.DEFAULT_CYCLE_REMINDER_TIME,
      priority: ['high', 'medium', 'low'].includes(input?.priority) ? input.priority : 'high',
    };
  }

  if (type === 'generic') {
    const allowedTemplates = ['subscription', 'insurance', 'document', 'membership', 'rent', 'utilities', 'vehicle_inspection', 'custom'];
    const templateKey = allowedTemplates.includes(input?.templateKey) ? input.templateKey : 'custom';
    const frequency = ['once', 'monthly', 'yearly', 'interval'].includes(input?.rule?.frequency) ? input.rule.frequency : 'once';
    const anchorDate = input?.rule?.anchorDate ?? reminderStore.todayInTimezone(timezone);
    if (!validDateOnly(anchorDate)) throw new Error('周期起始日期不正确');
    const interval = Math.min(Math.max(Number(input?.rule?.interval || 1), 1), 120);
    const advancePolicy = input?.rule?.advancePolicy === 'completion' ? 'completion' : 'calendar';
    let rule: reminderStore.RecurrenceRule;
    if (frequency === 'monthly') {
      const dayOfMonth = Math.min(Math.max(Number(input?.rule?.dayOfMonth || Number(anchorDate.slice(8, 10))), 1), 31);
      rule = { frequency, anchorDate, dayOfMonth, interval, advancePolicy };
    } else if (frequency === 'yearly') {
      const month = Math.min(Math.max(Number(input?.rule?.month || Number(anchorDate.slice(5, 7))), 1), 12);
      const dayOfMonth = Math.min(Math.max(Number(input?.rule?.dayOfMonth || Number(anchorDate.slice(8, 10))), 1), 31);
      rule = { frequency, anchorDate, month, dayOfMonth, interval, advancePolicy };
    } else if (frequency === 'interval') {
      const unit = ['day', 'month', 'year'].includes(input?.rule?.unit) ? input.rule.unit : 'day';
      rule = { frequency, anchorDate, unit, interval, advancePolicy };
    } else {
      rule = { frequency: 'once', anchorDate, advancePolicy: 'calendar' };
    }
    const reminderOffsets = normaliseReminderOffsets(input?.reminderOffsets, 365, [7, 1]);
    return {
      templateKey,
      rule,
      reminderOffsets,
      reminderTime: /^([01]\d|2[0-3]):[0-5]\d$/.test(input?.reminderTime) ? input.reminderTime : reminderStore.DEFAULT_CYCLE_REMINDER_TIME,
      actionGuide: String(input?.actionGuide || '完成本周期事务并登记证明').trim(),
      priority: ['high', 'medium', 'low'].includes(input?.priority) ? input.priority : 'medium',
    };
  }

  const intervalDays = Number(input?.intervalDays || 180);
  if (!validDateOnly(input?.lastOperationDate) || intervalDays < 1 || intervalDays > 3650) {
    throw new Error('SIM 卡周期和上次有效操作日期不正确');
  }
  return {
    provider: String(input?.provider || '').trim(),
    numberMasked: String(input?.numberMasked || '').trim(),
    region: String(input?.region || '').trim(),
    intervalDays,
    lastOperationDate: input.lastOperationDate,
    actionGuide: String(input?.actionGuide || '完成一次充值、消费、短信、通话或流量操作').trim(),
    reminderOffsets: normaliseReminderOffsets(input?.reminderOffsets, 180, [30, 15, 7, 1, 0]),
    reminderTime: /^([01]\d|2[0-3]):[0-5]\d$/.test(input?.reminderTime) ? input.reminderTime : reminderStore.DEFAULT_CYCLE_REMINDER_TIME,
    priority: ['high', 'medium', 'low'].includes(input?.priority) ? input.priority : 'medium',
  };
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function checkInteger(value: unknown, max: number) {
  if (value === undefined) return;
  const number = typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value) : value;
  if (typeof number !== 'number' || !Number.isInteger(number) || number < 1 || number > max) {
    throw new Error(`周期数值应为 1 到 ${max} 之间的整数`);
  }
}

// Validate fields actually provided by manual clients before applying defaults.
// Missing PATCH fields inherit the stored value. Invalid values must not turn
// into null, today's date or a different recurrence on serialization.
export function checkReminderConfig(type: reminderStore.ReminderTaskType, input: unknown) {
  if (!object(input)) throw new Error('周期设置格式不正确');
  if (type === 'sim') checkInteger(input.intervalDays, 3650);
  if (type === 'credit_card') {
    checkInteger(input.paymentDay, 31);
    checkInteger(input.statementDay, 31);
    if (input.paymentDay === undefined || input.statementDay === undefined) throw new Error('请填写账单日和还款日');
  }
  if (type !== 'generic' || input.rule === undefined) return;
  const rule = input.rule;
  if (!object(rule)) throw new Error('周期规则格式不正确');
  if (rule.anchorDate !== undefined && !validDateOnly(rule.anchorDate)) throw new Error('周期起始日期不正确');
  const invalid = (field: unknown, choices: string[]) =>
    field !== undefined && (typeof field !== 'string' || !choices.includes(field));
  if (invalid(rule.frequency, ['once', 'monthly', 'yearly', 'interval']) ||
      invalid(rule.unit, ['day', 'month', 'year']) || invalid(rule.advancePolicy, ['calendar', 'completion'])) {
    throw new Error('请核对周期规则和推进依据');
  }
  checkInteger(rule.interval, 120);
  checkInteger(rule.month, 12);
  checkInteger(rule.dayOfMonth, 31);
}

export function checkReminderRevision(task: reminderStore.ReminderTask, cycle: reminderStore.ReminderCycle, input: unknown) {
  if (!object(input)) throw new Error('周期请求格式不正确');
  const current = reminderStore.reminderRevision(task, cycle);
  for (const field of ['expectedRevision', 'revision']) {
    if (Object.hasOwn(input, field) && input[field] !== current) throw new reminderStore.ReminderChanged();
  }
}

export function normaliseReminderPatch(task: reminderStore.ReminderTask, input: unknown): reminderStore.ReminderUpdates {
  if (!object(input)) throw new Error('周期请求格式不正确');
  if (input.type !== undefined && input.type !== task.type) throw new Error('不能更改周期事务类型');
  const updates: reminderStore.ReminderUpdates = {};
  if (input.name !== undefined) updates.name = String(input.name);
  if (input.enabled !== undefined) {
    if (typeof input.enabled !== 'boolean' && input.enabled !== 1 && input.enabled !== 0) throw new Error('请核对启用状态');
    updates.enabled = !!input.enabled;
  }
  if (input.timezone !== undefined && input.timezone !== task.timezone) {
    updates.timezone = reminderStore.DEFAULT_CYCLE_REMINDER_TIMEZONE;
  }
  if (input.config !== undefined) {
    if (!object(input.config)) throw new Error('周期设置格式不正确');
    const next = { ...task.config, ...input.config };
    if (task.type === 'generic') {
      const rule = (task.config as reminderStore.GenericReminderConfig).rule;
      const change = input.config.rule;
      if (change !== undefined && !object(change)) throw new Error('周期规则格式不正确');
      checkReminderConfig(task.type, input.config);
      const base = change?.frequency !== undefined && change.frequency !== rule.frequency ? { anchorDate: rule.anchorDate } : rule;
      updates.config = normaliseReminderConfig(task.type, { ...next, rule: { ...base, ...change } }, updates.timezone ?? task.timezone);
    } else {
      checkReminderConfig(task.type, next);
      updates.config = normaliseReminderConfig(task.type, next, updates.timezone ?? task.timezone);
    }
  }
  // Returning to the original anchor must be an explicit edit of this period.
  if (input.currentDueDate !== undefined) {
    if (!Object.hasOwn(input, 'expectedRevision')) throw new reminderStore.ReminderChanged();
    if (!validDateOnly(input.currentDueDate)) throw new Error('请核对本期到期日');
    updates.currentDueDate = input.currentDueDate;
  }
  return updates;
}
