import { createHash, randomUUID } from 'node:crypto';
import { queryAll, queryOne, run } from './database/connection.js';
import { getReminder } from './database/queries/preferences.js';
import { isValidDateKey } from './date-key.js';
import { addDateDays, dateInZone } from './orbit-time.js';
import { parseScheduleStart, timePartsInTimezone } from './schedule-time.js';
import { withPersistenceTransaction } from './persistence.js';
import { checkinPhoto } from './checkin-photos.js';
import {
  CHECKIN_DEFAULT, CHECKIN_FIELDS, CHECKIN_NOTE_LIMIT, type CheckinConfig, type CheckinDay, type CheckinEntry, type CheckinField,
  type CheckinProject, type CheckinRecord, type CheckinRevision, type CheckinValues,
} from '../src/utils/checkin.js';

type Row = {
  id: string; project_id: string; revision_id: string; instance_id: string | null; day: string;
  planned_at: string | null; actual_at: string; submitted_at: string; updated_at: string; version: number;
  outcome: CheckinRecord['outcome']; number_value: number | null; choices_json: string; note: string; photos_json: string;
};
type RevisionRow = { id: string; project_id: string; effective_at: string; timezone: string; config_json: string };
type ProjectRow = { id: string; created_at: string };

const Uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const halfWindowMs = 12 * 60 * 60_000;
const Clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const statuses = ['active', 'paused', 'archived'];
const icons = ['check', 'meal', 'measure', 'care', 'medicine'];

export class CheckinError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}
function invalid(message: string): never { throw new CheckinError(message); }
function object(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('打卡内容格式无效');
  return value as Record<string, unknown>;
}
function boundedText(value: unknown, max: number, label: string) {
  if (value === undefined) return '';
  if (typeof value !== 'string' || value.length > max || value.includes('\0')) invalid(label + '格式无效');
  return value.trim();
}
function strings(value: unknown, max: number, label: string) {
  if (!Array.isArray(value) || value.length > max || !value.every(v => typeof v === 'string') || new Set(value).size !== value.length) invalid(label + '格式无效');
  return value as string[];
}
function recordChoices(value: unknown, max: number) {
  if (!Array.isArray(value)) invalid('选择格式无效');
  const choices = [...new Set(value.map(choice => {
    if (typeof choice !== 'string') invalid('选择格式无效');
    const label = boundedText(choice.trim(), 60, '选择');
    if (!label) invalid('选项不能为空');
    return label;
  }))];
  if (choices.length > max) invalid('最多选择 ' + max + ' 项');
  return choices;
}
export function parseCheckinConfig(input: unknown): CheckinConfig {
  const data = object(input);
  const name = boundedText(data.name, 80, '名称');
  const times = strings(data.times, 8, '打卡时段').sort();
  const weekdays = data.weekdays as number[];
  const fields = strings(data.fields, 5, '记录字段') as CheckinField[];
  const required = strings(data.required, 5, '必填字段') as CheckinField[];
  const options = strings(data.options ?? [], 24, '选项').map(value => boundedText(value, 60, '选项'));
  if (!name || !times.length || times.some(time => !Clock.test(time))) invalid('请输入名称和有效打卡时段');
  if (!Array.isArray(weekdays) || !weekdays.length || weekdays.length > 7 || !weekdays.every(day => Number.isInteger(day) && day >= 0 && day < 7) || new Set(weekdays).size !== weekdays.length) invalid('请选择有效星期');
  if (!fields.length || fields.some(field => !CHECKIN_FIELDS.includes(field)) || required.some(field => !fields.includes(field))) invalid('请选择至少一个记录字段并核对必填项');
  if (fields.includes('choice') && (!options.length || options.some(option => !option) || new Set(options).size !== options.length)) invalid('请添加不重复的选项');
  if (!statuses.includes(data.status as string) || !icons.includes(data.icon as string)) invalid('项目状态或图标无效');
  if (typeof data.multi !== 'boolean') invalid('请选择单选或多选');
  return {
    name, description: boundedText(data.description, 300, '说明'), category: boundedText(data.category, 40, '分类'),
    icon: data.icon as CheckinConfig['icon'], status: data.status as CheckinConfig['status'],
    times, weekdays: [...weekdays].sort(), windowMinutes: 720, fields, required, options: fields.includes('choice') ? options : [],
    unit: fields.includes('number') ? boundedText(data.unit, 20, '单位') : '', multi: fields.includes('choice') && data.multi,
  };
}
export function checkinTimezone(userId: string) {
  const zone = getReminder(userId)?.timezone || process.env.APP_TIMEZONE || 'Asia/Shanghai';
  try { new Intl.DateTimeFormat('en', { timeZone: zone }); return zone; }
  catch { return 'Asia/Shanghai'; }
}
function revisionView(row: RevisionRow): CheckinRevision {
  return { id: row.id, projectId: row.project_id, effectiveAt: row.effective_at, timezone: row.timezone, config: { ...JSON.parse(row.config_json), windowMinutes: 720 } };
}
function revisions(userId: string, projectId?: string) {
  const filter = projectId ? ' AND project_id=?' : '';
  return queryAll<RevisionRow>('SELECT * FROM checkin_revisions WHERE user_id=?' + filter + ' ORDER BY effective_at,id',
    projectId ? [userId, projectId] : [userId]).map(revisionView);
}
function recordView(row: Row): CheckinRecord {
  return {
    id: row.id, projectId: row.project_id || null, revisionId: row.revision_id || null, instanceId: row.instance_id, day: row.day,
    plannedAt: row.planned_at, actualAt: row.actual_at, submittedAt: row.submitted_at, updatedAt: row.updated_at,
    version: row.version, outcome: row.outcome, numberValue: row.number_value, choices: JSON.parse(row.choices_json),
    note: row.note, photoIds: JSON.parse(row.photos_json),
  };
}

