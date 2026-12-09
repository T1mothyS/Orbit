import { Router } from 'express';
import type { createAuth } from '../auth.js';
import type { RequestHandler } from 'express';
import fs from 'node:fs/promises';
import os from 'node:os';

import path from 'path';
import * as reminderStore from '../reminder-store.js';
import * as backupService from '../backup-service.js';
import { withBridgeRestore, withBridgeSnapshot } from '../caldav-control.js';
import { authenticatedUser, limitBodyWork } from '../request-body.js';

const BACKUP_BYTES = 600 * 1024 * 1024;
const stageBackup: RequestHandler = async (req, res, next) => {
  if (!req.is('application/octet-stream') || ![undefined, 'identity'].includes(req.headers['content-encoding'])) {
    res.set('Connection', 'close').status(415).json({ error: '备份必须使用原始二进制格式上传' });
    return;
  }
  if (Number(req.headers['content-length']) > BACKUP_BYTES) {
    res.set('Connection', 'close').status(413).json({ error: '备份超过上传大小限制' });
    return;
  }
  let staging: string | undefined;
  try {
    staging = await fs.mkdtemp(path.join(os.tmpdir(), 'orbit-backup-upload-'));
    const file = path.join(staging, 'backup');
    const handle = await fs.open(file, 'wx', 0o600);
    try {
      let size = 0;
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > BACKUP_BYTES) {
          res.set('Connection', 'close').status(413).json({ error: '备份超过上传大小限制' });
          return;
        }
        await handle.writeFile(chunk);
      }
    } finally {
      await handle.close();
    }
    if (!req.complete || res.destroyed) return;
    req.body = await fs.readFile(file);
  } catch {
    if (!res.destroyed && !res.headersSent) res.status(400).json({ error: '备份上传未完成或暂存失败' });
    return;
  } finally {
    if (staging) {
      try { await fs.rm(staging, { recursive: true, force: true }); }
      catch {
        if (!res.destroyed && !res.headersSent) res.status(500).json({ error: '备份暂存清理失败，请联系管理员' });
      }
    }
  }
  if (!res.destroyed && !res.headersSent) next();
};

export function createBackupsRouter({ authenticate, requireAdmin }: Pick<ReturnType<typeof createAuth>, 'authenticate' | 'requireAdmin'>) {
  const app = Router();
  app.post("/api/backups/export", authenticate, (req, res) => {
    try {
      const password = String(req.body.password || '');
      const buffer = backupService.createUserBackup((req as any).user.userId, password);
      const filename = 'ai-calendar-' + reminderStore.todayInTimezone() + '.aicalendar-backup';
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Disposition', 'attachment; filename="' + filename + '"');
      res.send(buffer);
    } catch (error: any) {
      res.status(400).json({ error: error?.message || '导出备份失败' });
    }
  });

  const backupBudget = limitBodyWork('backup', authenticatedUser);

  app.post("/api/backups/inspect", authenticate, backupBudget, stageBackup, authenticate, (req, res) => {
    try {
      const password = Buffer.from(String(req.header('x-backup-password') || ''), 'base64').toString('utf8');
      res.json({ backup: backupService.inspectUserBackup(req.body as Buffer, password) });
    } catch (error: any) {
      res.status(400).json({ error: error?.message || '检查备份失败' });
    }
  });

  app.post("/api/backups/restore", authenticate, backupBudget, stageBackup, authenticate, async (req, res) => {
    try {
      const password = Buffer.from(String(req.header('x-backup-password') || ''), 'base64').toString('utf8');
      const mode = req.query.mode === 'replace' ? 'replace' : 'merge';
      const result = await withBridgeRestore(() => backupService.restoreUserBackup((req as any).user.userId, req.body as Buffer, password, mode), (req as any).user.userId);
      res.json({ success: true, result });
    } catch (error: any) {
      res.status(400).json({ error: error?.message || '恢复备份失败' });
    }
  });

  app.get("/api/admin/backups", authenticate, requireAdmin, (_req, res) => {
    res.json({ backups: backupService.listSystemSnapshots() });
  });

  app.post("/api/admin/backups", authenticate, requireAdmin, async (_req, res) => {
    try {
      const backup = await withBridgeSnapshot(() => backupService.createSystemSnapshot(true));
      const oss = await backupService.uploadPendingSystemSnapshots();
      res.json({ backup, oss });
    } catch (error: any) {
      res.status(400).json({ error: error?.message || '创建系统备份失败' });
    }
  });

  app.get("/api/admin/backups/:filename", authenticate, requireAdmin, (req, res) => {
    try {
      const buffer = backupService.readSystemSnapshot(req.params.filename);
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Disposition', 'attachment; filename="' + path.basename(req.params.filename) + '"');
      res.send(buffer);
    } catch (error: any) {
      res.status(404).json({ error: error?.message || '备份不存在' });
    }
  });

  app.post("/api/admin/backups/restore", authenticate, requireAdmin, (req, res, next) => {
    try { backupService.assertSystemRestoreAllowed(String(req.header('x-restore-confirmation') || '')); }
    catch (error: any) {
      res.set('Connection', 'close').status(400).json({ error: error?.message || '系统恢复未获授权' });
      return;
    }
    next();
  }, backupBudget, stageBackup, authenticate, requireAdmin, async (req, res) => {
    try {
      await withBridgeSnapshot(() => backupService.restoreSystemSnapshot(req.body as Buffer, String(req.header('x-restore-confirmation') || '')));
      res.json({ success: true, restartRequired: true });
      setTimeout(() => process.exit(0), 500);
    } catch (error: any) {
      res.status(400).json({ error: error?.message || '系统恢复失败' });
    }
  });

  // ============= 周期提醒 API =============
  return app;
}
