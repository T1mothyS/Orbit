import { withSynchronousStorageAccess, assertWritable, maintenanceStatus, MaintenanceError, runtimeOwnsDirectory } from './runtime/maintenance.js';
import { atomicWriteFile, withPersistenceTransaction, blockPersistenceUntilRestart } from './persistence.js';
import { exportCheckin, restoreCheckin, validateCheckinBackup, type CheckinBackup } from './checkin-store.js';
import { CHECKIN_PHOTO_LIMIT } from './checkin-photos.js';
import { encodeRestoreDecision, readRestoreDecision, recoverSystemRestore, restoreFingerprint, restoreImagePlan, SYSTEM_RESTORE_JOURNAL, type RestoreEntry } from './restore-journal.js';
import { clearReplacedOperationResults } from './database/queries/operations.js';
import { prepareOperation, SYSTEM_RESTORE_OWNER, SYSTEM_RESTORE_SCOPE } from './operation-service.js';
import { digestBytes, digestFile, DurabilityUnknown, pathEntryExists, removeDecision, syncPath, validDigest } from './persistence-files.js';
import crypto from 'crypto';
import fs from 'fs';
import https from 'https';
import path from 'path';
import { fileURLToPath } from 'url';
import zlib from 'zlib';
import { constants as bufferConstants } from 'node:buffer';
import * as db from './db.js';
import { run as runChatQuery, inspectBackupDatabase, sanitizeAndroidPushBackup, writeRestoredOperationReceipt } from './database/connection.js';
import { exportOrbit, restoreOrbit } from './orbit-store.js';
import { assertConnectionSnapshotPortable } from './ai-connection-change.js';
import * as scheduleStore from './schedule-store.js';
import { syncReminderTasksToCalendar } from './reminder-calendar-sync.js';
import * as reminderStore from './reminder-store.js';
import * as activityStore from './activity-store.js';
import { validateDigestV3Backup } from './digest-v3-store.js';
import { validateResearchBackup } from './digest-research-store.js';
import * as attachmentService from './attachment-service.js';
import * as noteImages from './note-image-service.js';
import * as experience from './experience-service.js';
import { dailyReportMediaRoot } from './daily-report-media-service.js';
import * as dailyReportCloudStore from './daily-report-cloud-store.js';
import { archivedBridgeFile, captureBridgeState, pauseForRestoreSync } from './caldav-control.js';
import {
  buildSystemBackupManifest, scanSystemBackupPaths, SYSTEM_BACKUP_VERSION, SYSTEM_DATABASES,
  VAULT_DIRECTORY, validateSystemBackupManifest, type ArchivedFile, type SystemBackupContent, type SystemBackupManifest,
} from './system-backup-manifest.js';
import { noteContentTooLong, validNoteTextOffset } from '../src/utils/note-content.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(__dirname, '..', 'data');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const MAGIC = Buffer.from('AICALBK1');
const FORMAT_VERSION = 1;

interface UserBackupPayload {
  missingDigestMedia?: string[];
  digestMedia?: Array<{ filename: string; sha256: string; base64: string }>;
  format: 'aicalendar-user';
  version: number;
  exportedAt: string;
  account: { email: string | null; reminder: unknown };
  schedule: ReturnType<typeof scheduleStore.exportUserScheduleData>;
  reminder: ReturnType<typeof reminderStore.exportUserReminderData>;
  orbit?: ReturnType<typeof exportOrbit>;
  checkin?: CheckinBackup;
  noteItems?: ReturnType<typeof db.exportUserNoteItems>;
  noteImages?: noteImages.NoteImageLink[];
  libraryEntries?: ReturnType<typeof db.exportUserLibraryEntries>;
  experience?: experience.ExperienceBackup;
  dailyReportCloudContext?: ReturnType<typeof dailyReportCloudStore.getDailyReportCloudContext>;
  activity: ReturnType<typeof activityStore.exportUserActivity>;
  files: Array<{
    attachmentId?:string;
    completionId: string | null;
    importId: string | null;
    originalName: string;
    mimeType: string;
    base64: string;
  }>;
}

interface LegacySystemBackupPayload {
  format: 'aicalendar-system';
  version: 1;
  exportedAt: string;
  databases: Record<string, string>;
  files: Array<{ relativePath: string; base64: string }>;
  dailyReportMedia?: Array<{ relativePath: string; base64: string }>;
  caldavBridge?: Record<string, string>;
}

type SystemBackupPayload = LegacySystemBackupPayload | (SystemBackupContent & {
  format: 'aicalendar-system';
  version: typeof SYSTEM_BACKUP_VERSION;
  exportedAt: string;
  manifest: SystemBackupManifest;
});

