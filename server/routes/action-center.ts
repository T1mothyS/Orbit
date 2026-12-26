import { writerRouter as Router } from '../runtime/http-writers.js';
import type { createAuth } from '../auth.js';
import { type JwtPayload } from '../auth.js';
import { randomUUID } from 'node:crypto';
import { sendManualDigest } from '../manual-digest.js';

import { createTodayWidgetAccess, todayWidgetSnapshot } from '../today-widget.js';
import { getActionCenter } from '../action-center.js';
import { addLog } from '../log-service.js';
import { getDailyActionSnapshot } from '../daily-action.js';
import { isValidDateKey } from '../date-key.js';

export function createActionCenterRouter({ authenticate, JWT_SECRET }: Pick<ReturnType<typeof createAuth>, 'authenticate'> & { JWT_SECRET: string }) {
  const app = Router();
  app.get('/api/action-center/daily-action', authenticate, (req, res) => {
    const date = req.query.date;
    if (typeof date !== 'string' || (date !== 'today' && !isValidDateKey(date))) return res.status(400).json({ error: '日期格式不正确，请使用 YYYY-MM-DD 或 today' });
    try {
      res.setHeader('Cache-Control', 'private, no-store');
      res.json(getDailyActionSnapshot((req as any).user.userId, date));
    } catch {
      res.status(500).json({ error: '获取当日行动失败，请稍后重试' });
    }
  });
  app.get("/api/action-center", authenticate, (req, res) => {
    try {
      const userId = (req as any).user.userId;
      const upcomingDays = Number(req.query.upcomingDays || 7);
      res.setHeader('Cache-Control', 'private, no-store').json(getActionCenter(userId, upcomingDays));
    } catch (error: any) {
      res.status(500).json({ error: error?.message || '获取今日行动中心失败' });
    }
  });

  const widget = createTodayWidgetAccess(JWT_SECRET);
  app.post('/api/action-center/widget/access', authenticate, (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    const access = widget.issue((req as any).user as JwtPayload);
    if (!access) return res.status(401).json({ error: '请重新登录后同步小组件' });
    res.json(access);
  });
  app.get('/api/action-center/widget', (req, res, next) => {
    const authorization = req.get('Authorization') || '';
    if (!authorization.startsWith('OrbitWidget ')) return authenticate(req, res, next);
    const userId = widget.verify(authorization.slice('OrbitWidget '.length));
    if (!userId) return res.status(401).json({ error: '请打开 Orbit 更新小组件登录状态' });
    res.locals.widgetUserId = userId;
    next();
  }, (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.json(todayWidgetSnapshot(res.locals.widgetUserId || (req as any).user.userId));
  });

  app.post('/api/action-center/send-email', authenticate, async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    const operationId = (req.get('Idempotency-Key') ?? randomUUID()).toLowerCase();
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(operationId)) {
      return res.status(400).json({ error: '邮件操作编号无效' });
    }
    res.setHeader('X-Orbit-Operation-Id', operationId);
    const actor = (req as any).user as JwtPayload;
    try {
      const result = await sendManualDigest(actor, operationId, () => !req.aborted && !res.destroyed);
      const response = { ...result, operationId, inboxVerified: false };
      if (!result.replayed) {
        addLog(result.state === 'accepted' ? 'info' : 'warn', 'mail', '手动发送今日安排邮件', {
          event: result.state === 'accepted' ? 'manual_daily_email_sent' : 'manual_daily_email_result',
          userId: actor.userId, deliveryId: result.deliveryId, state: result.state,
        });
      }
      if (result.state === 'accepted') {
        return res.json({ ...response, success: true, message: '邮件服务已接受今日安排邮件，请查收。' });
      }
      const failures = {
        missing: [400, '没有绑定通知邮箱，请先在设置中配置。'],
        changed: [409, '发送条件已变化，本次未发送。请刷新后再试。'],
        sending: [409, '本次邮件正在处理，请稍后核对投递记录。'],
        unknown: [502, '邮件提交结果不明，请先核对投递记录和收件箱，避免重复发送。'],
        rejected: [502, '邮件服务拒绝接收，请检查邮箱设置。'],
        not_submitted: [502, '本次邮件未提交，请检查发送设置。'],
      } as const;
      const [status, error] = failures[result.state];
      return res.status(status).json({ ...response, error });
    } catch {
      return res.status(502).json({ operationId, state: 'unknown', inboxVerified: false,
        error: '未能确认邮件结果，请先核对记录和收件箱，避免重复发送。' });
    }
  });

  // ============= AI 记事条目 =============
  return app;
}