export function listCheckinProjects(userId: string): CheckinProject[] {
  const current = new Map(revisions(userId).map(revision => [revision.projectId, revision]));
  return queryAll<ProjectRow>('SELECT id, created_at FROM checkin_projects WHERE user_id=? ORDER BY created_at,id', [userId])
    .flatMap(row => { const revision = current.get(row.id); return revision ? [{ ...revision, createdAt: row.created_at }] : []; });
}
function localInstant(day: string, time: string, timezone: string): Date | null {
  const at = parseScheduleStart(day + 'T' + time, timezone);
  if (!at) return null;
  const local = timePartsInTimezone(at, timezone);
  const clock = [local.hour, local.minute].map(value => String(value).padStart(2, '0')).join(':');
  const date = [String(local.year).padStart(4, '0'), ...[local.month, local.day].map(value => String(value).padStart(2, '0'))].join('-');
  return clock === time && date === day ? at : null;
}
export function writeCheckinProject(userId: string, input: unknown, projectId?: string, now = new Date()): CheckinProject {
  const config = parseCheckinConfig(input);
  const timezone = checkinTimezone(userId);
  return withPersistenceTransaction(() => {
    const existing = projectId && queryOne<ProjectRow>('SELECT id,created_at FROM checkin_projects WHERE user_id=? AND id=?', [userId, projectId]);
    if (projectId && !existing) throw new CheckinError('找不到这个打卡项目', 404);
    const id = projectId ?? randomUUID(), createdAt = existing ? existing.created_at : now.toISOString();
    const previous = existing ? revisions(userId, id).at(-1) : undefined;
    if (previous && (input as Record<string, unknown>).revisionId !== previous.id) throw new CheckinError('项目刚刚更新，请刷新后重试', 409);
    if (previous?.config.status === 'archived' && (config.status !== 'active' ||
      JSON.stringify({ ...previous.config, status: 'active' }) !== JSON.stringify(config))) invalid('请先恢复归档项目，再修改规则');
    if ((!previous || previous.config.status === 'archived') && config.status !== 'archived' &&
      listCheckinProjects(userId).filter(project => project.config.status !== 'archived').length >= 80) invalid('最多保留 80 个未归档项目');
    if (previous && previous.timezone === timezone && JSON.stringify(previous.config) === JSON.stringify(config)) return { ...previous, createdAt };
    const effectiveAt = previous ? new Date(Math.max(+now, Date.parse(previous.effectiveAt) + 1)).toISOString()
      : (localInstant(dateInZone(now, timezone), '00:00', timezone) || now).toISOString();
    const revision = { id: randomUUID(), projectId: id, effectiveAt, timezone, config };
    if (!existing) run('INSERT INTO checkin_projects(id,user_id,created_at) VALUES(?,?,?)', [id, userId, createdAt]);
    run('INSERT INTO checkin_revisions(id,user_id,project_id,effective_at,timezone,config_json) VALUES(?,?,?,?,?,?)',
      [revision.id, userId, id, effectiveAt, timezone, JSON.stringify(config)]);
    return { ...revision, createdAt };
  });
}

