import * as activity from './activity-store.js';
import * as db from './db.js';
import * as schedules from './schedule-store.js';
import * as reminders from './reminder-store.js';
import { createSystemSnapshot } from './backup-service.js';
import { cleanAccountFiles, planAccountFileCleanup, type CleanupFile } from './account-file-cleanup.js';
import { executeOnce, lookupOperation, operationDigest, OperationConflict } from './operation-service.js';
import { getOperationReceipt, updateCommittedOperationResult } from './database/queries/operations.js';
import { DurabilityUnknown } from './persistence.js';
import { assertExclusiveStorageAccess } from './runtime/maintenance.js';

export const ADMIN_ACCOUNT_SCOPE = 'admin-account-change';
export const accountOperationId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
type Action = 'delete' | 'clear';

export class AccountChangeError extends Error {
  constructor(readonly status: number, message: string, readonly state?: 'uncommitted') { super(message); }
}

type Receipt = {
  action: Action;
  targetUserId: string;
  backup: string;
  scheduleData: ReturnType<typeof schedules.deleteUserScheduleData>;
  deletedReminderTasks: number;
  activityData: Omit<ReturnType<typeof activity.deleteUserActivity>, 'attachments'> & { attachments: number };
  clearedSessions?: number;
  files: CleanupFile[];
};

function publicReceipt(operationId: string, receipt: Receipt, progressFailed = false) {
  const { files, ...result } = receipt;
  const counts = { pending: 0, removed: 0, missing: 0, retained: 0, rejected: 0 };
  const codes = new Set<string>();
  let deletedAttachmentFiles = 0;
  for (const file of files) {
    counts[file.state]++;
    if (file.code) codes.add(file.code);
    if (file.kind === 'attachment' && file.state === 'removed') deletedAttachmentFiles++;
  }
  if (progressFailed) codes.add('CLEANUP_PROGRESS_PENDING');
  const status = progressFailed || counts.pending ? 'pending' : counts.rejected ? 'attention_required' : 'complete';
  return {
    success: true, state: 'committed', operationId, ...result, deletedAttachmentFiles,
    cleanup: { status, ...counts, codes: [...codes].sort() },
  };
}

export function accountChangeStatus(actorId: string, operationId: string) {
  const receipt = lookupOperation(actorId, ADMIN_ACCOUNT_SCOPE, operationId);
  if (receipt.state === 'committed') return publicReceipt(operationId, receipt.result as Receipt);
  return { state: receipt.state, operationId };
}

export function changeAccountData(actorId: string, targetUserId: string, action: Action, confirmEmail: string, operationId: string) {
  assertExclusiveStorageAccess();
  const actor = db.getUserById(actorId);
  if (actor?.role !== 'admin' || actor.disabled) throw new AccountChangeError(403, '此操作需要管理员权限');
  const confirmation = confirmEmail.trim().toLowerCase();
  const fingerprint = operationDigest({ targetUserId, action, confirmation });
  const existing = lookupOperation(actorId, ADMIN_ACCOUNT_SCOPE, operationId, fingerprint);
  let receipt: Receipt;
  if (existing.state === 'committed') {
    receipt = existing.result as Receipt;
  } else {
    if (targetUserId === actorId) throw new AccountChangeError(403, '无法操作自己的管理员账号');
    const target = db.getUserById(targetUserId);
    if (!target) throw new AccountChangeError(404, '用户不存在');
    if (target.role === 'admin') throw new AccountChangeError(403, '无法操作管理员账号');
    if (confirmation !== target.email.toLowerCase()) throw new AccountChangeError(400, '确认邮箱不匹配，操作已取消');
    let backup: string;
    try { backup = createSystemSnapshot().filename; }
    catch { throw new AccountChangeError(503, '全站安全备份未完成，用户数据保持原状'); }
    const files = planAccountFileCleanup(targetUserId);

    try {
      receipt = executeOnce(actorId, ADMIN_ACCOUNT_SCOPE, operationId, () => {
        const scheduleData = schedules.deleteUserScheduleData(targetUserId);
        const deletedReminderTasks = reminders.deleteReminderTasksByUser(targetUserId);
        const { attachments, ...activityData } = activity.deleteUserActivity(targetUserId);
        let clearedSessions: number | undefined;
        if (action === 'delete') {
          if (!db.deleteUser(targetUserId)) throw new AccountChangeError(404, '用户不存在');
        } else {
          clearedSessions = db.clearUserData(targetUserId).sessions;
        }
        return { action, targetUserId, backup, scheduleData, deletedReminderTasks,
          activityData: { ...activityData, attachments: attachments.length }, clearedSessions, files };
      }, fingerprint);
    } catch (error) {
      if (error instanceof OperationConflict || error instanceof DurabilityUnknown || error instanceof AccountChangeError) throw error;
      const verified = lookupOperation(actorId, ADMIN_ACCOUNT_SCOPE, operationId, fingerprint);
      if (verified.state === 'uncommitted') throw new AccountChangeError(503, '账户变更未提交，可以使用原操作 ID 重试', 'uncommitted');
      throw new DurabilityUnknown(error, operationId);
    }
  }
  return finishCleanup(actorId, operationId, fingerprint, receipt);
}

export function resumeAccountCleanup(actorId: string, operationId: string) {
  assertExclusiveStorageAccess();
  const receipt = lookupOperation(actorId, ADMIN_ACCOUNT_SCOPE, operationId);
  if (receipt.state !== 'committed') throw new AccountChangeError(409, '此操作尚无可执行的文件清理回执');
  const fingerprint = getOperationReceipt(actorId, ADMIN_ACCOUNT_SCOPE, operationId)?.input_digest;
  if (!fingerprint) throw new DurabilityUnknown(new Error('操作摘要缺失'), operationId);
  return finishCleanup(actorId, operationId, fingerprint, receipt.result as Receipt);
}

function finishCleanup(actorId: string, operationId: string, fingerprint: string, receipt: Receipt) {
  if (!receipt.files.some(file => file.state === 'pending')) return publicReceipt(operationId, receipt);
  try {
    const files = cleanAccountFiles(receipt.files);
    const progressed = { ...receipt, files };
    if (JSON.stringify(receipt.files) !== JSON.stringify(files)) {
      updateCommittedOperationResult(actorId, ADMIN_ACCOUNT_SCOPE, operationId, fingerprint, progressed);
    }
    return publicReceipt(operationId, progressed);
  } catch {
    // The first receipt remains durable. Later replays only resume file cleanup.
    return publicReceipt(operationId, receipt, true);
  }
}
