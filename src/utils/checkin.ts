export const CHECKIN_FIELDS = ['done', 'number', 'choice', 'note', 'photo'] as const;
export type CheckinField = typeof CHECKIN_FIELDS[number];
export type CheckinStatus = 'active' | 'paused' | 'archived';
export type CheckinOutcome = 'completed' | 'incomplete' | 'offTarget';

export interface CheckinConfig {
  name: string;
  description: string;
  category: string;
  icon: 'check' | 'meal' | 'measure' | 'care' | 'medicine';
  status: CheckinStatus;
  weekdays: number[];
  times: string[];
  windowMinutes: number;
  fields: CheckinField[];
  required: CheckinField[];
  unit: string;
  options: string[];
  multi: boolean;
}
export interface CheckinRevision {
  id: string;
  projectId: string;
  effectiveAt: string;
  timezone: string;
  config: CheckinConfig;
}
export interface CheckinProject extends CheckinRevision {
  createdAt: string;
}
export interface CheckinValues {
  outcome: CheckinOutcome;
  numberValue: number | null;
  choices: string[];
  note: string;
  photoIds: string[];
}
export interface CheckinRecord extends CheckinValues {
  id: string;
  projectId: string | null;
  revisionId: string | null;
  instanceId: string | null;
  day: string;
  plannedAt: string | null;
  actualAt: string;
  submittedAt: string;
  updatedAt: string;
  version: number;
}
export interface CheckinEntry {
  instanceId: string;
  projectId: string;
  day: string;
  startsAt: string;
  opensAt: string;
  endsAt: string;
  config: CheckinConfig;
  state: 'upcoming' | 'open' | 'missed' | 'recorded';
  record?: CheckinRecord;
}
export interface CheckinDay {
  day: string;
  today: string;
  oldest: string;
  timezone: string;
  instances: CheckinEntry[];
  adHoc: Array<{ record: CheckinRecord; config: CheckinConfig }>;
}

export function isOpenCheckinForHome(item: CheckinEntry, now: number) {
  return item.state === 'open' && !item.record
    && Date.parse(item.opensAt) <= now && now < Date.parse(item.endsAt);
}

export function formatCheckinHomeSubtitle({ startsAt, config }: Pick<CheckinEntry, 'startsAt' | 'config'>, timezone: string) {
  const clock = new Intl.DateTimeFormat('zh-CN', { timeZone: timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const time = clock.format(Date.parse(startsAt));
  const [hour, minute] = time.split(':').map(Number);
  const total = hour * 60 + minute;
  const category = config.category.trim();
  const name = config.name.trim();
  let detail: string;
  if (config.icon === 'meal' || /饮食|用餐|进餐|膳食|三餐|餐食/.test(category + ' ' + name)) {
    detail = total < 300 ? '夜宵' : total < 630 ? '早餐' : total < 900 ? '午餐'
      : total < 1020 ? '加餐' : total < 1260 ? '晚餐' : '夜宵';
  } else if (config.icon === 'care') {
    const activity = /刷牙|洗漱/.test(name) ? '洗漱' : '护理';
    detail = hour < 12 ? '早间' + activity : hour >= 18 ? '晚间' + activity : '日间护理';
  } else if (config.icon === 'medicine') {
    detail = hour < 12 ? '早间用药' : hour >= 18 ? '晚间用药' : '午间用药';
  } else if (category && category.toLowerCase() !== name.toLowerCase()) {
    detail = category;
  } else {
    const description = Array.from(config.description.trim().split(/\r?\n/, 1)[0].trim());
    detail = description.length > 24 ? description.slice(0, 24).join('') + '…' : description.join('');
  }
  return detail ? time + ' · ' + detail : time;
}

export const CHECKIN_NOTE_LIMIT = 4000;

const everyday = [0, 1, 2, 3, 4, 5, 6];
export const CHECKIN_DEFAULT: CheckinConfig = {
  name: '', description: '', category: '', icon: 'check', status: 'active',
  weekdays: everyday, times: ['08:00'], windowMinutes: 720, fields: ['done'], required: ['done'],
  unit: '', options: [], multi: false,
};
export const CHECKIN_TEMPLATES: Array<Partial<CheckinConfig> & Pick<CheckinConfig, 'name' | 'icon'>> = [
  { name: '饮食记录', category: '饮食', icon: 'meal', times: ['08:00', '12:00', '18:30'], fields: ['choice', 'note', 'photo'], required: ['choice'], multi: true, options: ['主食', '蔬菜', '蛋白质', '饮品', '零食'] },
  { name: '每日体重', category: '身体记录', icon: 'measure', times: ['07:30'], fields: ['number', 'note'], required: ['number'], unit: 'kg' },
  { name: '每周腰围', category: '身体记录', icon: 'measure', weekdays: [0], fields: ['number'], required: ['number'], unit: 'cm' },
  { name: '早晚刷牙', category: '个人护理', icon: 'care', times: ['07:30', '22:00'] },
  { name: '用药记录', category: '用药', icon: 'medicine', times: ['21:00'], fields: ['done', 'note'] },
];
export const CHECKIN_OUTCOME_LABELS: Record<CheckinOutcome, string> = { completed: '已完成', incomplete: '未完成', offTarget: '未达标' };
export function checkinRecordSummary(record: CheckinRecord, unit = '') {
  const number = record.numberValue === null ? '' : [String(record.numberValue), unit].filter(Boolean).join(' ');
  return [number, record.choices.join('、'), record.note,
    record.photoIds.length ? record.photoIds.length + ' 张图片' : ''].filter(Boolean).join(' · ');
}

export function isSimpleCheckin(config: CheckinConfig) {
  return config.fields.length === 1 && config.fields[0] === 'done';
}

export interface CheckinDayStats {
  day: string;
  scheduled: number;
  planned: number;
  completed: number;
  missed: number;
  incomplete: number;
  offTarget: number;
  adHoc: number;
}
export interface CheckinTrack extends CheckinStreak {
  projectId: string;
  name: string;
  days: CheckinDayStats[];
  planned: number;
  completed: number;
  trend?: { unit: string; points: Array<{ day: string; value: number }> };
}
export interface CheckinStreak {
  currentStreak: number;
  longestStreak: number;
}
export interface CheckinMonth extends CheckinStreak {
  month: string;
  currentMonth: string;
  planned: number;
  completed: number;
  perfectDays: number;
  adHoc: number;
  totalRecords: number;
  days: CheckinDayStats[];
  tracks: CheckinTrack[];
  choices?: { records: number; options: Array<{ label: string; count: number }> };
}
export function isPerfectCheckinDay(day: CheckinDayStats) {
  return day.scheduled > 0 && day.completed === day.scheduled;
}
