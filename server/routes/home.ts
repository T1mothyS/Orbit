import { writerRouter as Router } from '../runtime/http-writers.js';
import { type RequestHandler, type Response } from 'express';
import type { JwtPayload } from '../auth.js';
import { getHomeSnapshot, invalidateHomeCache, recommendHome } from '../home.js';
import { getAiUsageEvents, getAiUsageSummary } from '../ai-usage.js';
import { aiPricingCatalog } from '../ai-pricing-catalog.js';
import { deleteModelPricing, getAiModelPricing, getUsdToCnyRate, saveModelPricing, saveUsdToCnyRate } from '../ai-pricing-store.js';
import { AiConnectionError } from '../ai-connection-store.js';
import { getHomePreferences, setHomePreferences } from '../orbit-store.js';
import { listAiConnections } from '../ai-service.js';
import { homeRevision } from '../ai-routing-store.js';
import { parseHomePreferences } from '../../src/utils/home.js';
import { isUsageMonth } from '../../src/utils/ai-pricing.js';

export function createHomeRouter({ authenticate }: { authenticate: RequestHandler }) {
  const router = Router();
  router.use(['/api/orbit/ai-usage', '/api/orbit/ai-pricing'], (_req, res, next) => {
    res.setHeader('Cache-Control', 'private, no-store');
    next();
  });
  const handle = (run: (userId: string, body: unknown, response: Response) => unknown): RequestHandler => async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    try {
      const result = await run((req as typeof req & { user: JwtPayload }).user.userId, req.body, res);
      if (!res.destroyed) res.json(result);
    } catch {
      if (!res.destroyed) res.status(500).json({ error: '暂时无法读取首页，请稍后重试' });
    }
  };
  router.get('/api/home', authenticate, handle(userId => getHomeSnapshot(userId)));
  router.post('/api/home/recommendations', authenticate, handle((userId, body) =>
    recommendHome(userId, (body as { refresh?: unknown } | undefined)?.refresh === true)));
  router.get('/api/home/preferences', authenticate, handle((userId, _body, res) => {
    res.setHeader('X-Orbit-Home-Revision', homeRevision(userId));
    return getHomePreferences(userId);
  }));
  router.put('/api/home/preferences', authenticate, (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    let value;
    try { value = parseHomePreferences(req.body); }
    catch (error) { res.status(400).json({ error: (error as Error).message }); return; }
    try {
      const userId = (req as typeof req & { user: JwtPayload }).user.userId;
      const previous = getHomePreferences(userId);
      if (!Object.hasOwn(req.body, 'selection')) value.selection = previous.selection;
      setHomePreferences(userId, value, req.body.expectedRevision);
      if (JSON.stringify(value) !== JSON.stringify(previous)) invalidateHomeCache(userId);
      res.json(getHomePreferences(userId));
    } catch (error) {
      if (error instanceof AiConnectionError) res.status(error.status).json({ error: error.message });
      else res.status(500).json({ error: '首页推荐设置保存失败' });
    }
  });
  const ledger = (work: (userId: string, req: Parameters<RequestHandler>[0]) => unknown): RequestHandler => (req, res) => {
    const userId = (req as typeof req & { user: JwtPayload }).user.userId;
    try { res.json(work(userId, req)); }
    catch (error) {
      if (error instanceof AiConnectionError) res.status(error.status).json({ error: error.message });
      else res.status(500).json({ error: '暂时无法读取或保存 AI 用量与定价' });
    }
  };
  const getMonth = (value: unknown) => {
    if (value === undefined) return undefined;
    if (!isUsageMonth(value)) throw new AiConnectionError('月份必须为 YYYY-MM');
    return value;
  };
  router.get('/api/orbit/ai-usage', authenticate, ledger((userId, req) => getAiUsageSummary(userId, getMonth(req.query.month))));
  router.get('/api/orbit/ai-usage/events', authenticate, ledger((userId, req) => {
    const month = getMonth(req.query.month);
    const { limit } = req.query;
    if (limit !== undefined && (typeof limit !== 'string' || !/^(?:[1-9][0-9]?|100)$/.test(limit))) {
      throw new AiConnectionError('明细条数须在 1 至 100 之间');
    }
    return { events: getAiUsageEvents(userId, month, Number(limit ?? 50)) };
  }));
  router.get('/api/orbit/ai-pricing', authenticate, ledger(userId => ({
    connections: listAiConnections(userId), overrides: getAiModelPricing(userId), catalog: aiPricingCatalog,
    usdToCnyRate: getUsdToCnyRate(userId),
  })));
  router.put('/api/orbit/ai-pricing', authenticate, ledger((userId, req) => ({ pricing: saveModelPricing(userId, req.body) })));
  router.delete('/api/orbit/ai-pricing', authenticate, ledger((userId, req) => {
    deleteModelPricing(userId, req.body?.connectionId !== undefined ? req.body : req.query);
    return { deleted: true };
  }));
  router.put('/api/orbit/ai-pricing/rate', authenticate, ledger((userId, req) => ({
    usdToCnyRate: saveUsdToCnyRate(userId, req.body?.usdToCnyRate),
  })));
  return router;
}