function remapForeignUserPayload(source: UserBackupPayload): UserBackupPayload {
  const payload = structuredClone(source);
  const activity = payload.activity as Record<string, any[]>;
  const createIdMap = (values: unknown[]): Map<string, string> => new Map(
    values
      .map(value => String(value || ''))
      .filter(Boolean)
      .map(value => [value, crypto.randomUUID()]),
  );
  const taskIds = createIdMap((payload.reminder.tasks || []).map(task => task.id));
  const cycleIds = createIdMap((payload.reminder.cycles || []).map(cycle => cycle.id));
  const calendarIds = createIdMap((payload.schedule.calendars || []).map(calendar => calendar.id));
  const categoryIds = createIdMap((payload.schedule.categories || []).map(category => category.id));
  const completionIds = createIdMap((activity.completions || []).map(row => row.id));
  const importIds = createIdMap((activity.aiImports || []).map(row => row.id));
  const notificationIds = createIdMap((activity.notifications || []).map(row => row.id));
  const reportIds = createIdMap((activity.dailyReports || []).map(row => row.id));
  const digestRunIds = createIdMap((activity.digestV2Runs || []).map(row => row.id));
  const research = validateResearchBackup(activity);
  const v3 = validateDigestV3Backup(activity);
  let v3RevisionIds = new Map<string, string>();
  if (v3) {
    const eventIds = createIdMap(v3.digestV3Events.map(row => row.id));
    const revisionIds = createIdMap(v3.digestV3Revisions.map(row => row.id));
    v3RevisionIds = revisionIds;
    const evidenceIds = createIdMap(v3.digestV3Evidence.map(row => row.id));
    const analysisIds = createIdMap(v3.digestV3Analyses.map(row => row.id));
    const frozenIds = createIdMap(v3.digestV3FrozenCitations.map(row => row.id));
    const frozenReportKeys = createIdMap(v3.digestV3FrozenCitations.map(row => row.report_version_key));
    const mapped = (ids: Map<string, string>, id: string | null): string | null => id == null ? null : ids.get(id)!;
    activity.digestV3Events = v3.digestV3Events.map(row => ({ ...row,
      id: mapped(eventIds, row.id), current_revision_id: mapped(revisionIds, row.current_revision_id),
      merged_into_event_id: mapped(eventIds, row.merged_into_event_id),
    }));
    activity.digestV3Revisions = v3.digestV3Revisions.map(row => ({ ...row,
      id: mapped(revisionIds, row.id), event_id: mapped(eventIds, row.event_id),
      previous_revision_id: mapped(revisionIds, row.previous_revision_id),
      facts_json: JSON.stringify(JSON.parse(row.facts_json).map((fact: any) => ({ ...fact,
        evidenceIds: fact.evidenceIds.map((id: string) => mapped(evidenceIds, id)),
      }))),
    }));
    activity.digestV3Evidence = v3.digestV3Evidence.map(row => ({ ...row,
      id: mapped(evidenceIds, row.id), related_evidence_id: mapped(evidenceIds, row.related_evidence_id),
      supersedes_evidence_id: mapped(evidenceIds, row.supersedes_evidence_id),
      linked_revision_id: mapped(revisionIds, row.linked_revision_id),
    }));
    activity.digestV3Analyses = v3.digestV3Analyses.map(row => ({ ...row,
      id: mapped(analysisIds, row.id), event_revision_id: mapped(revisionIds, row.event_revision_id),
      supersedes_analysis_id: mapped(analysisIds, row.supersedes_analysis_id),
    }));
    activity.digestV3RevisionEvidence = v3.digestV3RevisionEvidence.map(row => ({ ...row,
      revision_id: mapped(revisionIds, row.revision_id), evidence_id: mapped(evidenceIds, row.evidence_id),
    }));
    activity.digestV3AnalysisEvidence = v3.digestV3AnalysisEvidence.map(row => ({ ...row,
      analysis_id: mapped(analysisIds, row.analysis_id), evidence_id: mapped(evidenceIds, row.evidence_id),
    }));
    activity.digestV3AnalysisComparisons = v3.digestV3AnalysisComparisons.map(row => ({ ...row,
      analysis_id: mapped(analysisIds, row.analysis_id), revision_id: mapped(revisionIds, row.revision_id),
    }));
    // Keep legacy seven-table backups missing this field for replace protection.
    if (Object.hasOwn(activity, 'digestV3FrozenCitations')) {
      activity.digestV3FrozenCitations = v3.digestV3FrozenCitations.map(row => ({ ...row,
        id: mapped(frozenIds, row.id), report_version_key: `restored:${mapped(frozenReportKeys, row.report_version_key)}`,
        event_id: mapped(eventIds, row.event_id),
        revision_id: mapped(revisionIds, row.revision_id), analysis_id: mapped(analysisIds, row.analysis_id),
        previous_revision_id: mapped(revisionIds, row.previous_revision_id),
        evidence_ids_json: JSON.stringify(JSON.parse(row.evidence_ids_json).map((id: string) => mapped(evidenceIds, id)).sort()),
      }));
    }
  }
  if (research) {
    const runIds = createIdMap(research.researchRuns.map(row => row.id));
    const proposalIds = createIdMap(research.thesisProposals.map(row => row.id));
    const versionIds = createIdMap(research.thesisVersions.map(row => row.id));
    const mapped = (ids: Map<string, string>, id: string | null): string | null => id == null ? null : ids.get(id)!;
    activity.researchRuns = research.researchRuns.map(row => ({ ...row,
      id: mapped(runIds, row.id), candidate_key: `restored:${mapped(runIds, row.id)}`,
      event_revision_id: mapped(v3RevisionIds, row.event_revision_id),
      status: row.status === 'claimed' ? 'pending' : row.status,
      lease_token_hash: null, lease_until: null,
    }));
    activity.thesisProposals = research.thesisProposals.map(row => ({ ...row,
      id: mapped(proposalIds, row.id), run_id: mapped(runIds, row.run_id),
      base_version_id: mapped(versionIds, row.base_version_id),
    }));
    activity.thesisVersions = research.thesisVersions.map(row => ({ ...row,
      id: mapped(versionIds, row.id), proposal_id: mapped(proposalIds, row.proposal_id),
      previous_version_id: mapped(versionIds, row.previous_version_id),
    }));
  }
  activity.digestV2Runs = (activity.digestV2Runs || []).map(row => ({ ...row, id: digestRunIds.get(row.id), snapshot_json: null }));
  activity.digestV2Artifacts = (activity.digestV2Artifacts || []).map(row => {
    const payload = JSON.parse(row.payload_json);
    if (payload.reportId) payload.reportId = reportIds.get(payload.reportId) || null;
    return { ...row, id: crypto.randomUUID(), run_id: digestRunIds.get(row.run_id), payload_json: JSON.stringify(payload) };
  });
  const noteIds = createIdMap((payload.noteItems || []).map(row => row.id));
  payload.noteImages = payload.noteImages?.map(link => ({ ...link, note_id: noteIds.get(link.note_id)! }));
  const libraryIds = createIdMap((payload.libraryEntries || []).map(row => row.id));
  if (payload.experience) {
    const sessionIds = createIdMap(payload.experience.sessions.map(row => row.id));
    payload.experience.sessions = payload.experience.sessions.map(row => ({ ...row, id: sessionIds.get(row.id)!, entry_id: row.entry_id ? libraryIds.get(row.entry_id)! : null }));
    payload.experience.images = payload.experience.images.map(row => ({ ...row, session_id: sessionIds.get(row.session_id)! }));
    payload.experience.versions = payload.experience.versions.map(row => ({ ...row, id: crypto.randomUUID(), entry_id: libraryIds.get(row.entry_id)! }));
    for (const row of payload.libraryEntries || []) if (row.source_type === 'orbit_experience') row.source_id = 'orbit-experience:' + sessionIds.get(row.source_id!.slice('orbit-experience:'.length));
  }

  const scheduleIds = new Map<string, string>();
  for (const schedule of payload.schedule.schedules || []) {
    const oldId = String(schedule.id || '');
    if (!oldId) continue;
    const linkedCycle = oldId.startsWith('reminder-cycle:') ? oldId.slice('reminder-cycle:'.length) : '';
    scheduleIds.set(oldId, linkedCycle && cycleIds.has(linkedCycle)
      ? `reminder-cycle:${cycleIds.get(linkedCycle)}`
      : crypto.randomUUID());
  }

  payload.schedule.calendars = (payload.schedule.calendars || []).map(calendar => ({
    ...calendar,
    id: calendarIds.get(String(calendar.id)) || crypto.randomUUID(),
  }));
  payload.schedule.categories = (payload.schedule.categories || []).map(category => ({
    ...category,
    id: categoryIds.get(String(category.id)) || crypto.randomUUID(),
  }));
  payload.schedule.schedules = (payload.schedule.schedules || []).map(schedule => ({
    ...schedule,
    id: scheduleIds.get(String(schedule.id)) || crypto.randomUUID(),
    calendar_id: calendarIds.get(String(schedule.calendar_id)) || String(schedule.calendar_id || ''),
  }));
  payload.noteItems = (payload.noteItems || []).map(note => {
    let linkedScheduleIds: unknown = note.linked_schedule_ids;
    if (typeof linkedScheduleIds === 'string') {
      try { linkedScheduleIds = JSON.parse(linkedScheduleIds); } catch { linkedScheduleIds = []; }
    }
    return {
      ...note,
      id: noteIds.get(String(note.id)) || crypto.randomUUID(),
      linked_schedule_ids: JSON.stringify(Array.isArray(linkedScheduleIds)
        ? linkedScheduleIds.map(id => scheduleIds.get(String(id)) || String(id || '')).filter(Boolean)
        : []),
    };
  });
  payload.libraryEntries = (payload.libraryEntries || []).map(entry => ({
    ...entry,
    id: libraryIds.get(String(entry.id)) || crypto.randomUUID(),
    source_ref: entry.source_type === 'fragment' && entry.source_ref
      ? libraryIds.get(String(entry.source_ref)) || entry.source_ref
      : entry.source_ref,
  }));
  payload.reminder.tasks = (payload.reminder.tasks || []).map(task => ({
    ...task,
    id: taskIds.get(String(task.id)) || crypto.randomUUID(),
  }));
  payload.reminder.cycles = (payload.reminder.cycles || []).map(cycle => ({
    ...cycle,
    id: cycleIds.get(String(cycle.id)) || crypto.randomUUID(),
    taskId: taskIds.get(String(cycle.taskId)) || crypto.randomUUID(),
  }));

  activity.completions = (activity.completions || []).map(row => ({
    ...row,
    id: completionIds.get(String(row.id)) || crypto.randomUUID(),
    source_id: row.source_type === 'schedule'
      ? scheduleIds.get(String(row.source_id)) || String(row.source_id || '')
      : row.source_type === 'reminder'
        ? taskIds.get(String(row.source_id)) || String(row.source_id || '')
        : row.source_id,
    instance_id: row.instance_id ? cycleIds.get(String(row.instance_id)) || row.instance_id : null,
  }));
  activity.notifications = (activity.notifications || []).map(row => ({
    ...row,
    id: notificationIds.get(String(row.id)) || crypto.randomUUID(),
    source_id: row.source_type === 'schedule'
      ? scheduleIds.get(String(row.source_id)) || String(row.source_id || '')
      : row.source_type === 'reminder'
        ? taskIds.get(String(row.source_id)) || String(row.source_id || '')
        : row.source_id,
    instance_id: row.instance_id ? cycleIds.get(String(row.instance_id)) || row.instance_id : null,
    dedupe_key: `${String(row.dedupe_key || 'restored')}:restore:${crypto.randomUUID()}`,
  }));
  activity.dailyReports = (activity.dailyReports || []).map(row => ({
    ...row,
    id: reportIds.get(String(row.id)) || crypto.randomUUID(),
    email_notification_id: row.email_notification_id
      ? notificationIds.get(String(row.email_notification_id)) || null
      : null,
  }));
  activity.aiImports = (activity.aiImports || []).map(row => ({
    ...row,
    id: importIds.get(String(row.id)) || crypto.randomUUID(),
  }));
  activity.attachments = [];
  activity.emailImportSettings = (activity.emailImportSettings || []).map(row => ({
    ...row,
    import_token: crypto.randomBytes(16).toString('hex'),
  }));
  payload.files = payload.files.map(file => ({
    ...file,
    completionId: file.completionId ? completionIds.get(String(file.completionId)) || null : null,
    importId: file.importId?.startsWith('checkin:') ? 'checkin:' + crypto.randomUUID() : file.importId?.startsWith('note:') ? 'note:' + crypto.randomUUID() : file.importId?.startsWith('orbit:')?'orbit:'+crypto.randomUUID():file.importId?.startsWith('experience:')?'experience:'+crypto.randomUUID():file.importId ? importIds.get(String(file.importId)) || null : null,
  }));
  if (payload.account.reminder && typeof payload.account.reminder === 'object') {
    (payload.account.reminder as Record<string, unknown>).id = crypto.randomUUID();
  }
  return payload;
}

