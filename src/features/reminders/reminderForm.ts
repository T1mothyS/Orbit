import { dateInZone } from '../../utils/schedule-time';
import { DEFAULT_CYCLE_REMINDER_TIMEZONE, type CreditCardConfig, type GenericReminderConfig,
  type ReminderTask, type ReminderTaskType, type SimConfig } from '../../reminder-types';

export interface FormState {
  type: ReminderTaskType;
  name: string;
  statementDay: string;
  paymentDay: string;
  paymentMonthOffset: string;
  provider: string;
  numberMasked: string;
  region: string;
  intervalDays: string;
  lastOperationDate: string;
  actionGuide: string;
  templateKey: GenericReminderConfig['templateKey'];
  frequency: 'once' | 'monthly' | 'yearly' | 'interval';
  anchorDate: string;
  dayOfMonth: string;
  month: string;
  ruleInterval: string;
  intervalUnit: 'day' | 'month' | 'year';
  advancePolicy: 'calendar' | 'completion';
  reminderOffsets: string;
  reminderTime: string;
  priority: 'high' | 'medium' | 'low';
}

export function cycleDay(zone: string = DEFAULT_CYCLE_REMINDER_TIMEZONE, now = new Date()): string {
  try {
    return dateInZone(now, zone);
  } catch {
    // An unsupported time zone must not silently select the device's day.
    return '';
  }
}

export const initialForm = (day = cycleDay()): FormState => ({
  type: 'credit_card',
  name: '',
  statementDay: '22',
  paymentDay: '20',
  paymentMonthOffset: '1',
  provider: '',
  numberMasked: '',
  region: '',
  intervalDays: '180',
  lastOperationDate: day,
  actionGuide: '',
  templateKey: 'custom',
  frequency: 'once',
  anchorDate: day,
  dayOfMonth: '1',
  month: '1',
  ruleInterval: '1',
  intervalUnit: 'day',
  advancePolicy: 'calendar',
  reminderOffsets: '7,1',
  reminderTime: '12:00',
  priority: 'medium',
});

export const templates: Array<{ key: GenericReminderConfig['templateKey']; name: string }> = [
  { key: 'subscription', name: '订阅续费' },
  { key: 'insurance', name: '保险' },
  { key: 'document', name: '证件' },
  { key: 'membership', name: '会员' },
  { key: 'rent', name: '房租' },
  { key: 'utilities', name: '水电账单' },
  { key: 'vehicle_inspection', name: '车辆年检' },
  { key: 'custom', name: '自定义事务' },
];

export function configToForm(task: ReminderTask): FormState {
  const defaults = initialForm(cycleDay(task.timezone));
  if (task.type === 'credit_card') {
    const config = task.config as CreditCardConfig;
    return {
      ...defaults,
      type: 'credit_card',
      name: task.name,
      statementDay: String(config.statementDay),
      paymentDay: String(config.paymentDay),
      paymentMonthOffset: String(config.paymentMonthOffset),
      reminderOffsets: (config.reminderOffsets || [15, 7, 1, 0]).join(','),
      reminderTime: config.reminderTime || '12:00',
      priority: config.priority || 'high',
    };
  }
  if (task.type === 'sim') {
    const config = task.config as SimConfig;
    return {
      ...defaults,
      type: 'sim',
      name: task.name,
      provider: config.provider ?? '',
      numberMasked: config.numberMasked ?? '',
      region: config.region ?? '',
      intervalDays: String(config.intervalDays),
      lastOperationDate: config.lastOperationDate,
      actionGuide: config.actionGuide ?? '',
      reminderOffsets: (config.reminderOffsets || [30, 15, 7, 1, 0]).join(','),
      reminderTime: config.reminderTime || '12:00',
      priority: config.priority || 'medium',
    };
  }
  const config = task.config as GenericReminderConfig;
  const rule = config.rule;
  return {
    ...defaults,
    type: 'generic',
    name: task.name,
    templateKey: config.templateKey ?? 'custom',
    frequency: rule.frequency,
    anchorDate: task.currentCycle?.dueDate || rule.anchorDate,
    dayOfMonth: 'dayOfMonth' in rule ? String(rule.dayOfMonth) : rule.anchorDate.slice(8, 10),
    month: 'month' in rule ? String(rule.month) : rule.anchorDate.slice(5, 7),
    ruleInterval: 'interval' in rule ? String(rule.interval) : '1',
    intervalUnit: 'unit' in rule ? rule.unit : 'day',
    advancePolicy: rule.advancePolicy ?? 'calendar',
    reminderOffsets: (config.reminderOffsets ?? [7, 1]).join(','),
    reminderTime: config.reminderTime || '12:00',
    priority: config.priority ?? 'medium',
    actionGuide: config.actionGuide ?? '',
  };
}

