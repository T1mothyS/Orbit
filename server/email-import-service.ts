import { canStartWriter, MaintenanceError } from './runtime/maintenance.js';
import { DurabilityUnknown, withPersistenceTransaction } from './persistence.js';
import type { MailboxLockObject } from 'imapflow';
import { watchImap } from './runtime/imap-session.js';
import { OptionalModuleError } from './runtime/optional-module.js';
import { AiExecutionError } from './ai-execution.js';
import { loadMailReaders } from './runtime/mail-readers.js';
import * as activityStore from './activity-store.js';
import { parseAiImport } from './ai-import-service.js';
import { getUserById } from './database/queries/accounts.js';

let polling = false;

export type EmailImportPollStatus = 'success' | 'no_match' | 'unconfigured' | 'busy' | 'error';

export interface EmailImportPollResult {
  status: EmailImportPollStatus;
  scanned: number;
  matched: number;
  processed: number;
  failed: number;
  message: string;
}

export function extractEmailImportToken(subject: string): string | null {
  return subject.match(/\[AI-IMPORT\s+([a-f0-9]{32})\]/i)?.[1] || null;
}

function result(status: EmailImportPollStatus, message: string, values: Partial<EmailImportPollResult> = {}): EmailImportPollResult {
  return {
    status,
    scanned: values.scanned || 0,
    matched: values.matched || 0,
    processed: values.processed || 0,
    failed: values.failed || 0,
    message,
  };
}

class ImportTargetError extends Error {}

function importFailure(error: unknown) {
  if (error instanceof ImportTargetError) return error.message;
  if (error instanceof AiExecutionError) {
    if (error.stage === 'connection' && error.message.startsWith('ChatGPT 仅限手动使用')) {
      return 'ChatGPT 仅限手动使用，请为邮件导入选择其他连接';
    }
    return '请检查邮件导入的模型连接和授权，稍后重试';
  }
  return '请核对邮件内容，稍后重试';
}

