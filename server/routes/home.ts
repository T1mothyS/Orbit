import { Router, type RequestHandler } from 'express';
import type { JwtPayload } from '../auth.js';
import { getHomeSnapshot, invalidateHomeCache, recommendHome } from '../home.js';
import { getAiUsage } from '../ai-usage.js';
import { getHomePreferences, setHomePreferences } from '../orbit-store.js';
import { updateLegacyRouting } from '../ai-service.js';
import { parseHomePreferences } from '../../src/utils/home.js';

export function createHomeRouter({ authenticate }: { authenticate: RequestHandler }) {
  const router = Router();
  const handle = (run: (userId: string, body: unknown) => unknown): RequestHandler => async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    try {
      const result = await run((req as typeof req & { user: JwtPayload }).user.userId, req.body);
      if (!res.destroyed) res.json(result);
    } catch {
      if (!res.destroyed) res.status(500).json({ error: '暂时无法读取首页，请稍后重试' });
    }
  };
  router.get('/api/home', authenticate, handle(userId => getHomeSnapshot(userId)));
  router.post('/api/home/recommendations', authenticate, handle((userId, body) =>
    recommendHome(userId, (body as { refresh?: unknown } | undefined)?.refresh === true)));
  router.get('/api/home/preferences', authenticate, handle(userId => getHomePreferences(userId)));
  router.put('/api/home/preferences', authenticate, (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    let value;
    try { value = parseHomePreferences(req.body); }
    catch (error) { res.status(400).json({ error: (error as Error).message }); return; }
    try {
      const userId = (req as typeof req & { user: JwtPayload }).user.userId;
      if (JSON.stringify(value) !== JSON.stringify(getHomePreferences(userId))) {
        const previous = getHomePreferences(userId);
        setHomePreferences(userId, value);
        if (JSON.stringify(value.selection) !== JSON.stringify(previous.selection)) updateLegacyRouting(userId, 'home', value.selection);
        invalidateHomeCache(userId);
      }
      res.json(value);
    } catch { res.status(500).json({ error: '首页推荐设置保存失败' }); }
  });
  router.get('/api/orbit/ai-usage', authenticate, (req, res, next) => {
    const { month } = req.query;
    if (month !== undefined && (typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month))) {
      res.setHeader('Cache-Control', 'private, no-store').status(400).json({ error: '月份必须为 YYYY-MM' });
      return;
    }
    void handle(userId => ({ rows: getAiUsage(userId, month) }))(req, res, next);
  });
  return router;
}