function deriveKey(password: string, salt: Buffer): Buffer {
  if (password.length < 8) throw new Error('备份密码至少需要 8 个字符');
  return crypto.scryptSync(password, salt, 32, { N: 16_384, r: 8, p: 1 });
}

export function encryptBackup(payload: unknown, password: string): Buffer {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = deriveKey(password, salt);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plain = zlib.gzipSync(Buffer.from(JSON.stringify(payload), 'utf8'), { level: 9 });
  const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([MAGIC, salt, iv, tag, encrypted]);
}

export function decryptBackup<T>(buffer: Buffer, password: string): T {
  if (buffer.length < 52 || !buffer.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('备份文件格式不正确');
  const salt = buffer.subarray(8, 24);
  const iv = buffer.subarray(24, 36);
  const tag = buffer.subarray(36, 52);
  const encrypted = buffer.subarray(52);
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', deriveKey(password, salt), iv);
    decipher.setAuthTag(tag);
    const compressed = Buffer.concat([decipher.update(encrypted), decipher.final()]);
    // Bound decompression before attempting to form the JSON string.
    return JSON.parse(zlib.gunzipSync(compressed, { maxOutputLength: 2 * bufferConstants.MAX_STRING_LENGTH }).toString('utf8')) as T;
  } catch {
    throw new Error('备份密码错误或文件已经损坏');
  }
}

export function createUserBackup(userId: string, password: string, allowMissingDigestMedia = false): Buffer {
  return withSynchronousStorageAccess(DATA_DIR, () => createUserBackupExclusive(userId, password, allowMissingDigestMedia));
}

function createUserBackupExclusive(userId: string, password: string, allowMissingDigestMedia = false): Buffer {
  const accountData = db.exportUserAccountData(userId);
  const activity = activityStore.exportUserActivity(userId);
  const digestFilenames = new Set<string>();
  for (const row of activity.digestV2Artifacts as Array<{ payload_json: string }>) {
    for (const media of JSON.parse(row.payload_json).publication.media) digestFilenames.add(media.filename);
  }
  const digestMedia = [...digestFilenames].flatMap(filename => {
    if (!/^[a-f0-9]{64}\.(jpg|png)$/.test(filename)) throw new Error('新版媒体备份路径无效');
    if (allowMissingDigestMedia && !fs.existsSync(path.join(dailyReportMediaRoot(), filename))) return [];
    const bytes = fs.readFileSync(path.join(dailyReportMediaRoot(), filename));
    const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
    if (!filename.startsWith(sha256 + '.')) throw new Error('新版媒体备份哈希不一致');
    return [{ filename, sha256, base64: bytes.toString('base64') }];
  });
  const files = activityStore.listAttachments(userId).map(record => ({
    attachmentId:record.id,
    completionId: record.completionId,
    importId: record.importId,
    originalName: record.originalName,
    mimeType: record.mimeType,
    base64: attachmentService.readAttachment(record).toString('base64'),
  }));
  const payload: UserBackupPayload = {
    format: 'aicalendar-user',
    digestMedia,
    missingDigestMedia: [...digestFilenames].filter(filename => !digestMedia.some(m => m.filename === filename)),
    version: FORMAT_VERSION,
    exportedAt: new Date().toISOString(),
    account: { email: accountData.user?.email || null, reminder: accountData.reminder },
    schedule: scheduleStore.exportUserScheduleData(userId),
    reminder: reminderStore.exportUserReminderData(userId),
    orbit: exportOrbit(userId),
    checkin: exportCheckin(userId),
    noteItems: db.exportUserNoteItems(userId),
    noteImages: noteImages.exportNoteImageLinks(userId),
    libraryEntries: db.exportUserLibraryEntries(userId),
    experience: experience.exportExperience(userId),
    dailyReportCloudContext: dailyReportCloudStore.getDailyReportCloudContext(userId),
    activity,
    files,
  };
  return encryptBackup(payload, password);
}

function validateUserPayload(payload: UserBackupPayload): void {
  if (payload?.format !== 'aicalendar-user' || payload.version !== FORMAT_VERSION) throw new Error('不支持的用户备份版本');
  if (payload.experience !== undefined) experience.validateExperienceBackup(payload.experience, payload.libraryEntries || []);
  else if (payload.libraryEntries?.some(row => row.source_type === 'orbit_experience')) throw new Error('备份缺少经历复盘数据');
  if (payload.digestMedia !== undefined) {
    if (!Array.isArray(payload.digestMedia)) throw new Error('新版媒体备份无效');
    for (const item of payload.digestMedia) {
      if (!item || !/^[a-f0-9]{64}\.(jpg|png)$/.test(item.filename) || typeof item.base64 !== 'string' || item.base64.length > 7_000_000) throw new Error('新版媒体备份无效');
      if (crypto.createHash('sha256').update(Buffer.from(item.base64, 'base64')).digest('hex') !== item.sha256 || !item.filename.startsWith(item.sha256 + '.')) throw new Error('新版媒体备份校验失败');
    }
  }
  if (!payload.schedule || !payload.reminder || !payload.activity ||
    typeof payload.activity !== 'object' || Array.isArray(payload.activity) || !Array.isArray(payload.files)) {
    throw new Error('备份内容不完整');
  }
  const v3Rows = validateDigestV3Backup(payload.activity);
  if (payload.checkin !== undefined) {
    validateCheckinBackup(payload.checkin);
    const files = new Map(payload.files.filter(file => file?.attachmentId).map(file => [file.attachmentId, file]));
    for (const id of new Set(payload.checkin.records.flatMap(record => record.photoIds))) {
      const file = files.get(id);
      if (!file || typeof file.importId !== 'string' || !file.importId.startsWith('checkin:') || !['image/jpeg','image/png','image/webp'].includes(file.mimeType)
        || typeof file.base64 !== 'string' || file.base64.length > Math.ceil(CHECKIN_PHOTO_LIMIT / 3) * 4) throw new Error('备份缺少可用的打卡图片');
    }
  }
  const researchRows = validateResearchBackup(payload.activity);
  const v3User = v3Rows?.digestV3Events[0]?.user_id || v3Rows?.digestV3Revisions[0]?.user_id || v3Rows?.digestV3Evidence[0]?.user_id;
  const researchUser = researchRows?.researchRuns[0]?.user_id;
  if (v3User && researchUser && v3User !== researchUser) throw new Error('研究备份与事件记录账号不一致');
  if (payload.noteItems !== undefined && !Array.isArray(payload.noteItems)) throw new Error('备份记事内容不完整');
  const noteContents = new Map<string, string>();
  for (const note of payload.noteItems || []) {
    if (!note || typeof note.id !== 'string') throw new Error('备份记事内容不完整');
    const content = String(note.content || '').trim();
    const rawPrevious = note.optimization_previous_content ?? (note as { optimizationPreviousContent?: unknown }).optimizationPreviousContent;
    if (noteContentTooLong(content) || (typeof rawPrevious === 'string' && noteContentTooLong(rawPrevious.trim()))) {
      throw new Error('备份中的单条记事超过 1,000,000 个字符');
    }
    noteContents.set(note.id, content);
  }
  if (payload.noteImages !== undefined) {
    if (!Array.isArray(payload.noteImages)) throw new Error('备份记事图片关联无效');
    const grouped = new Map<string, Set<string>>();
    for (const link of payload.noteImages) {
      if (!link || typeof link.note_id !== 'string' || !noteContents.has(link.note_id) || typeof link.image_id !== 'string' || !link.image_id || !Number.isInteger(link.position) || link.position < 0 || link.position > 2) throw new Error('备份记事图片关联无效');
      if (link.text_offset != null && !validNoteTextOffset(noteContents.get(link.note_id)!, link.text_offset)) throw new Error('备份中的记事图片位置无效');
      const ids = grouped.get(link.note_id) || new Set<string>();
      if (ids.has(link.image_id) || ids.size >= 3 || payload.noteImages.some(other => other !== link && other.note_id === link.note_id && other.position === link.position)) throw new Error('备份记事图片顺序或数量无效');
      ids.add(link.image_id); grouped.set(link.note_id, ids);
      const file = payload.files.find(file => file.attachmentId === link.image_id);
      if (file && !['image/jpeg', 'image/png', 'image/webp'].includes(file.mimeType)) throw new Error('备份记事图片格式无效');
    }
  }
  if (payload.libraryEntries !== undefined && !Array.isArray(payload.libraryEntries)) throw new Error('备份知识库内容不完整');
  if (payload.dailyReportCloudContext !== undefined) {
    const context = payload.dailyReportCloudContext as unknown as Record<string, unknown>;
    if (!context || typeof context !== 'object' || Array.isArray(context)
      || !Number.isInteger(context.version) || Number(context.version) < 0
      || !('context' in context)) {
      throw new Error('备份日报云端 Context 内容不完整');
    }
    dailyReportCloudStore.normalizeDailyReportCloudContext(context.context);
  }
}

