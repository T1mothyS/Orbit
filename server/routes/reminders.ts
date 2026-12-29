import { writerRouter as Router } from '../runtime/http-writers.js';
import type { createAuth } from '../auth.js';
import { type JwtPayload } from '../auth.js';
import { describeErrorData } from '../runtime/logging.js';
import { withPersistenceTransaction } from '../persistence.js';
import * as reminderStore from '../reminder-store.js';
import * as reminderCalendarSync from '../reminder-calendar-sync.js';
import { sendReminderTestEmail, summarizeEmailSendResult } from '../email-service.js';
import { registerReminderCompletion } from '../reminder-completion-service.js';
import { addLog } from '../log-service.js';
import * as db from '../db.js';
import { checkReminderConfig, checkReminderRevision, normaliseReminderConfig, normaliseReminderPatch } from '../reminder-input.js';

export function createRemindersRouter({ authenticate }: Pick<ReturnType<typeof createAuth>, 'authenticate'>) {
  const app = Router();
  app.get("/api/cycle-reminders", authenticate, (req, res) => {
    try {
      const userId = (req as any).user.userId;
      const tasks = reminderStore.listReminderTasks(userId, 'read');
      res.json({
        tasks,
        stats: reminderStore.getReminderStats(userId, tasks),
      });
    } catch (error: any) {
      res.status(500).json({ error: error?.message || '获取周期提醒失败' });
    }
  });

  app.get("/api/cycle-reminder-templates", authenticate, (_req, res) => {
    res.json({ templates: [
      { key: 'subscription', name: '订阅续费', frequency: 'monthly', reminderOffsets: [7, 1], icon: 'RefreshCw' },
      { key: 'insurance', name: '保险', frequency: 'yearly', reminderOffsets: [30, 7, 1], icon: 'ShieldCheck' },
      { key: 'document', name: '证件', frequency: 'once', reminderOffsets: [90, 30, 7], icon: 'BadgeCheck' },
      { key: 'membership', name: '会员', frequency: 'yearly', reminderOffsets: [14, 3, 1], icon: 'Crown' },
      { key: 'rent', name: '房租', frequency: 'monthly', reminderOffsets: [3, 1, 0], icon: 'House' },
      { key: 'utilities', name: '水电账单', frequency: 'monthly', reminderOffsets: [3, 1, 0], icon: 'ReceiptText' },
      { key: 'vehicle_inspection', name: '车辆年检', frequency: 'yearly', reminderOffsets: [30, 7, 1], icon: 'Car' },
      { key: 'custom', name: '自定义事务', frequency: 'once', reminderOffsets: [7, 1], icon: 'Settings2' },
    ] });
  });

  app.post("/api/cycle-reminders", authenticate, (req, res) => {
    try {
      const userId = (req as any).user.userId;
      const type = req.body.type as reminderStore.ReminderTaskType;
      if (type !== 'credit_card' && type !== 'sim' && type !== 'generic') {
        return res.status(400).json({ error: '任务类型不正确' });
      }
      checkReminderConfig(type, req.body.config ?? {});
      const input = {
        userId,
        type,
        name: String(req.body.name || ''),
        timezone: reminderStore.DEFAULT_CYCLE_REMINDER_TIMEZONE,
        config: normaliseReminderConfig(type, req.body.config),
      };
      const task = withPersistenceTransaction(() => {
        const saved = reminderStore.createReminderTask(input);
        reminderCalendarSync.syncReminderTaskToCalendar(saved);
        return saved;
      });
      addLog('info', 'reminder', '创建周期提醒任务', { taskId: task.id, type });
      res.json({ task });
    } catch (error: any) {
      res.status(400).json({ error: error?.message || '创建周期提醒失败' });
    }
  });

  app.patch("/api/cycle-reminders/:id", authenticate, (req, res) => {
    try {
      const userId = (req as any).user.userId;
      const task = withPersistenceTransaction(() => {
        const current = reminderStore.readCurrentReminderSource(userId, req.params.id);
        if (!current) return null;
        checkReminderRevision(current.task, current.cycle, req.body);
        const updates = normaliseReminderPatch(current.task, req.body);
        const saved = reminderStore.updateReminderTask(req.params.id, userId, updates);
        if (!saved) throw new Error('更新周期提醒失败');
        const linked = reminderCalendarSync.syncReminderTaskToCalendar(saved);
        if (!linked && (saved.enabled || saved.currentCycle?.status === 'completed')) throw new Error('周期所属日历不一致');
        return saved;
      });
      if (!task) return res.status(404).json({ error: '周期提醒不存在' });
      res.json({ task });
    } catch (error: any) {
      if (error instanceof reminderStore.ReminderChanged) return res.status(409).json({ error: error.message });
      res.status(400).json({ error: error?.message || '更新周期提醒失败' });
    }
  });

  app.delete("/api/cycle-reminders/:id", authenticate, (req, res) => {
    try {
      const userId = (req as any).user.userId;
      const success = withPersistenceTransaction(() => {
        const current = reminderStore.readCurrentReminderSource(userId, req.params.id);
        if (current) checkReminderRevision(current.task, current.cycle, req.body ?? {});
        else if (req.body?.revision !== undefined || req.body?.expectedRevision !== undefined) return false;
        const cycles = reminderStore.getReminderHistory(req.params.id, userId);
        if (!reminderStore.deleteReminderTask(req.params.id, userId)) return false;
        reminderCalendarSync.deleteReminderSchedules(userId, cycles);
        return true;
      });
      if (!success) return res.status(404).json({ error: '周期提醒不存在' });
      addLog('warn', 'reminder', '删除周期提醒任务: ' + req.params.id);
      res.json({ success: true });
    } catch (error: any) {
      if (error instanceof reminderStore.ReminderChanged) return res.status(409).json({ error: error.message });
      res.status(400).json({ error: error?.message || '删除周期提醒失败' });
    }
  });

  app.post("/api/cycle-reminders/:id/complete", authenticate, (req, res) => {
    try {
      const userId = (req as any).user.userId;
      const result = registerReminderCompletion(userId, req.params.id, String(req.body.cycleId || ''), 'day', req.body);
      if (result.status !== 200) return res.status(result.status).json({ error: result.error });
      if (!result.replay) addLog('info', 'reminder', '标记周期提醒完成', { taskId: result.task.id });
      res.json({ task: result.task, completion: result.completion });
    } catch (error: any) {
      res.status(400).json({ error: error?.message || '保存完成状态失败，请重试' });
    }
  });

  app.get("/api/cycle-reminders/:id/history", authenticate, (req, res) => {
    const userId = (req as any).user.userId;
    const history = reminderStore.getReminderHistory(req.params.id, userId);
    res.json({ history });
  });

  app.post("/api/cycle-reminders/test-email", authenticate, async (req, res) => {
    try {
      const payload = (req as any).user as JwtPayload;
      const reminderEmail = db.getReminderEmail(payload.userId) || payload.email;
      const sendResult = await sendReminderTestEmail(reminderEmail);
      addLog('info', 'mail', '周期提醒测试邮件发送成功', {
        event: 'reminder_test_email_sent',
        userId: payload.userId,
        recipient: reminderEmail,
        ...summarizeEmailSendResult(sendResult),
      });
      res.json({ success: true });
    } catch (error: any) {
      addLog('error', 'mail', '周期提醒测试邮件发送失败', describeErrorData(error, {
        event: 'reminder_test_email_failed',
        userId: (req as any).user?.userId,
      }));
      res.status(500).json({ error: error?.message || '测试邮件发送失败' });
    }
  });

  // ============= AI 智能导入（草稿确认制） =============
  return app;
}