// A summary from an older server can be useful in the list but lack the fields
// needed to save an edit. Do not turn absent amounts or dates into new values.
export function editableTask(task: ReminderTask) {
  const config = task.config;
  if (task.type === 'generic') return 'rule' in config && !!config.rule;
  if (task.type === 'credit_card') return 'statementDay' in config && 'paymentDay' in config && 'paymentMonthOffset' in config;
  return 'lastOperationDate' in config && 'intervalDays' in config;
}

export function openPeriod(task: ReminderTask) {
  const status = task.currentCycle?.status;
  return status === 'pending' || status === 'expired';
}

export const maxOffset = { credit_card: 60, sim: 180, generic: 365 } as const;

export function reminderOffsets(form: Pick<FormState, 'type' | 'reminderOffsets'>) {
  const values = form.reminderOffsets.split(/[,，\s]+/).filter(Boolean);
  if (values.some(value => !/^\d+$/.test(value) || Number(value) > maxOffset[form.type])) return null;
  return [...new Set(values.map(Number))];
}

function recurrence(form: FormState, anchorDate: string): GenericReminderConfig['rule'] {
  const frequency = form.frequency;
  if (frequency === 'once') return { frequency, anchorDate, advancePolicy: 'calendar' };
  const common = { anchorDate, interval: Number(form.ruleInterval), advancePolicy: form.advancePolicy };
  if (frequency === 'interval') return { ...common, frequency, unit: form.intervalUnit };
  const dayOfMonth = Number(form.dayOfMonth);
  if (frequency === 'monthly') return { ...common, frequency, dayOfMonth };
  return { ...common, frequency, month: Number(form.month), dayOfMonth };
}

export function reminderChanges(form: FormState, previous: ReminderTask | null) {
  const offsets = reminderOffsets(form);
  if (!offsets) throw new Error('请核对提前提醒天数。');
  const common = { reminderOffsets: offsets, reminderTime: form.reminderTime, priority: form.priority };
  const { type } = form;
  const name = form.name.trim();
  if (type === 'credit_card') {
    const config: CreditCardConfig = {
      ...common, statementDay: Number(form.statementDay), paymentDay: Number(form.paymentDay),
      paymentMonthOffset: form.paymentMonthOffset === '1' ? 1 : 0,
    };
    return { type, name, config };
  }
  const actionGuide = form.actionGuide.trim();
  if (type === 'sim') {
    const config: SimConfig = {
      ...common, actionGuide, provider: form.provider.trim(), numberMasked: form.numberMasked.trim(),
      region: form.region.trim(), intervalDays: Number(form.intervalDays), lastOperationDate: form.lastOperationDate,
    };
    return { type, name, config };
  }
  const moved = previous?.currentCycle && openPeriod(previous) && form.anchorDate !== previous.currentCycle.dueDate;
  // The displayed date can be many periods after the original rule anchor.
  // An unrelated edit must leave that anchor alone, including on a closed period.
  const anchor = previous?.currentCycle && !moved && 'rule' in previous.config
    ? previous.config.rule.anchorDate : form.anchorDate;
  const config: GenericReminderConfig = {
    ...common, actionGuide, templateKey: form.templateKey, rule: recurrence(form, anchor),
  };
  return { type, name, config, ...(moved && previous.revision ? { currentDueDate: form.anchorDate } : {}) };
}