export function inspectUserBackup(buffer: Buffer, password: string): Record<string, unknown> {
  const payload = decryptBackup<UserBackupPayload>(buffer, password);
  validateUserPayload(payload);
  return {
    version: payload.version,
    exportedAt: payload.exportedAt,
    sourceEmail: payload.account.email,
    counts: {
      schedules: payload.schedule.schedules?.length || 0,
      calendars: payload.schedule.calendars?.length || 0,
      reminderTasks: payload.reminder.tasks?.length || 0,
      reminderCycles: payload.reminder.cycles?.length || 0,
      completions: (payload.activity.completions || []).length,
      attachments: payload.files.length,
      checkinProjects: payload.checkin?.projects.length || 0,
      checkinRecords: payload.checkin?.records.length || 0,
      notifications: (payload.activity.notifications || []).length,
      aiImports: (payload.activity.aiImports || []).length,
      dailyReports: (payload.activity.dailyReports || []).length,
      noteItems: (payload.noteItems || []).length,
      noteImages: (payload.noteImages || []).length,
      libraryEntries: (payload.libraryEntries || []).length,
      dailyReportCloudContext: payload.dailyReportCloudContext && payload.dailyReportCloudContext.version > 0 ? 1 : 0,
      digestV3Events: (payload.activity.digestV3Events || []).length,
      digestV3Revisions: (payload.activity.digestV3Revisions || []).length,
      digestV3Evidence: (payload.activity.digestV3Evidence || []).length,
      digestV3Analyses: (payload.activity.digestV3Analyses || []).length,
      digestV3FrozenCitations: (payload.activity.digestV3FrozenCitations || []).length,
      researchRuns: (payload.activity.researchRuns || []).length,
      thesisProposals: (payload.activity.thesisProposals || []).length,
      thesisVersions: (payload.activity.thesisVersions || []).length,
    },
  };
}

export function restoreUserBackup(userId: string, buffer: Buffer, password: string, mode: 'merge' | 'replace'): Record<string, unknown> {
  return withSynchronousStorageAccess(DATA_DIR, () => restoreUserBackupExclusive(userId, buffer, password, mode));
}

function restoreUserBackupExclusive(userId: string, buffer: Buffer, password: string, mode: 'merge' | 'replace'): Record<string, unknown> {
  pauseForRestoreSync(userId);
  const decrypted = decryptBackup<UserBackupPayload>(buffer, password);
  validateUserPayload(decrypted);
  const targetAccount = db.exportUserAccountData(userId).user;
  if (!targetAccount) throw new Error('目标账号不存在');
  const isForeignAccount = String(decrypted.account.email || '').toLowerCase() !== targetAccount.email.toLowerCase();
  const payload = isForeignAccount ? remapForeignUserPayload(decrypted) : decrypted;
  if (mode === 'replace' && payload.checkin === undefined && exportCheckin(userId).projects.length) throw new Error('旧备份不包含打卡数据，请使用合并恢复');
  if (mode === 'replace' && payload.noteImages === undefined && noteImages.exportNoteImageLinks(userId).length) throw new Error('旧备份不包含记事图片，请使用合并恢复以保留现有图文记事');
  if (mode === 'replace' && payload.experience === undefined && experience.exportExperience(userId).sessions.length) throw new Error('旧备份不包含经历记忆，请使用合并恢复保留现有经历');
  activityStore.digestV3Store.validateRestore(userId, payload.activity, mode);
  activityStore.digestResearchStore.validateRestore(userId, payload.activity, mode);
  const safetyCopy = createUserBackup(userId, password, true);
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  atomicWriteFile(path.join(BACKUP_DIR, 'pre-user-restore-' + userId + '-' + Date.now() + '.aicalendar-backup'), safetyCopy);
  const oldAttachments = mode === 'replace' ? activityStore.listAttachments(userId) : [];
  // Content-addressed files are additive; existing files are never removed by a user restore.
  for (const item of payload.digestMedia || []) {
    fs.mkdirSync(dailyReportMediaRoot(), { recursive: true });
    atomicWriteFile(path.join(dailyReportMediaRoot(), item.filename), Buffer.from(item.base64, 'base64'));
  }
  const attachmentFailures: Array<{ originalName: string; error: string }> = [];
  const missingMedia = [...new Set((payload.activity.dailyReports || []).flatMap((row: any) => [...String(row.markdown || '').matchAll(/\/daily-report-media\/([a-f0-9]{64}\.(?:jpg|png|webp|ico|svg))/g)].map(match => match[1])))].filter(name => !fs.existsSync(path.join(dailyReportMediaRoot(), name)));
  const result = withPersistenceTransaction(() => {
    // Restored schedules must never replay mobile delivery or carry over installation credentials.
    for(const table of ['android_push_deliveries','android_push_devices','android_push_preferences'])runChatQuery(`DELETE FROM ${table} WHERE user_id=?`,[userId]);
    if (mode === 'replace') clearReplacedOperationResults(userId);
    const schedule = scheduleStore.restoreUserScheduleData(userId, payload.schedule, mode);
    const reminder = reminderStore.restoreUserReminderData(userId, payload.reminder, mode);
    syncReminderTasksToCalendar(reminderStore.listReminderTasks(userId));
    const existingNotes = new Set(mode === 'merge' ? db.exportUserNoteItems(userId).map(note => note.id) : []);
    if (mode === 'replace') noteImages.clearNoteImageLinks(userId);
    const imageLinks = (payload.noteImages || []).filter(link => !existingNotes.has(link.note_id)).sort((a, b) => a.position - b.position);
    const noteItems = db.restoreUserNoteItems(userId, payload.noteItems || [], mode, new Set(imageLinks.map(link => link.note_id)));
    const libraryEntries = db.restoreUserLibraryEntries(userId, payload.libraryEntries || [], mode);
    const activity = activityStore.restoreUserActivity(userId, payload.activity, mode);
    if (payload.dailyReportCloudContext !== undefined) {
      dailyReportCloudStore.replaceDailyReportCloudContext(userId, payload.dailyReportCloudContext.context);
    }
    // Keep old files until structured data and attachment metadata commit together.
    const preference = payload.account.reminder as any;
    if (preference) {
      const current = db.getReminder(userId);
      const restoredPreference = mode === 'replace' || !current ? preference : current;
      db.upsertReminder({
        ...restoredPreference,
        id: current?.id || preference.id,
        user_id: userId,
        reminder_email: restoredPreference.reminder_email,
        created_at: current?.created_at || preference.created_at || new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });
    }
    let attachments = 0;
    const attachmentIds=new Map<string,string>();
    for (const file of payload.files) {
      try {
        const restored=withPersistenceTransaction(() => attachmentService.saveBase64Attachment({
          userId,
          completionId: file.completionId,
          importId: file.importId,
          originalName: file.originalName,
          mimeType: file.mimeType,
          base64: file.base64,
          allowDocuments:true,
        }));
        if(file.attachmentId)attachmentIds.set(file.attachmentId,restored.id);
        attachments++;
      } catch (error) {
        attachmentFailures.push({ originalName: file.originalName, error: error instanceof Error ? error.message : String(error) });
      }
    }
    if(payload.orbit)restoreOrbit(userId,payload.orbit,mode,isForeignAccount,attachmentIds);
    const checkin = payload.checkin ? restoreCheckin(userId, payload.checkin, mode, isForeignAccount, attachmentIds) : undefined;
    const missingNoteImages = noteImages.restoreNoteImageLinks(userId, imageLinks, attachmentIds);
    const missingExperienceImages = experience.restoreExperience(userId, payload.experience, mode, attachmentIds);
    return {
      schedule,
      reminder,
      noteItems,
      libraryEntries,
      activity,
      checkin,
      attachments,
      dailyReportCloudContext: payload.dailyReportCloudContext !== undefined,
      mode,
      idsRemapped: isForeignAccount,
      historicalReferencesUnavailable:isForeignAccount&&!!payload.orbit?.connected,
      partial: attachmentFailures.length > 0 || missingMedia.length > 0 || missingNoteImages.length > 0 || missingExperienceImages.length > 0,
      status: attachmentFailures.length || missingMedia.length || missingNoteImages.length || missingExperienceImages.length ? 'PARTIAL' : 'COMPLETED',
      attachmentFailures,
      missingMedia,
      missingNoteImages,
      missingExperienceImages,
    };
  });
  // Metadata is now durable. Reused content-addressed files must not be deleted.
  const cleanupFailures: string[] = [];
  for (const record of oldAttachments) {
    try { attachmentService.deleteAttachmentFileIfUnused(record); }
    catch { cleanupFailures.push(record.id); }
  }
  return {
    ...result, cleanupFailures, partial: result.partial || cleanupFailures.length > 0,
    status: result.partial || cleanupFailures.length ? 'PARTIAL' : 'COMPLETED'
  };
}

