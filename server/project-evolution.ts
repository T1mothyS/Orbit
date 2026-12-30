import fs from 'node:fs';
import express, { type RequestHandler } from 'express';
import { validateEvolution } from '../src/utils/evolution-contract.js';
export { validateEvolution };

export function createProjectEvolutionRouter({ authenticate, file }: { authenticate: RequestHandler; file: string }) {
  const router = express.Router();
  router.get('/api/project-evolution', authenticate, (_req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    try {
      const data: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
      validateEvolution(data);
      res.json(data);
    } catch { res.status(503).json({ error: '项目成长记录暂不可用，请稍后重试' }); }
  });
  return router;
}