export function updateCheckinTimezone(userId: string, now: Date) {
  const timezone = checkinTimezone(userId);
  for (const project of listCheckinProjects(userId)) {
    if (project.config.status !== 'archived' && project.timezone !== timezone) {
      writeCheckinProject(userId, { ...project.config, revisionId: project.id }, project.projectId, now);
    }
  }
}

export function checkinInstanceId(revisionId: string, day: string, time: string) {
  return revisionId + '.' + day + '.' + time.replace(':', '');
}
function instance(revision: CheckinRevision, next: CheckinRevision | undefined, day: string, time: string, now: Date): CheckinEntry | null {
  if (revision.config.status !== 'active' || !revision.config.times.includes(time) ||
    !revision.config.weekdays.includes(new Date(day + 'T12:00:00Z').getUTCDay())) return null;
  const start = localInstant(day, time, revision.timezone);
  if (!start) return null;
  const startsAt = start.toISOString();
  if (startsAt < revision.effectiveAt || next && startsAt >= next.effectiveAt) return null;
  const opens = new Date(+start - halfWindowMs), end = new Date(+start + halfWindowMs);
  return {
    instanceId: checkinInstanceId(revision.id, day, time), projectId: revision.projectId, day, startsAt,
    opensAt: opens.toISOString(), endsAt: end.toISOString(), config: revision.config, state: now < opens ? 'upcoming' : now < end ? 'open' : 'missed',
  };
}

export function readCheckinRange(userId: string, from: string, to: string, now: Date, projectId?: string) {
  const all = revisions(userId, projectId);
  const byProject = new Map<string, CheckinRevision[]>();
  for (const revision of all) {
    if (!byProject.has(revision.projectId)) byProject.set(revision.projectId, []);
    byProject.get(revision.projectId)!.push(revision);
  }
  const filter = projectId ? ' AND project_id=?' : '';
  const records = queryAll<Row>('SELECT * FROM checkin_records WHERE user_id=? AND day BETWEEN ? AND ?' + filter + ' ORDER BY actual_at,id',
    projectId ? [userId, from, to, projectId] : [userId, from, to]).map(recordView);
  const planned = new Map(records.flatMap(record => record.instanceId ? [[record.instanceId, record] as const] : []));
  const recordedSlots = new Set(records.flatMap(record => record.plannedAt ? [record.projectId + ':' + record.plannedAt] : []));
  const rendered = new Set<string>();
  const instances: CheckinEntry[] = [];
  for (const versions of byProject.values()) {
    versions.forEach((revision, index) => {
      if (revision.config.status !== 'active') return;
      const next = versions[index + 1];
      const first = dateInZone(new Date(revision.effectiveAt), revision.timezone);
      const last = next ? dateInZone(new Date(next.effectiveAt), revision.timezone) : to;
      for (let day = first > from ? first : from; day <= to && day <= last; day = addDateDays(day, 1)) {
        for (const time of revision.config.times) {
          const item = instance(revision, next, day, time, now);
          if (!item) continue;
          const record = planned.get(item.instanceId);
          if (record) { instances.push({ ...item, state: 'recorded', record }); rendered.add(record.id); }
          else if (!recordedSlots.has(item.projectId + ':' + item.startsAt)) instances.push(item);
        }
      }
    });
  }
  const definitions = new Map(all.map(item => [item.id, item.config]));
  const byRevision = new Map(all.map(item => [item.id, item]));
  for (const record of planned.values()) {
    if (rendered.has(record.id)) continue;
    const revision = byRevision.get(record.revisionId ?? '');
    const clock = record.instanceId!.slice(-4);
    const item = revision && instance(revision, undefined, record.day, clock.slice(0, 2) + ':' + clock.slice(2), now);
    if (item) instances.push({ ...item, state: 'recorded', record });
  }
  return { instances: instances.sort((a, b) => a.startsAt.localeCompare(b.startsAt)), records, definitions };
}