function collectFiles(root: string, excludedName?: string): ArchivedFile[] {
  if (!fs.existsSync(root)) return [];
  const result: Array<{ relativePath: string; base64: string }> = [];
  const walk = (directory: string) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const fullPath = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(fullPath);
      else if (entry.isFile() && entry.name !== excludedName) {
        result.push({ relativePath: path.relative(root, fullPath).split(path.sep).join('/'), base64: fs.readFileSync(fullPath).toString('base64') });
      } else if (!entry.isFile()) throw new Error('系统备份目录包含非普通文件');
    }
  };
  walk(root);
  return result;
}

type SnapshotReceipt = { filename: string; path: string; size: number; ossStatus: 'disabled' | 'pending' | 'degraded' };
type LocalSnapshot = { receipt: SnapshotReceipt; expected: string };
const unverifiedSnapshots = new Set<string>();
// The generation orders local publications across clock changes. Binding the
// encrypted bytes in the same rename also covers a crash before quarantine.
const generationName = /^system-g(\d{12})-\d{4}(?:-\d{2}){2}T\d{2}(?:-\d{2}){2}-\d{3}Z-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}-([0-9a-f]{64})\.aicalendar-backup$/;
const checkedSnapshots = new Map<string, string>();

function snapshotName(id: string, digest: string) {
  let generation = 0;
  for (const name of fs.readdirSync(BACKUP_DIR)) {
    const match = generationName.exec(name);
    if (match) generation = Math.max(generation, Number(match[1]));
  }
  if (generation >= 999999999999) throw new Error('系统备份代次已达上限');
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  return 'system-g' + String(generation + 1).padStart(12, '0') + '-' + timestamp + '-' + id + '-' + digest + '.aicalendar-backup';
}

function snapshotIdentity(stat: fs.BigIntStats) {
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
}

function availableSnapshot(name: string) {
  if (!name.endsWith('.aicalendar-backup') || unverifiedSnapshots.has(name)) return false;
  const target = path.join(BACKUP_DIR, name);
  if (pathEntryExists(target + '.unverified') || !pathEntryExists(target)) return false;
  const stat = fs.lstatSync(target, { bigint: true });
  if (!stat.isFile() || stat.nlink !== 1n || !stat.size) return false;
  if (!/^system-g/i.test(name)) return true; // Existing exports have no digest in their name.
  const match = generationName.exec(name);
  if (!match) return false;
  const identity = snapshotIdentity(stat);
  if (checkedSnapshots.get(name) !== identity) {
    if (digestFile(target) !== match[2]) return false;
    if (checkedSnapshots.size >= 64) checkedSnapshots.clear();
    checkedSnapshots.set(name, identity);
  }
  return true;
}

export function createSystemSnapshot(uploadToOss = true): SnapshotReceipt {
  return withSynchronousStorageAccess(DATA_DIR, () => {
    const { receipt } = createSystemSnapshotExclusive(uploadToOss);
    rotateLocalSnapshots(receipt.filename);
    return receipt;
  });
}

function checkSnapshot(file: string, expected: string) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1 || digestFile(file) !== expected) {
    throw new Error('系统备份写入核对失败');
  }
}

function verifyPublishedSnapshot({ receipt, expected }: LocalSnapshot) {
  try { checkSnapshot(receipt.path, expected); }
  catch (cause) {
    // Retain the failed attempt outside the download, rotation and upload lists.
    try {
      if (pathEntryExists(receipt.path)) {
        fs.renameSync(receipt.path, receipt.path + '.unverified-' + crypto.randomUUID());
        syncPath(BACKUP_DIR, true);
      }
    } catch (error) {
      // A failed rename may have left an untrusted file under its public name.
      unverifiedSnapshots.add(receipt.filename);
      try { atomicWriteFile(receipt.path + '.unverified', Buffer.from(expected)); }
      catch { console.error('[Backup] 无法持久记录异常备份，请在重启前核对备份目录'); }
      blockPersistenceUntilRestart('STORAGE_SNAPSHOT_FAILED');
      throw new DurabilityUnknown(error);
    }
    throw new Error('系统备份发布核对失败，已停止本次操作', { cause });
  }
}

function createSystemSnapshotExclusive(uploadToOss: boolean): LocalSnapshot {
  const password = process.env.BACKUP_ENCRYPTION_KEY;
  if (!password) throw new Error('缺少 BACKUP_ENCRYPTION_KEY，无法生成系统备份');
  assertConnectionSnapshotPortable();
  const paths = scanSystemBackupPaths(DATA_DIR);
  const chat = sanitizeAndroidPushBackup(db.exportChatDb());
  const content: SystemBackupContent = {
    databases: {
      'chat.db': chat.toString('base64'),
      'schedule.db': scheduleStore.exportScheduleDb().toString('base64'),
      'reminder.db': reminderStore.exportReminderDb().toString('base64'),
      'activity.db': activityStore.exportActivityDb().toString('base64'),
    },
    files: collectFiles(attachmentService.attachmentsRoot()),
    dailyReportMedia: collectFiles(dailyReportMediaRoot()),
    caldavBridge: captureBridgeState() ?? {},
    vaultFiles: collectFiles(path.join(DATA_DIR, VAULT_DIRECTORY), 'key'),
  };
  const payload: SystemBackupPayload = {
    format: 'aicalendar-system',
    version: SYSTEM_BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    ...content,
    manifest: buildSystemBackupManifest(content, paths, password, inspectBackupDatabase('chat.db', chat)),
  };
  const encrypted = encryptBackup(payload, password);
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const expected = digestBytes(encrypted);
  const filename = snapshotName(payload.manifest.snapshotId, expected);
  const target = path.join(BACKUP_DIR, filename);
  const receipt: SnapshotReceipt = {
    filename, path: target, size: encrypted.length,
    ossStatus: uploadToOss ? ossAvailability() : 'disabled',
  };
  try { atomicWriteFile(target, encrypted, temporary => checkSnapshot(temporary, expected)); }
  catch (error) {
    if (error instanceof DurabilityUnknown) blockPersistenceUntilRestart('STORAGE_SNAPSHOT_FAILED');
    throw error;
  }
  const snapshot = { expected, receipt };
  verifyPublishedSnapshot(snapshot);
  return snapshot;
}

// A marker predates the uploader timeout. Validate it before letting it
// authorize rotation, including on a restart after an interrupted old write.
function ossMarker(file: string) {
  try {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat) return 'absent';
    if (!stat.isFile() || stat.nlink !== 1 || stat.size !== 24) return 'invalid';
    const text = fs.readFileSync(file, 'utf8');
    return new Date(text).toISOString() === text ? 'complete' : 'invalid';
  } catch { return 'invalid'; }
}

// Generation numbers outrank every legacy name, regardless of its prefix.
function compareSnapshotName(a: string, b: string) {
  return Number(generationName.test(a)) - Number(generationName.test(b)) || (a < b ? -1 : a > b ? 1 : 0);
}

function ossDate(file: string) {
  // Preserve existing object keys. BigIntStats truncates the sub-ms part
  // instead of rounding like the original uploader's Stats.mtime.
  return fs.lstatSync(file).mtime.toISOString().slice(0, 10);
}

function ossInventory(names: string[]) {
  const latest = new Map<string, string>();
  const latestComplete = new Map<string, string>();
  const pending: string[] = [];
  const uncertain = new Set<string>();
  for (const name of names.filter(name => name.startsWith('system-') && name.endsWith('.aicalendar-backup')).sort(compareSnapshotName)) {
    const file = path.join(BACKUP_DIR, name);
    const marker = ossMarker(file + '.oss-uploaded');
    if (marker !== 'absent') {
      // An invalid marker blocks older PUTs, but cannot replace confirmed
      // proof during rotation. It may be quarantined after manual review.
      const day = ossDate(file);
      latest.set(day, name);
      if (marker === 'complete') latestComplete.set(day, name);
    }
    if (marker === 'invalid') uncertain.add(name);
    if (marker !== 'complete') pending.push(name);
  }
  return { latest, latestComplete, pending, uncertain };
}