export async function pollEmailImports(options: {
  // Kept for callers compiled against the old polling signature.
  resolveCredential?: (userId: string) => { apiKey: string; baseUrl?: string | null; model: string } | null;
  onlyUserId?: string;
  log?: (message: string, error?: unknown, warning?: 'EMAIL_IMPORT_FLAG_UNCONFIRMED' | 'EMAIL_IMPORT_PAUSED') => void;
}): Promise<EmailImportPollResult> {
  if (polling) return result('busy', '邮箱正在检查中，请稍后再试');
  if (!process.env.IMAP_PASS || !process.env.IMAP_USER) {
    return result('unconfigured', '服务端尚未配置 IMAP_USER 和 IMAP_PASS');
  }

  polling = true;
  let scanned = 0;
  let matched = 0;
  let processed = 0;
  let failed = 0;
  const failures = new Set<string>();
  let missedFlag = false;
  let interrupted = false;

  function finish(warning = '', requiredStatus?: 'error' | 'busy') {
    const counts = { scanned, matched, processed, failed };
    const notes = [
      failed ? '部分邮件未完成处理' : '',
      ...failures,
      missedFlag ? '部分原邮件未能确认已标为已读' : '',
    ].filter(Boolean);
    const summary = `已生成 ${processed} 个待确认草稿`;
    if (requiredStatus) {
      if (processed) notes.unshift('此前' + summary);
      return result(requiredStatus, [warning, ...notes].join('。'), counts);
    }
    if (warning) notes.push(warning);
    if (processed) return result('success', [summary, ...notes].join('。'), counts);
    if (notes.length) return result('error', notes.join('。'), counts);
    return result('no_match', matched ? '匹配邮件已经处理过，没有生成新的草稿' : '没有找到包含当前导入令牌的未读邮件', counts);
  }

  function checkPolling() {
    if (!canStartWriter()) throw new MaintenanceError();
  }

  try {
    checkPolling();
    const { ImapFlow, simpleParser } = await loadMailReaders();
    checkPolling();
    const client = new ImapFlow({
      host: process.env.IMAP_HOST || 'imap.163.com',
      port: Number(process.env.IMAP_PORT || 993),
      secure: true,
      auth: { user: process.env.IMAP_USER, pass: process.env.IMAP_PASS },
      logger: false,
    });
    const session = watchImap(client);
    let lock: MailboxLockObject | undefined;
    let connected = false;
    try {
      await session.wait(30_000, async () => {
        checkPolling();
        await client.connect();
        if (session.stopped && client.usable) client.close();
      });
      connected = true;
      await session.wait(30_000, async () => {
        checkPolling();
        const granted = await client.getMailboxLock('INBOX');
        if (session.stopped) granted.release();
        else lock = granted;
      });
      // Finish fetchAll before flag changes so two IMAP commands cannot wait on each other.
      const messages = await session.wait(120_000, () => {
        checkPolling();
        return client.fetchAll({ seen: false }, { uid: true, envelope: true, source: true });
      });
      checkPolling();
      for (const message of messages) {
        session.check();
        checkPolling();
        scanned++;
        const token = extractEmailImportToken(message.envelope?.subject || '');
        const source = message.source;
        if (!token || !source) continue;
        const userId = activityStore.findUserByImportToken(token);
        if (!userId || (options.onlyUserId && userId !== options.onlyUserId)) continue;
        matched++;

        const checkTarget = () => {
          checkPolling();
          const owner = getUserById(userId);
          if (!owner || owner.disabled) throw new ImportTargetError('账号已停用或不可用');
          if (activityStore.findUserByImportToken(token) !== userId) {
            throw new ImportTargetError('邮箱导入已关闭或标记已更新，请核对后重试');
          }
        };
        try {
          const parsed = await session.wait(30_000, () => simpleParser(source),
            new ImportTargetError('邮件解析超时，请稍后重试'));
          session.check();
          const messageId = parsed.messageId || message.envelope?.messageId || 'uid:' + message.uid;
          checkTarget();
          if (!activityStore.isEmailProcessed(messageId, userId)) {
            const images = (parsed.attachments || [])
              .filter(item => ['image/jpeg', 'image/png', 'image/webp'].includes(item.contentType) && item.content.length <= 8 * 1024 * 1024)
              .slice(0, 3)
              .map(item => ({
                name: item.filename || 'email-image',
                mimeType: item.contentType as 'image/jpeg' | 'image/png' | 'image/webp',
                base64: item.content.toString('base64'),
              }));
            const text = [parsed.subject, parsed.text].filter(Boolean).join('\n\n').slice(0, 20_000);
            // No new AI call after disconnect. Once started, keep the writer
            // and settle its result before returning. IMAP is no longer needed
            // to save an authorized result and avoid repeating a paid call.
            session.check();
            const draft = await parseAiImport({ userId, feature: 'email_import', text, images });
            checkTarget();
            withPersistenceTransaction(() => {
              checkTarget();
              const record = activityStore.createAiImport({ userId, sourceType: 'email', inputText: text, draft });
              activityStore.markEmailProcessed(messageId, userId, record.id);
            });
            processed++;
            options.log?.('邮箱导入草稿已生成');
          }
        } catch (error) {
          if (error instanceof DurabilityUnknown || error instanceof MaintenanceError) throw error;
          failed++;
          if (session.stopped && !(error instanceof ImportTargetError || error instanceof AiExecutionError)) {
            throw error;
          }
          const message = importFailure(error);
          failures.add(message);
          options.log?.('邮箱导入邮件处理失败', new Error(message));
          session.check();
          continue;
        }

        // Only acknowledge an existing or committed claim. A failed flag update
        // cannot undo a draft and must never cause a new one on the next poll.
        let acknowledged = false;
        try {
          acknowledged = await session.wait(15_000, () => {
            checkTarget();
            return client.messageFlagsAdd(message.uid, ['\\Seen'], { uid: true });
          });
        } catch (error) {
          if (error instanceof DurabilityUnknown || error instanceof MaintenanceError) throw error;
        } finally {
          if (!acknowledged) {
            missedFlag = true;
            options.log?.('邮件已处理，原邮件的已读状态未能确认', undefined, 'EMAIL_IMPORT_FLAG_UNCONFIRMED');
          }
        }
        session.check();
      }
    } finally {
      try { lock?.release(); } catch { session.stop(); }
      if (connected && !session.stopped) {
        try { await session.wait(15_000, session.logout); } catch { session.stop(); }
      }
      // An exception from the poll skips the check below. Distinguish a
      // failed session from our own close before login in maintenance.
      interrupted = session.stopped;
      if (!connected) session.stop();
    }
    session.check();
    return finish();
  } catch (error) {
    if (error instanceof DurabilityUnknown) {
      const message = '草稿保存状态待核对，请检查存储恢复结果后再试';
      options.log?.('邮箱自动导入失败', new Error(message));
      return finish(message, 'error');
    }
    if (error instanceof MaintenanceError) {
      const warning = processed ? '维护期间已暂停后续检查' : '系统维护中，请稍后再试';
      options.log?.(warning, undefined, 'EMAIL_IMPORT_PAUSED');
      if (interrupted) {
        const message = '邮箱检查中断，请稍后重试';
        options.log?.('邮箱自动导入失败', new Error(message));
        failures.add(message);
      }
      return finish(warning, processed ? undefined : 'busy');
    }
    const message = error instanceof OptionalModuleError ? '邮箱读取暂不可用，请稍后重试' : '邮箱检查中断，请稍后重试';
    options.log?.('邮箱自动导入失败', new Error(message));
    return finish(message);
  } finally {
    polling = false;
  }
}