export function readCheckinDay(userId: string, day?: string, now = new Date()): CheckinDay {
  const timezone = checkinTimezone(userId), today = dateInZone(now, timezone);
  const anchor = day ?? today;
  if (!isValidDateKey(anchor) || anchor > today) invalid('请选择有效日期');
  const previous = addDateDays(anchor, -1);
  const stamp = now.toISOString();
  const view = readCheckinRange(userId, previous, anchor === today ? addDateDays(anchor, 1) : anchor, now);
  const currentProjects = new Map(listCheckinProjects(userId).map(project => [project.projectId, project.config]));
  const boundary = localInstant(anchor, '00:00', timezone)?.toISOString();
  return {
    day: anchor, today, oldest: addDateDays(today, -6), timezone,
    instances: view.instances.filter(item => item.day === anchor || anchor === today && (
      item.day === previous && (item.state === 'open' || item.record && boundary && item.endsAt > boundary) ||
      item.day > today && stamp >= item.opensAt && stamp < item.endsAt)),
    adHoc: view.records.filter(record => !record.instanceId && record.day === anchor).map(record => ({ record, config: (record.revisionId ? view.definitions.get(record.revisionId) :
      record.projectId ? currentProjects.get(record.projectId) : undefined) ?? { ...CHECKIN_DEFAULT, name: '自由记', fields: ['note'] } })),
  };
}