function rotateLocalSnapshots(current: string) {
  // New generations precede all legacy exports, including future-dated files.
  if (!availableSnapshot(current)) throw new Error('系统备份轮换前核对失败');
  const names = fs.readdirSync(BACKUP_DIR);
  const local = names
    .filter(name => name !== current && name.startsWith('system-') && availableSnapshot(name))
    .sort((a, b) => compareSnapshotName(b, a));
  const protect = new Set<string>();
  // Never treat an incomplete set of credentials as deliberate local-only retention.
  const protectPending = ossAvailability() !== 'disabled';
  if (protectPending && local.length > 6) {
    // Keep proof that the day already has a newer upload, even after rotation.
    const { latestComplete, pending } = ossInventory(names);
    for (const name of pending) {
      const day = ossDate(path.join(BACKUP_DIR, name));
      const newer = latestComplete.get(day);
      if (newer && compareSnapshotName(newer, name) > 0) protect.add(newer);
    }
  }
  for (const name of local.slice(6)) {
    if (protect.has(name)) continue;
    const marker = path.join(BACKUP_DIR, name + '.oss-uploaded');
    // OSS 不可用时保留尚未离机的快照，避免本地轮换造成唯一副本丢失。
    const status = ossMarker(marker);
    if (status === 'invalid') continue;
    if (!protectPending || status === 'complete') {
      fs.unlinkSync(path.join(BACKUP_DIR, name));
      if (status === 'complete') fs.unlinkSync(marker);
    }
  }
}

function ossConfiguration() {
  return [process.env.OSS_BUCKET, process.env.OSS_ENDPOINT, process.env.OSS_ACCESS_KEY_ID, process.env.OSS_ACCESS_KEY_SECRET];
}

function ossAvailability(): SnapshotReceipt['ossStatus'] {
  const values = ossConfiguration();
  if (!values.some(Boolean)) return 'disabled';
  return values.every(value => value?.trim()) ? 'pending' : 'degraded';
}

// Two PUTs and two cleanup requests fit inside one fresh batch, even on
// the first day of a month. Stay below the normal 310 s maintenance drain.
const OSS_PUT_MS = 120_000;
const OSS_CLEANUP_MS = 15_000;
const OSS_BATCH_MS = 290_000;
let ossUploadRunning = false;
let resumeOssAt: string | undefined;
// An interrupted PUT may already be visible. Until the new marker is durable
// do not wrap around to an older generation of its key in this process.
const incompleteOss = new Map<string, string>();

type OssResult = {
  uploaded: number; failed: number;
  markerUncertain?: true; reviewRequired?: true; configurationIncomplete?: true; busy?: true;
};

export async function uploadPendingSystemSnapshots(cancel?: AbortSignal): Promise<OssResult> {
  const availability = ossAvailability();
  if (availability === 'degraded') return { uploaded: 0, failed: 1, configurationIncomplete: true };
  if (availability === 'disabled' || !fs.existsSync(BACKUP_DIR)) return { uploaded: 0, failed: 0 };
  if (ossUploadRunning) return { uploaded: 0, failed: 0, busy: true };
  const configuration = ossConfiguration();
  const configurationChanged = () => ossConfiguration().some((value, i) => value !== configuration[i]);
  const timeout = new AbortController();
  const signal = cancel ? AbortSignal.any([cancel, timeout.signal]) : timeout.signal;
  const deadline = performance.now() + OSS_BATCH_MS;
  const timer = setTimeout(() => timeout.abort(), OSS_BATCH_MS);
  let storageBlocked = false;
  const checkBatch = () => {
    if (performance.now() >= deadline) timeout.abort();
    signal.throwIfAborted();
    if (configurationChanged()) throw new OssRequestError('配置已变更');
    try { assertWritable(); }
    catch { storageBlocked = true; throw new OssRequestError('存储写入许可已失效'); }
  };
  ossUploadRunning = true;
  let uploaded = 0;
  let failed = 0;
  let reviewRequired = false;
  try {
    const { latest, pending, uncertain } = ossInventory(fs.readdirSync(BACKUP_DIR));
    const outstanding = new Set(pending);
    for (const [day, filename] of incompleteOss) {
      if (!outstanding.has(filename)) incompleteOss.delete(day);
      else if (compareSnapshotName(filename, latest.get(day) ?? '') > 0) latest.set(day, filename);
    }
    // A slow backlog must not repeatedly consume the last item's window.
    // The cursor is a scheduling hint. Only file markers prove completion.
    const start = resumeOssAt ? Math.max(0, pending.indexOf(resumeOssAt)) : 0;
    resumeOssAt = undefined;
    for (let offset = 0; offset < pending.length; offset++) {
      const filename = pending[(start + offset) % pending.length];
      try {
        checkBatch();
        if (uncertain.has(filename)) throw new OssReviewRequired('上传标记异常，请核对');
        const target = path.join(BACKUP_DIR, filename);
        // Recheck after every await, and account for a corrupt pending file as a failure.
        const stat = fs.lstatSync(target, { bigint: true });
        const backupDate = ossDate(target);
        // Generations sort in publication order. An older retry must never
        // overwrite a newer successful daily (or first-of-month) object.
        if (compareSnapshotName(latest.get(backupDate) ?? '', filename) > 0) throw new OssReviewRequired('同日较新副本已尝试上传，请核对本地旧副本');
        const data = readSystemSnapshot(filename);
        const identity = snapshotIdentity(stat);
        const nextStep = () => {
          checkBatch();
          if (ossMarker(target + '.oss-uploaded') !== 'absent') throw new OssReviewRequired('上传标记已变更，请核对');
          if (snapshotIdentity(fs.lstatSync(target, { bigint: true })) !== identity || !availableSnapshot(filename)) {
            throw new OssRequestError('本地快照状态已变更');
          }
          return signal;
        };
        const ready = nextStep();
        latest.set(backupDate, filename);
        incompleteOss.set(backupDate, filename);
        await uploadOss(ready, `daily/${backupDate}.aicalendar-backup`, data);
        const date = new Date(backupDate + 'T12:00:00Z');
        if (date.getUTCDate() === 1) {
          await uploadOss(nextStep(), `monthly/${backupDate.slice(0, 7)}.aicalendar-backup`, data);
          const oldMonth = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - 12, 1));
          await deleteOss(nextStep(), `monthly/${oldMonth.toISOString().slice(0, 7)}.aicalendar-backup`);
        }
        const oldDaily = new Date(date.getTime() - 30 * 86_400_000).toISOString().slice(0, 10);
        await deleteOss(nextStep(), `daily/${oldDaily}.aicalendar-backup`);
        nextStep();
        atomicWriteFile(target + '.oss-uploaded', Buffer.from(new Date().toISOString()));
        incompleteOss.delete(backupDate);
        uploaded++;
      } catch (error) {
        failed++;
        if (error instanceof DurabilityUnknown) {
          console.error('[Backup] OSS 已响应，上传标记持久化结果未知，请核对本地标记与远端对象');
          return { uploaded, failed, markerUncertain: true, ...(reviewRequired && { reviewRequired: true as const }) };
        }
        const reason = signal.aborted ? '已取消或超时' : error instanceof OssRequestError ? error.message : '快照检查、上传或标记失败';
        console.error('[Backup] OSS 备份未完成', reason);
        if (error instanceof OssReviewRequired) reviewRequired = true;
        if (signal.aborted || configurationChanged() || storageBlocked) {
          resumeOssAt = filename;
          break;
        }
      }
    }
  } finally {
    clearTimeout(timer);
    ossUploadRunning = false;
  }
  return reviewRequired ? { uploaded, failed, reviewRequired: true } : { uploaded, failed };
}

