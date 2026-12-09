import express, { type Request, type RequestHandler } from 'express';

const MiB = 1024 * 1024;
const budgets = {
  upload: { total: 4, perOwner: 1, timeoutMs: 120_000 },
  backup: { total: 1, perOwner: 1, timeoutMs: 10 * 60_000 },
};

export function limitBodyWork(group: keyof typeof budgets, ownerOf: (req: Request) => string): RequestHandler {
  const budget = budgets[group];
  const owners = new Map<string, number>();
  let active = 0;
  return (req, res, next) => {
    const owner = ownerOf(req);
    const count = owners.get(owner) || 0;
    if (count >= budget.perOwner || active >= budget.total) {
      res.set('Retry-After', '2').set('Connection', 'close').status(429).json({ error: '已有上传正在处理，请稍后重试' });
      return;
    }
    active++;
    owners.set(owner, count + 1);
    const timer = setTimeout(() => {
      // Stop a half-uploaded request. Once received, the caller owns processing/cancellation.
      if (!req.complete) req.destroy();
    }, budget.timeoutMs);
    timer.unref();
    const release = () => {
      res.off('finish', release);
      res.off('close', release);
      clearTimeout(timer);
      active--;
      const remaining = (owners.get(owner) || 1) - 1;
      if (remaining) owners.set(owner, remaining);
      else owners.delete(owner);
    };
    res.once('finish', release);
    res.once('close', release);
    next();
  };
}

export function boundedJson(limit: number, messages?: { invalid: string; tooLarge: string }): RequestHandler {
  const parse = express.json({ limit, inflate: false });
  return (req, res, next) => parse(req, res, (error?: {status?: number}) => {
    if (!error) return next();
    res.status(error.status || 400).json({
      error: error.status === 413 ? messages?.tooLarge || '请求内容超过大小限制' : messages?.invalid || '请求正文格式无效',
    });
  });
}

type OwnedBody = 'note' | 'completion' | 'conversation' | 'experience';
export type BodyOwnership = (kind: OwnedBody, userId: string, id: string) => boolean;
export const authenticatedUser = (req: Request) => (req as Request & { user: { userId: string } }).user.userId;

export function mountTenantJsonBodies(app: express.Express, authenticate?: RequestHandler, owns?: BodyOwnership) {
  const identities = authenticate ?? ((_req, res) => {
    res.set('Connection', 'close').status(401).json({ error: '未登录，请先登录' });
  });
  const workBudget = limitBodyWork('upload', authenticatedUser);
  const noteBody = boundedJson(12 * MiB, { invalid: '记事提交格式无效', tooLarge: '记事提交内容太大，请缩短正文后重试' });
  const imageBody = boundedJson(15 * MiB);
  const own = (kind: OwnedBody): RequestHandler => (req, res, next) => {
    if (!owns?.(kind, authenticatedUser(req), req.params.id)) {
      res.set('Connection', 'close').status(404).json({ error: '对象不存在或无权访问' });
      return;
    }
    next();
  };
  app.post('/api/note-items', identities, workBudget, noteBody);
  app.patch('/api/note-items/:id', identities, own('note'), workBudget, noteBody);
  app.post('/api/note-items/images', identities, workBudget, imageBody);
  app.post('/api/orbit/profile/avatar', identities, workBudget, imageBody);
  app.post('/api/orbit/conversations/:id/attachments', identities, own('conversation'), workBudget, imageBody);
  app.post('/api/library/experience-sessions/:id/images', identities, own('experience'), workBudget, imageBody);
  app.post('/api/checkin/photos', identities, workBudget,
    boundedJson(8 * MiB, { invalid: '图片提交格式无效', tooLarge: '图片不能超过 5 MB' }));
  // Three 8 MiB source images or five 10 MiB attachments, with base64 and JSON overhead.
  app.post('/api/ai/imports/parse', identities, workBudget, boundedJson(35 * MiB));
  app.post('/api/completions/:id/attachments', identities, own('completion'), workBudget, boundedJson(75 * MiB));
}