function parseValues(input: Record<string, unknown>, config: CheckinConfig): CheckinValues {
  const outcome = input.outcome as CheckinValues['outcome'];
  if (!['completed', 'incomplete', 'offTarget'].includes(outcome)) invalid('请选择记录结果');
  const numberValue = input.numberValue ?? null;
  if (numberValue !== null && (typeof numberValue !== 'number' || !Number.isFinite(numberValue) || Math.abs(numberValue) > 1e9)) invalid('请输入有效数值');
  const choices = recordChoices(input.choices ?? [], config.multi ? 24 : 1);
  const note = boundedText(input.note, 4000, '备注');
  const photoIds = strings(input.photoIds ?? [], 3, '图片');
  if (photoIds.some(id => !Uuid.test(id))) invalid('图片无效');
  const data = { done: true, number: numberValue !== null, choice: choices.length > 0, note: !!note, photo: photoIds.length > 0 };
  if (CHECKIN_FIELDS.some(field => field !== 'done' && !(field === 'note' && outcome === 'incomplete') &&
    data[field] && !config.fields.includes(field))) invalid('该项目未配置这项记录字段');
  if (outcome === 'completed' && config.required.some(field => !data[field])) invalid('请填写必填内容');
  return { outcome, numberValue: numberValue as number | null, choices, note, photoIds };
}
function recordColumns(value: CheckinValues) {
  return [value.outcome, value.numberValue, JSON.stringify(value.choices), value.note, JSON.stringify(value.photoIds)];
}
function insertRecord(userId: string, record: CheckinRecord) {
  run(`INSERT INTO checkin_records(id,user_id,project_id,revision_id,instance_id,day,planned_at,actual_at,submitted_at,updated_at,version,outcome,number_value,choices_json,note,photos_json)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [
    record.id, userId, record.projectId ?? '', record.revisionId ?? '', record.instanceId, record.day, record.plannedAt,
    record.actualAt, record.submittedAt, record.updatedAt, record.version, ...recordColumns(record),
  ]);
}

function quickNoteValues(input: Record<string, unknown>): CheckinValues {
  const note = boundedText(input.note, CHECKIN_NOTE_LIMIT, '随手记');
  if (!note || input.instanceId != null || input.rememberChoices ||
    input.outcome != null && input.outcome !== 'completed' || input.numberValue != null ||
    !Array.isArray(input.choices ?? []) || (input.choices as unknown[] | undefined)?.length ||
    !Array.isArray(input.photoIds ?? []) || (input.photoIds as unknown[] | undefined)?.length) invalid('请输入有效的随手记正文');
  return { outcome: 'completed', note, choices: [], photoIds: [], numberValue: null };
}

function saveQuickNote(userId: string, data: Record<string, unknown>, existing: CheckinRecord | undefined, today: string, stamp: string) {
  if (data.actualAt != null) invalid('随手记使用提交时间');
  const values = quickNoteValues(data);
  const projectId = existing ? existing.projectId : data.projectId == null || data.projectId === '' ? null : data.projectId;
  if (projectId !== null && (typeof projectId !== 'string' || !Uuid.test(projectId))) invalid('请选择有效打卡项目');
  if (!existing && projectId) {
    const project = listCheckinProjects(userId).find(item => item.projectId === projectId);
    if (!project) throw new CheckinError('找不到这个打卡项目', 404);
    if (project.config.status !== 'active') invalid('项目目前未启用');
  }
  if (existing) {
    const record = { ...existing, ...values, updatedAt: stamp, version: existing.version + 1 };
    run('UPDATE checkin_records SET note=?,updated_at=?,version=? WHERE user_id=? AND id=?', [record.note, stamp, record.version, userId, record.id]);
    return { record, created: false };
  }
  const record: CheckinRecord = { ...values, id: randomUUID(), projectId, revisionId: null, instanceId: null,
    day: today, plannedAt: null, actualAt: stamp, submittedAt: stamp, updatedAt: stamp, version: 1 };
  insertRecord(userId, record);
  return { record, created: true };
}

export function saveCheckinRecord(userId: string, input: unknown, id?: string, now = new Date()): { record: CheckinRecord; created: boolean } {
  const data = object(input), timezone = checkinTimezone(userId), today = dateInZone(now, timezone);
  const oldest = addDateDays(today, -6), stamp = now.toISOString();
  return withPersistenceTransaction(() => {
    const existingRow = id && queryOne<Row>('SELECT * FROM checkin_records WHERE user_id=? AND id=?', [userId, id]);
    if (id && !existingRow) throw new CheckinError('找不到这条打卡', 404);
    const existing = existingRow ? recordView(existingRow) : undefined;
    if (existing && data.version !== existing.version) throw new CheckinError('这条记录刚刚更新，请刷新后重试', 409);
    if (existing ? existing.revisionId === null : data.quickNote === true || (data.projectId == null || data.projectId === '') && data.instanceId == null) {
      return saveQuickNote(userId, data, existing, today, stamp);
    }
    const instanceId = existing ? existing.instanceId : data.instanceId == null ? null : String(data.instanceId);
    const projectId = existing?.projectId ?? String(data.projectId ?? '');
    if (!Uuid.test(projectId)) invalid('请选择有效打卡项目');
    if (!existing && instanceId) {
      const prior = queryOne<Row>('SELECT * FROM checkin_records WHERE user_id=? AND instance_id=?', [userId, instanceId]);
      if (prior?.project_id === projectId && prior.planned_at && +now < Date.parse(prior.planned_at) + halfWindowMs) return { record: recordView(prior), created: false };
    }
    const versions = revisions(userId, projectId);
    let revision = existing ? versions.find(row => row.id === existing.revisionId) : versions.at(-1);
    if (!revision) throw new CheckinError('找不到这个打卡项目', 404);
    let plan: CheckinEntry | null = null;
    if (instanceId) {
      const [revisionId, day, time, extra] = instanceId.split('.');
      if (extra !== undefined || !day || !isValidDateKey(day) || !/^\d{4}$/.test(time || '')) invalid('打卡时段无效');
      const index = versions.findIndex(value => value.id === revisionId);
      if (index === -1) throw new CheckinError('找不到这个打卡时段', 404);
      revision = versions[index];
      plan = instance(revision, existing ? undefined : versions[index + 1], day, time.slice(0, 2) + ':' + time.slice(2), now);
      if (!plan || plan.state === 'upcoming') invalid('该打卡时段尚未开放或已调整');
      if (plan.state === 'missed') throw new CheckinError('打卡已过期，记录已锁定', 409);
      if (!existing) {
        const prior = queryOne<Row>('SELECT * FROM checkin_records WHERE user_id=? AND project_id=? AND planned_at=?', [userId, projectId, plan.startsAt]);
        if (prior) return { record: recordView(prior), created: false };
      }
    } else if (!existing && revision.config.status !== 'active') invalid('项目目前未启用');
    const actualAtInput = data.actualAt ?? existing?.actualAt ?? stamp;
    if (typeof actualAtInput !== 'string' || actualAtInput.length > 32 || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})?$/.test(actualAtInput)) invalid('发生时间无效');
    const actualAt = parseScheduleStart(actualAtInput, timezone);
    if (!actualAt || actualAt > now || !isValidDateKey(actualAtInput.slice(0, 10))) invalid('请选择已发生的时间');
    if (!/(?:Z|[+-]\d{2}:\d{2})$/.test(actualAtInput) && !localInstant(actualAtInput.slice(0, 10), actualAtInput.slice(11, 16), timezone)) invalid('所选时刻在当前时区不存在');
    const actualStamp = actualAt.toISOString();
    const day = plan?.day ?? dateInZone(actualAt, timezone);
    if (day < oldest && plan?.state !== 'open' || existing && existing.day < oldest && plan?.state !== 'open') invalid('只能补录或修改最近七天的打卡');
    if (plan && actualStamp !== existing?.actualAt && (actualStamp < plan.opensAt || actualStamp >= plan.endsAt)) invalid('发生时间须在计划前后各 12 小时内');
    const content = parseValues(data, revision.config);
    if (data.rememberChoices !== undefined && typeof data.rememberChoices !== 'boolean') invalid('常用选项设置无效');
    try {
      for (const photoId of content.photoIds) checkinPhoto(userId, photoId);
    } catch {
      invalid('图片不可用，请重新添加');
    }
    if (data.rememberChoices) {
      const latest = versions.at(-1)!;
      if (latest.config.status !== 'active' || !latest.config.fields.includes('choice')) invalid('项目已调整，请取消加入常用选项后保存记录');
      const options = [...new Set([...latest.config.options, ...content.choices])];
      if (options.length > 24) invalid('常用选项最多 24 项，请移除旧选项或取消加入后保存');
      if (options.length !== latest.config.options.length) {
        writeCheckinProject(userId, { ...latest.config, options, revisionId: latest.id }, projectId, now);
      }
    }
    const record: CheckinRecord = {
      ...content, id: existing?.id ?? randomUUID(), projectId, revisionId: revision.id, instanceId, day,
      plannedAt: plan?.startsAt ?? null, actualAt: actualStamp, submittedAt: existing?.submittedAt ?? stamp,
      updatedAt: stamp, version: existing ? existing.version + 1 : 1,
    };
    if (existing) run(`UPDATE checkin_records SET day=?,actual_at=?,updated_at=?,version=?,outcome=?,number_value=?,choices_json=?,note=?,photos_json=?
      WHERE user_id=? AND id=?`, [day, actualStamp, stamp, record.version, ...recordColumns(record), userId, existing.id]);
    else insertRecord(userId, record);
    return { record, created: !existing };
  });
}

export function undoCheckinRecord(userId: string, id: string, now = new Date(), version?: number): void {
  withPersistenceTransaction(() => {
    const row = queryOne<Row>('SELECT * FROM checkin_records WHERE user_id=? AND id=?', [userId, id]);
    if (!row) throw new CheckinError('找不到这条打卡', 404);
    if (row.planned_at && +now >= Date.parse(row.planned_at) + halfWindowMs) throw new CheckinError('打卡已过期，记录已锁定', 409);
    if (version !== undefined && !row.revision_id) {
      if (version !== row.version) throw new CheckinError('这条记录刚刚更新，请刷新后重试', 409);
    } else if (row.version !== 1 || +now - Date.parse(row.submitted_at) > 60_000) throw new CheckinError('撤销已过期，请打开记录修改', 409);
    run('DELETE FROM checkin_records WHERE user_id=? AND id=?', [userId, id]);
  });
}

export interface CheckinBackup {
  projects: Array<{ id: string; createdAt: string }>;
  revisions: CheckinRevision[];
  records: CheckinRecord[];
}
export function exportCheckin(userId: string): CheckinBackup {
  return {
    projects: queryAll<ProjectRow>('SELECT id,created_at FROM checkin_projects WHERE user_id=? ORDER BY id', [userId])
      .map(row => ({ id: row.id, createdAt: row.created_at })),
    revisions: revisions(userId),
    records: queryAll<Row>('SELECT * FROM checkin_records WHERE user_id=? ORDER BY day,id', [userId]).map(recordView),
  };
}
function validInstant(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}
export function validateCheckinBackup(data: CheckinBackup): void {
  if (!data || !Array.isArray(data.projects) || !Array.isArray(data.revisions) || !Array.isArray(data.records)) invalid('备份缺少打卡内容');
  const projects = new Set<string>(), lookup = new Map<string, CheckinRevision>(), records = new Set<string>(), planned = new Set<string>();
  for (const row of data.projects) {
    if (!row || typeof row.id !== 'string' || !Uuid.test(row.id) || projects.has(row.id) || !validInstant(row.createdAt)) invalid('备份打卡项目无效');
    projects.add(row.id);
  }
  for (const row of data.revisions) {
    if (!row || typeof row.id !== 'string' || !Uuid.test(row.id) || lookup.has(row.id) || !projects.has(row.projectId) || !validInstant(row.effectiveAt) || typeof row.timezone !== 'string') invalid('备份打卡规则无效');
    try { new Intl.DateTimeFormat('en', { timeZone: row.timezone }); } catch { invalid('备份打卡时区无效'); }
    lookup.set(row.id, { ...row, config: parseCheckinConfig(row.config) });
  }
  if (new Set([...lookup.values()].map(row => row.projectId)).size !== projects.size) invalid('备份打卡项目缺少规则');
  for (const row of data.records) {
    if (!row || typeof row.id !== 'string' || !Uuid.test(row.id) || records.has(row.id) || !isValidDateKey(row.day)
      || !validInstant(row.actualAt) || !validInstant(row.submittedAt) || !validInstant(row.updatedAt) || row.actualAt > row.submittedAt && row.actualAt > row.updatedAt
      || row.updatedAt < row.submittedAt || !Number.isSafeInteger(row.version) || row.version < 1) invalid('备份打卡记录无效');
    records.add(row.id);
    if ((row.revisionId === null || row.revisionId === '') && row.instanceId === null && row.plannedAt === null) {
      if (row.projectId && !projects.has(row.projectId) || row.outcome !== 'completed') invalid('备份随手记无效');
      quickNoteValues(object(row));
      continue;
    }
    const revision = lookup.get(row.revisionId ?? '');
    if (!revision || revision.projectId !== row.projectId) invalid('备份记录不属于该打卡项目');
    if (row.instanceId !== null) {
      if (typeof row.instanceId !== 'string' || !validInstant(row.plannedAt) || planned.has(row.instanceId)) invalid('备份计划打卡无效');
      const time = row.instanceId.split('.').at(-1) || '';
      const plan = instance(revision, undefined, row.day, time.slice(0, 2) + ':' + time.slice(2), new Date(row.updatedAt));
      if (!plan || plan.instanceId !== row.instanceId || plan.startsAt !== row.plannedAt) invalid('备份记录与计划不一致');
      planned.add(row.instanceId);
    } else if (row.plannedAt !== null) invalid('备份随手记录无效');
    parseValues(object(row), revision.config);
  }
}
function scopedId(owner: string, id: string) {
  const hash = createHash('sha256').update('orbit-checkin:' + owner + ':' + id).digest('hex');
  return [hash.slice(0, 8), hash.slice(8, 12), hash.slice(12, 16), hash.slice(16, 20), hash.slice(20, 32)].join('-');
}
export function restoreCheckin(userId: string, data: CheckinBackup, mode: 'merge' | 'replace', foreign: boolean, photos: Map<string, string>) {
  validateCheckinBackup(data);
  const configs = new Map(data.revisions.map(row => [row.id, parseCheckinConfig(row.config)]));
  const mapId = (id: string) => foreign ? scopedId(userId, id) : id;
  if (mode === 'replace') for (const table of ['checkin_records', 'checkin_revisions', 'checkin_projects']) run('DELETE FROM ' + table + ' WHERE user_id=?', [userId]);
  const local = (table: string, id: string) => {
    const row = queryOne<{ user_id: string }>('SELECT user_id FROM ' + table + ' WHERE id=?', [id]);
    if (row && row.user_id !== userId) invalid('备份打卡编号与其他账号冲突');
    return !!row;
  };
  for (const row of data.projects) {
    const id = mapId(row.id);
    if (!local('checkin_projects', id)) run('INSERT INTO checkin_projects(id,user_id,created_at) VALUES(?,?,?)', [id, userId, row.createdAt]);
  }
  for (const row of data.revisions) {
    const id = mapId(row.id);
    if (!local('checkin_revisions', id)) run('INSERT INTO checkin_revisions(id,user_id,project_id,effective_at,timezone,config_json) VALUES(?,?,?,?,?,?)',
      [id, userId, mapId(row.projectId), row.effectiveAt, row.timezone, JSON.stringify(parseCheckinConfig(row.config))]);
  }
  let restored = 0;
  for (const row of data.records) {
    const id = mapId(row.id), revisionId = row.revisionId ? mapId(row.revisionId) : null;
    const instanceId = row.instanceId ? revisionId + row.instanceId.slice(row.revisionId!.length) : null;
    if (local('checkin_records', id) || instanceId && queryOne('SELECT 1 FROM checkin_records WHERE user_id=? AND instance_id=?', [userId, instanceId])) continue;
    const photoIds = row.photoIds.map(photo => {
      const attachmentId = photos.get(photo);
      if (!attachmentId) invalid('打卡图片未恢复，原有数据已保留');
      checkinPhoto(userId, attachmentId);
      return attachmentId;
    });
    const values = row.revisionId ? parseValues(object(row), configs.get(row.revisionId)!) : quickNoteValues(object(row));
    insertRecord(userId, { ...row, ...values, id, revisionId, instanceId, projectId: row.projectId ? mapId(row.projectId) : null, photoIds });
    restored++;
  }
  return { projects: data.projects.length, records: restored };
}
