import { writerRouter as Router } from '../runtime/http-writers.js';
import { type Request, type RequestHandler } from 'express';
import type { JwtPayload } from '../auth.js';
import { CheckinError, listCheckinProjects, readCheckinDay, saveCheckinRecord, undoCheckinRecord, writeCheckinProject } from '../checkin-store.js';
import { readCheckinMonth } from '../checkin-statistics.js';
import { deleteDraftPhoto, readCheckinPhoto, uploadCheckinPhoto } from '../checkin-photos.js';

export function createCheckinRouter({ authenticate }: { authenticate: RequestHandler }) {
  const router = Router();
  router.use('/api/checkin', authenticate, (_req, res, next) => {
    res.setHeader('Cache-Control', 'private, no-store');
    next();
  });
  const owner = (req: Request) => (req as Request & { user: JwtPayload }).user.userId;
  const json = (run: (userId: string, req: Request) => unknown): RequestHandler => (req, res) => {
    try { res.json(run(owner(req), req)); }
    catch (error) { res.status(error instanceof CheckinError ? error.status : 500).json({ error: error instanceof CheckinError ? error.message : '打卡服务暂不可用，请重试' }); }
  };
  router.get('/api/checkin/projects', json(userId => ({ projects: listCheckinProjects(userId) })));
  router.post('/api/checkin/projects', json((userId, req) => writeCheckinProject(userId, req.body)));
  router.patch('/api/checkin/projects/:id', json((userId, req) => writeCheckinProject(userId, req.body, String(req.params.id))));
  router.get('/api/checkin/day', json((userId, req) => {
    if (req.query.date !== undefined && typeof req.query.date !== 'string') throw new CheckinError('日期无效');
    return readCheckinDay(userId, req.query.date as string | undefined);
  }));
  router.get('/api/checkin/month', json((userId, req) => {
    const { month, projectId } = req.query;
    if (month !== undefined && typeof month !== 'string' || projectId !== undefined && (typeof projectId !== 'string' || !projectId)) {
      throw new CheckinError('统计筛选无效');
    }
    return readCheckinMonth(userId, month, projectId);
  }));
  router.post('/api/checkin/records', json((userId, req) => saveCheckinRecord(userId, req.body)));
  router.patch('/api/checkin/records/:id', json((userId, req) => saveCheckinRecord(userId, req.body, String(req.params.id))));
  router.delete('/api/checkin/records/:id', json((userId, req) => { const version = req.query.version;
    if (version !== undefined && (typeof version !== 'string' || !/^[1-9]\d{0,14}$/.test(version))) throw new CheckinError('记录版本无效');
    undoCheckinRecord(userId, String(req.params.id), new Date(), version === undefined ? undefined : Number(version)); return { success: true }; }));
  router.get('/api/checkin/photos/:id', (req, res) => {
    try {
      const file = readCheckinPhoto(owner(req), String(req.params.id));
      res.setHeader('Content-Type', file.mime);
      res.send(file.bytes);
    } catch { res.status(404).json({ error: '找不到图片' }); }
  });
  router.post('/api/checkin/photos', async (req, res) => {
    const controller = new AbortController();
    const abort = () => { if (!res.writableEnded) controller.abort(); };
    res.on('close', abort);
    try {
      const photo = await uploadCheckinPhoto(owner(req), req.body, controller.signal);
      if (!res.destroyed) res.json(photo);
    } catch { if (!res.destroyed) res.status(400).json({ error: '图片上传失败，请检查格式、大小或剩余空间' }); }
    finally { res.off('close', abort); }
  });
  router.delete('/api/checkin/photos/:id', json((userId, req) => {
    try { deleteDraftPhoto(userId, String(req.params.id)); }
    catch { throw new CheckinError('找不到这张草稿图片，或图片仍在使用', 404); }
    return { success: true };
  }));
  return router;
}
