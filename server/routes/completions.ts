import { writerRouter as Router } from '../runtime/http-writers.js';
import type { createAuth } from '../auth.js';
import { withPersistenceTransaction } from '../persistence.js';

import {
  registerScheduleCompletion, reopenScheduleCompletion, scheduleEditConflict, ScheduleCompletionConflict,
} from '../schedule-completion-service.js';
import { registerReminderCompletion, reopenReminderCompletion, reminderEditConflict } from '../reminder-completion-service.js';
import * as activityStore from '../activity-store.js';
import * as attachmentService from '../attachment-service.js';

function validId(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && !/[\0\uD800-\uDFFF]/u.test(value);
}

export function createCompletionsRouter({ authenticate }: Pick<ReturnType<typeof createAuth>, 'authenticate'>) {
  const app = Router();
  app.get("/api/history", authenticate, (req, res) => {
    const userId = (req as any).user.userId;
    const completions = activityStore.listCompletions(userId, {
      sourceType: req.query.sourceType ? String(req.query.sourceType) : undefined,
      sourceId: req.query.sourceId ? String(req.query.sourceId) : undefined,
      date: req.query.date ? String(req.query.date) : undefined,
    }).map(item => ({ ...item, attachments: activityStore.listAttachments(userId, item.id) }));
    res.json({ completions });
  });

  app.post("/api/completions", authenticate, (req, res) => {
    try {
      const userId = (req as any).user.userId;
      const { sourceType, sourceId, instanceId } = req.body || {};
      if (!validId(sourceId)) return res.status(400).json({ error: '事项编号不正确' });
      if (sourceType !== 'schedule' && sourceType !== 'reminder') return res.status(400).json({ error: '完成记录来源不正确' });
      if (sourceType === 'reminder' && !validId(instanceId)) return res.status(400).json({ error: '周期编号不能为空' });
      if (sourceType === 'schedule' && instanceId != null) return res.status(400).json({ error: '普通日程不接受周期编号' });
      const result = sourceType === 'schedule'
        ? registerScheduleCompletion(userId, sourceId, req.body)
        : registerReminderCompletion(userId, sourceId, instanceId, 'time', req.body);
      return result.status === 200
        ? res.json({ completion: result.completion })
        : res.status(result.status).json({ error: result.error });
    } catch (error: any) {
      if (error instanceof ScheduleCompletionConflict) return res.status(409).json({ error: error.message });
      res.status(400).json({ error: error?.message || '保存完成状态失败，请重试' });
    }
  });

  app.post("/api/completions/:id/reopen", authenticate, (req, res) => {
    try {
      const outcome = withPersistenceTransaction(() => {
        const userId = (req as any).user.userId;
        const current = activityStore.getCompletion(req.params.id, userId);
        if (!current) return { status: 404, body: { error: '完成记录不存在' } };
        const result = current.sourceType === 'schedule' ? reopenScheduleCompletion(current) : reopenReminderCompletion(current);
        return result.status === 200
          ? { status: 200, body: { completion: result.completion } }
          : { status: result.status, body: { error: result.error } };
      });
      res.status(outcome.status).json(outcome.body);
    } catch (error: any) {
      if (error instanceof ScheduleCompletionConflict) return res.status(409).json({ error: error.message });
      res.status(400).json({ error: error?.message || '保存完成状态失败，请重试' });
    }
  });

  app.put("/api/completions/:id", authenticate, (req, res) => {
    try {
      const userId = (req as any).user.userId;
      const outcome = withPersistenceTransaction(() => {
        const current = activityStore.getCompletion(req.params.id, userId);
        if (!current) return { status: 404, body: { error: '完成记录不存在' } };
        const blocked = current.sourceType === 'schedule'
          ? scheduleEditConflict(current, req.body)
          : reminderEditConflict(current, req.body);
        if (blocked) return { status: blocked.status, body: { error: blocked.error } };
        const completion = activityStore.updateCompletion(current.id, userId, {
          completedAt: req.body.completedAt ? String(req.body.completedAt) : undefined,
          note: req.body.note === undefined ? undefined : req.body.note === null ? null : String(req.body.note),
          amountCents: req.body.amountCents === undefined
            ? undefined
            : req.body.amountCents == null ? null : Number(req.body.amountCents),
          currency: req.body.currency === undefined ? undefined : String(req.body.currency),
          billDate: req.body.billDate === undefined ? undefined : req.body.billDate === null ? null : String(req.body.billDate),
        });
        if (!completion) return { status: 404, body: { error: '完成记录不存在' } };
        return { status: 200, body: { completion } };
      });
      res.status(outcome.status).json(outcome.body);
    } catch (error: any) {
      res.status(400).json({ error: error?.message || '修改完成记录失败' });
    }
  });

  app.post("/api/completions/:id/attachments", authenticate, (req, res) => {
    try {
      const userId = (req as any).user.userId;
      if (!activityStore.getCompletion(req.params.id, userId)) return res.status(404).json({ error: '完成记录不存在' });
      const files = Array.isArray(req.body.files) ? req.body.files : [];
      if (!files.length || files.length > 5) return res.status(400).json({ error: '请选择 1 到 5 个附件' });
      const attachments: activityStore.AttachmentRecord[] = [];
      try {
        for (const file of files) {
          attachments.push(attachmentService.saveBase64Attachment({
            userId,
            completionId: req.params.id,
            originalName: String(file.name || 'attachment'),
            mimeType: String(file.mimeType || ''),
            base64: String(file.base64 || ''),
          }));
        }
      } catch (error) {
        for (const attachment of attachments) {
          const removed = activityStore.deleteAttachment(attachment.id, userId);
          if (removed) attachmentService.deleteAttachmentFileIfUnused(removed);
        }
        throw error;
      }
      res.json({ attachments });
    } catch (error: any) {
      res.status(400).json({ error: error?.message || '上传附件失败' });
    }
  });

  app.get("/api/attachments/:id", authenticate, (req, res) => {
    try {
      const record = activityStore.getAttachment(req.params.id, (req as any).user.userId);
      if (!record) return res.status(404).json({ error: '附件不存在' });
      res.setHeader('Content-Type', record.mimeType);
      res.setHeader('Content-Disposition', 'inline; filename*=UTF-8\'\'' + encodeURIComponent(record.originalName));
      res.send(attachmentService.readAttachment(record));
    } catch (error: any) {
      res.status(404).json({ error: error?.message || '读取附件失败' });
    }
  });

  app.delete("/api/attachments/:id", authenticate, (req, res) => {
    const userId = (req as any).user.userId;
    const record = activityStore.deleteAttachment(req.params.id, userId);
    if (!record) return res.status(404).json({ error: '附件不存在' });
    attachmentService.deleteAttachmentFileIfUnused(record);
    res.json({ success: true });
  });

  // ============= 可读数据导出 =============
  return app;
}