export function listSystemSnapshots(): Array<{ filename: string; size: number; createdAt: string }> {
  if (!fs.existsSync(BACKUP_DIR)) return [];
  return fs.readdirSync(BACKUP_DIR)
    .filter(availableSnapshot)
    .map(filename => {
      const stat = fs.statSync(path.join(BACKUP_DIR, filename));
      return { filename, size: stat.size, createdAt: stat.mtime.toISOString() };
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function readSystemSnapshot(filename: string): Buffer {
  const safe = path.basename(filename);
  if (safe !== filename || !fs.existsSync(BACKUP_DIR) || !fs.readdirSync(BACKUP_DIR).includes(safe)
      || !availableSnapshot(safe)) throw new Error('系统备份不存在');
  const target = path.join(BACKUP_DIR, safe);
  if (!target.startsWith(path.resolve(BACKUP_DIR) + path.sep) || !fs.existsSync(target) || !fs.lstatSync(target).isFile()) {
    throw new Error('系统备份不存在');
  }
  const bytes = fs.readFileSync(target);
  const match = generationName.exec(safe);
  if (match && digestBytes(bytes) !== match[2]) {
    checkedSnapshots.delete(safe);
    throw new Error('系统备份读取核对失败');
  }
  return bytes;
}

export function assertSystemRestoreAllowed(confirmation: string): void {
  if (runtimeOwnsDirectory()) {
    if (!['MAINTENANCE', 'RECOVERING'].includes(maintenanceStatus().state)) throw new MaintenanceError('全站恢复需要先进入已排空的维护状态');
  } else {
    if (process.env.MAINTENANCE_MODE !== 'true') throw new Error('全站恢复只允许在 MAINTENANCE_MODE=true 时执行');
    if (process.env.BACKGROUND_JOBS_ENABLED === 'true') throw new Error('全站恢复前必须关闭后台任务并重启到维护模式');
    if (process.env.ANDROID_PUSH_ENABLED === 'true') throw new Error('全站恢复前必须关闭 Android Push 扫描并重启到维护模式');
  }
  if (confirmation !== 'RESTORE AI CALENDAR') throw new Error('恢复确认文字不正确');
}

type RestoreOperation = { id: string; inputDigest: string };

export function restoreSystemSnapshot(buffer: Buffer, confirmation: string, operation?: RestoreOperation): void {
  return withSynchronousStorageAccess(DATA_DIR, () => restoreSystemSnapshotExclusive(buffer, confirmation, operation));
}

function restoreSystemSnapshotExclusive(buffer: Buffer, confirmation: string, operation?: RestoreOperation): void {
  assertSystemRestoreAllowed(confirmation);
  if (operation && (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(operation.id) || !validDigest(operation.inputDigest))) {
    throw new Error('恢复操作身份不正确');
  }
  const password = process.env.BACKUP_ENCRYPTION_KEY;
  if (!password) throw new Error('恢复需要由所有者提供 BACKUP_ENCRYPTION_KEY');
  const payload = decryptBackup<SystemBackupPayload>(buffer, password);
  if (payload?.format !== 'aicalendar-system' || (payload.version !== FORMAT_VERSION && payload.version !== SYSTEM_BACKUP_VERSION)) {
    throw new Error('系统备份版本不正确');
  }
  const completeSnapshot = payload.version === SYSTEM_BACKUP_VERSION ? payload : undefined;
  const restoreMarker = path.join(DATA_DIR, SYSTEM_RESTORE_JOURNAL);
  if (readRestoreDecision(DATA_DIR)) throw new Error('已有未完成的系统恢复，必须先重启以处理恢复日志');
  const vaultRoot = path.join(DATA_DIR, VAULT_DIRECTORY);
  if (completeSnapshot && fs.existsSync(path.join(vaultRoot, 'key'))) {
    throw new Error('目标仍保有本机凭据密钥文件，请使用干净恢复目录并由所有者提供对应密钥');
  }
  // An idempotent retry must not reuse a previous attempt's recovery paths.
  const transactionId = crypto.randomUUID();
  const operationId = operation?.id ?? transactionId;
  const databaseFiles = SYSTEM_DATABASES.map(name => {
    const base64 = payload.databases?.[name];
    if (typeof base64 !== 'string') throw new Error(`系统备份缺少 ${name}`);
    let restored:Buffer = Buffer.from(base64, 'base64');
    if (restored.length < 100 || restored.subarray(0, 16).toString('binary') !== 'SQLite format 3\u0000') {
      throw new Error(`系统备份中的 ${name} 不是有效的 SQLite 数据库`);
    }
    if(name==='chat.db')restored=sanitizeAndroidPushBackup(restored);
    return {
      name,
      restored,
      target: path.join(DATA_DIR, name),
      temp: path.join(DATA_DIR, `.${name}.restore-${transactionId}`),
      previous: path.join(DATA_DIR, `.${name}.pre-restore-${transactionId}`),
    };
  });
  if (completeSnapshot) {
    const [chat, ...otherDatabases] = databaseFiles;
    const dependencies = inspectBackupDatabase(chat.name, chat.restored);
    for (const file of otherDatabases) inspectBackupDatabase(file.name, file.restored);
    validateSystemBackupManifest(completeSnapshot, completeSnapshot.manifest, password, dependencies);
  }

  if (operation) {
    const receipt = prepareOperation(SYSTEM_RESTORE_OWNER, SYSTEM_RESTORE_SCOPE, operation.id, operation.inputDigest);
    if (receipt.state === 'committed') return;
    const chat = databaseFiles[0];
    chat.restored = writeRestoredOperationReceipt(chat.restored, SYSTEM_RESTORE_OWNER, SYSTEM_RESTORE_SCOPE,
      operation.id, operation.inputDigest);
  }
  const attachmentRoot = path.resolve(attachmentService.attachmentsRoot());
  const resolvedDataDir = path.resolve(DATA_DIR);
  if (!attachmentRoot.startsWith(resolvedDataDir + path.sep)) throw new Error('附件目录不在数据目录内，拒绝恢复');
  const attachmentTemp = path.join(resolvedDataDir, `.attachments.restore-${transactionId}`);
  const attachmentPrevious = path.join(resolvedDataDir, `.attachments.pre-restore-${transactionId}`);
  const reportMediaRoot = path.resolve(dailyReportMediaRoot());
  if (!reportMediaRoot.startsWith(resolvedDataDir + path.sep)) throw new Error('日报图片目录不在数据目录内，拒绝恢复');
  const reportMediaTemp = path.join(resolvedDataDir, `.daily-report-media.restore-${transactionId}`);
  const reportMediaPrevious = path.join(resolvedDataDir, `.daily-report-media.pre-restore-${transactionId}`);
  const mediaFiles = payload.dailyReportMedia;
  if (mediaFiles !== undefined && !Array.isArray(mediaFiles)) throw new Error('系统备份日报图片清单不正确');
  const shouldRestoreMedia = mediaFiles !== undefined;
  const bridgeRoot = path.join(resolvedDataDir, 'caldav-bridge');
  const bridgeTemp = path.join(resolvedDataDir, `.caldav-bridge.restore-${transactionId}`);
  const bridgePrevious = path.join(resolvedDataDir, `.caldav-bridge.pre-restore-${transactionId}`);
  const shouldRestoreBridge = payload.caldavBridge !== undefined;
  const vaultTemp = path.join(DATA_DIR, `.${VAULT_DIRECTORY}.restore-${transactionId}`);
  const vaultPrevious = path.join(DATA_DIR, `.${VAULT_DIRECTORY}.pre-restore-${transactionId}`);
  let prepared: Buffer | undefined;
  let safety: LocalSnapshot;
  let committed = false;
  let clean = false;
  let uncertain = false;
  const owned = new Set<string>();
  const previousCopies = new Set<string>();
  const image = restoreImagePlan(resolvedDataDir);
  const createDirectory = (folder: string) => {
    fs.mkdirSync(folder, { mode: 0o700 });
    owned.add(folder);
  };
  function stage(file: string, data: Buffer | string) {
    image.add(file, data);
    fs.writeFileSync(file, data, { mode: 0o600, flag: 'wx' });
  }
  function publish(bytes: Buffer) {
    atomicWriteFile(restoreMarker, bytes);
    try { readRestoreDecision(DATA_DIR, bytes); }
    catch (error) { throw new DurabilityUnknown(error, operationId); }
    return bytes;
  }

  try {
    if (shouldRestoreBridge) {
      if (!payload.caldavBridge || typeof payload.caldavBridge !== 'object' || Array.isArray(payload.caldavBridge)
        || Object.keys(payload.caldavBridge).some(name => completeSnapshot ? !archivedBridgeFile(name) : !['state.json', 'control.json'].includes(name))) {
        throw new Error('CalDAV 备份结构不正确');
      }
      createDirectory(bridgeTemp);
      for (const [name, content] of Object.entries(payload.caldavBridge)) {
        if (typeof content !== 'string' || Buffer.byteLength(content) > 1024 * 1024) throw new Error('CalDAV 备份大小不正确');
        JSON.parse(content);
        if (name !== 'control.json') stage(path.join(bridgeTemp, name), content);
      }
      stage(path.join(bridgeTemp, 'control.json'), JSON.stringify({ version: 1, enabled: false, failures: 0, lastError: 'RESTORE_REVIEW_REQUIRED' }));
    }
    for (const file of databaseFiles) {
      stage(file.temp, file.restored);
      owned.add(file.temp);
    }
    createDirectory(attachmentTemp);
    if (!Array.isArray(payload.files)) throw new Error('系统备份附件清单不正确');
    const attachmentPaths = new Set<string>();
    for (const file of payload.files) {
      if (!file || typeof file.relativePath !== 'string' || typeof file.base64 !== 'string') {
        throw new Error('系统备份附件记录不正确');
      }
      const target = path.resolve(attachmentTemp, file.relativePath);
      if (!target.startsWith(path.resolve(attachmentTemp) + path.sep) || attachmentPaths.has(target)) {
        throw new Error('系统备份包含不安全或重复的附件路径');
      }
      attachmentPaths.add(target);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      stage(target, Buffer.from(file.base64, 'base64'));
    }
    if (shouldRestoreMedia) {
      createDirectory(reportMediaTemp);
      const mediaPaths = new Set<string>();
      for (const file of mediaFiles || []) {
        if (!file || typeof file.relativePath !== 'string' || typeof file.base64 !== 'string') {
          throw new Error('系统备份日报图片记录不正确');
        }
        const target = path.resolve(reportMediaTemp, file.relativePath);
        if (!target.startsWith(path.resolve(reportMediaTemp) + path.sep) || mediaPaths.has(target)) {
          throw new Error('系统备份包含不安全或重复的日报图片路径');
        }
        mediaPaths.add(target);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        stage(target, Buffer.from(file.base64, 'base64'));
      }
    }

    if (completeSnapshot) {
      createDirectory(vaultTemp);
      for (const file of completeSnapshot.vaultFiles) {
        const filePath = path.join(vaultTemp, file.relativePath);
        const bytes = Buffer.from(file.base64, 'base64');
        image.add(filePath, bytes);
        atomicWriteFile(filePath, bytes);
      }
    }

    // Validate and stage the archive before backing up the target and switching directories.
    const targets = [
      ...databaseFiles,
      { target: attachmentRoot, temp: attachmentTemp, previous: attachmentPrevious },
      ...(shouldRestoreMedia ? [{ target: reportMediaRoot, temp: reportMediaTemp, previous: reportMediaPrevious }] : []),
      ...(shouldRestoreBridge ? [{ target: bridgeRoot, temp: bridgeTemp, previous: bridgePrevious }] : []),
      ...(completeSnapshot ? [{ target: vaultRoot, temp: vaultTemp, previous: vaultPrevious }] : []),
    ];
    const staged = targets.map(({ temp, previous }) => {
      if (pathEntryExists(previous)) throw new Error('全站恢复副本已存在');
      const after = restoreFingerprint(temp, true);
      if (!after || after !== image.fingerprint(temp)) throw new Error('全站恢复暂存内容与备份不一致');
      return after;
    });
    // V1 never transacted the vault and can omit the bridge.
    if (!completeSnapshot) pauseForRestoreSync();
    safety = createSystemSnapshotExclusive(false);
    const entries: RestoreEntry[] = targets.map(({ target, previous }, index) => {
      const before = restoreFingerprint(target, true);
      const after = staged[index];
      return { target: path.basename(target), previous: path.basename(previous), existed: before !== null, before, after };
    });
    const decision = { operationId, generation: transactionId, archiveVersion: payload.version, entries };
    prepared = publish(encodeRestoreDecision({ ...decision, phase: 'prepared' }));
    for (const [index, file] of targets.entries()) {
      if (entries[index].existed) {
        fs.renameSync(file.target, file.previous);
        previousCopies.add(file.previous);
      }
    }
    // Preserve old names before making any new files live.
    try { syncPath(DATA_DIR, true); } catch (error) { throw new DurabilityUnknown(error); }
    for (const file of targets) {
      fs.renameSync(file.temp, file.target);
      owned.delete(file.temp);
    }
    try { syncPath(DATA_DIR, true); } catch (error) { throw new DurabilityUnknown(error); }
    for (const [index, file] of targets.entries()) {
      if (restoreFingerprint(file.target) !== entries[index].after || restoreFingerprint(file.previous) !== entries[index].before) {
        throw new DurabilityUnknown(new Error('全站恢复提交前复核失败'), operationId);
      }
    }
    verifyPublishedSnapshot(safety);
    readRestoreDecision(DATA_DIR, prepared);
    publish(encodeRestoreDecision({ ...decision, phase: 'committed' }));
    committed = true;
    blockPersistenceUntilRestart();
    try { removeDecision(restoreMarker); clean = true; }
    catch (error) {
      if (error instanceof DurabilityUnknown) throw error;
      // The committed decision still exists and will be cleaned at startup.
      console.warn('[Backup] 全站恢复已提交，恢复日志等待重启清理');
    }
  } catch (error) {
    if (error instanceof DurabilityUnknown || committed) {
      uncertain = true;
      blockPersistenceUntilRestart('STORAGE_DURABILITY_UNKNOWN');
      throw new DurabilityUnknown(error, operationId);
    }
    if (prepared) {
      try { recoverSystemRestore(DATA_DIR, prepared); }
      catch (rollbackError) {
        uncertain = true;
        blockPersistenceUntilRestart('STORAGE_DURABILITY_UNKNOWN');
        throw new DurabilityUnknown(rollbackError, operationId);
      }
    }
    throw error;
  } finally {
    if (!uncertain) {
      for (const file of owned) {
        try { fs.rmSync(file, { recursive: true, force: true }); }
        catch { console.warn('[Backup] 无法清理本次全站恢复的暂存内容'); }
      }
    }
  }

  if (!clean) return;
  try {
    rotateLocalSnapshots(safety.receipt.filename);
    // Re-read the actual safety file after the durable decision and rotation.
    // A cache hit or a successful commit alone never licenses deleting the old state.
    checkSnapshot(safety.receipt.path, safety.expected);
  } catch {
    console.warn('[Backup] 恢复已提交，系统备份轮换或复验失败，已保留整代恢复前副本，请人工核对');
    return;
  }
  for (const file of previousCopies) {
    try { fs.rmSync(file, { recursive: true, force: true }); }
    catch { console.warn('[Backup] 无法清理本次全站恢复的旧副本'); }
  }
}

class OssRequestError extends Error {}
class OssReviewRequired extends OssRequestError {}

// The deadline belongs to the batch. Socket inactivity timeouts alone miss a
// stalled connection, a slow response or a succession of slow objects.
function requestOss(signal: AbortSignal, options: https.RequestOptions, data?: Buffer): Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    let finished = false;
    const cancel = () => finish(new OssRequestError('已取消或超时'));
    const finish = (error?: OssRequestError) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      if (error) {
        reject(error);
        request.destroy();
      } else resolve();
    };
    const fail = () => finish(new OssRequestError('连接或响应中断'));
    const request = https.request(options, response => {
      response.on('error', fail);
      if (finished) { response.destroy(); return; }
      response.once('aborted', fail);
      response.once('end', () => {
        if (!response.complete) return fail();
        const code = response.statusCode ?? 0;
        if ((code >= 200 && code < 300) || (options.method === 'DELETE' && code === 404)) finish();
        else finish(new OssRequestError('HTTP ' + code));
      });
      response.once('close', fail);
      response.resume();
    });
    const timer = setTimeout(() => finish(new OssRequestError('请求超时')), data ? OSS_PUT_MS : OSS_CLEANUP_MS);
    request.on('error', fail);
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) return cancel();
    try { request.end(data); }
    catch { fail(); }
  });
}

function uploadOss(signal: AbortSignal, objectKey: string, data: Buffer): Promise<void> {
  const bucket = process.env.OSS_BUCKET!;
  const endpoint = process.env.OSS_ENDPOINT!.replace(/^https?:\/\//, '').replace(/\/$/, '');
  const accessKeyId = process.env.OSS_ACCESS_KEY_ID!;
  const accessKeySecret = process.env.OSS_ACCESS_KEY_SECRET!;
  const date = new Date().toUTCString();
  const contentType = 'application/octet-stream';
  const resource = '/' + bucket + '/' + objectKey;
  const stringToSign = ['PUT', '', contentType, date, resource].join('\n');
  const signature = crypto.createHmac('sha1', accessKeySecret).update(stringToSign).digest('base64');
  return requestOss(signal, {
    hostname: bucket + '.' + endpoint,
    path: '/' + objectKey.split('/').map(encodeURIComponent).join('/'),
    method: 'PUT',
    headers: {
      Authorization: 'OSS ' + accessKeyId + ':' + signature,
      Date: date,
      'Content-Type': contentType,
      'Content-Length': data.length,
    },
  }, data);
}

function deleteOss(signal: AbortSignal, objectKey: string): Promise<void> {
  const bucket = process.env.OSS_BUCKET!;
  const endpoint = process.env.OSS_ENDPOINT!.replace(/^https?:\/\//, '').replace(/\/$/, '');
  const accessKeyId = process.env.OSS_ACCESS_KEY_ID!;
  const accessKeySecret = process.env.OSS_ACCESS_KEY_SECRET!;
  const date = new Date().toUTCString();
  const resource = '/' + bucket + '/' + objectKey;
  const signature = crypto.createHmac('sha1', accessKeySecret).update(['DELETE', '', '', date, resource].join('\n')).digest('base64');
  return requestOss(signal, {
    hostname: bucket + '.' + endpoint,
    path: '/' + objectKey.split('/').map(encodeURIComponent).join('/'),
    method: 'DELETE',
    headers: { Authorization: 'OSS ' + accessKeyId + ':' + signature, Date: date },
  });
}
