import { randomUUID } from 'node:crypto';
import { AccountChangeError, accountChangeStatus, accountOperationId, changeAccountData, resumeAccountCleanup } from '../admin-account-service.js';
import { sendOperationError } from '../operation-service.js';
import { withExclusiveStorage } from '../runtime/maintenance.js';
import type { RequestHandler } from 'express';
import { writerRouter as Router, reauthorize } from '../runtime/http-writers.js';
import type { createAuth } from '../auth.js';
import { type JwtPayload } from '../auth.js';

import { addLog } from '../log-service.js';
import { listInviteCodeStatuses, rotateInviteCode, type InviteRole } from '../invite-code-service.js';
import * as db from '../db.js';

export function createAdminRouter({ authenticate, requireAdmin }: Pick<ReturnType<typeof createAuth>, 'authenticate' | 'requireAdmin'>) {
  const app = Router();
  app.get("/api/admin/users", authenticate, requireAdmin, (req, res) => {
    const page = Math.max(1, parseInt(String(req.query.page || '1'), 10) || 1);
    const pageSize = Math.min(100, Math.max(1, parseInt(String(req.query.pageSize || '10'), 10) || 10));
    const search = String(req.query.search || '').trim().slice(0, 200);
    const result = db.getUsersPaginated(page, pageSize, search);
    res.json(result);
  });

  // 邀请码只返回状态信息；明文只会在轮换成功的响应中返回一次。
  app.get("/api/admin/invite-codes", authenticate, requireAdmin, (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ codes: listInviteCodeStatuses() });
  });

  app.post("/api/admin/invite-codes/:role/rotate", authenticate, requireAdmin, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const role = String(req.params.role || '');
    if (role !== 'admin' && role !== 'user') {
      return res.status(400).json({ error: '邀请码角色必须是 admin 或 user' });
    }

    try {
      const rotated = rotateInviteCode(role as InviteRole);
      const payload = (req as any).user as JwtPayload;
      addLog('info', 'auth', '管理员轮换邀请码', {
        event: 'invite_code_rotated',
        operatorUserId: payload.userId,
        role,
        rotatedAt: rotated.status.rotatedAt,
      });
      return res.json({
        success: true,
        role: rotated.role,
        code: rotated.code,
        createdAt: rotated.status.createdAt,
        rotatedAt: rotated.status.rotatedAt,
        version: rotated.status.version,
      });
    } catch (error) {
      console.error('[InviteCode] Rotation failed:', error instanceof Error ? error.message : error);
      return res.status(400).json({ error: error instanceof Error ? error.message : '轮换邀请码失败' });
    }
  });

  // 修改用户角色（管理员）
  app.put("/api/admin/users/:id/role", authenticate, requireAdmin, (req, res) => {
    const { role } = req.body;
    if (role !== 'admin' && role !== 'user') {
      return res.status(400).json({ error: '角色必须是 admin 或 user' });
    }
    const payload = (req as any).user as JwtPayload;
    const targetUser = db.getUserById(req.params.id);
    if (!targetUser) return res.status(404).json({ error: '用户不存在' });
    if (targetUser.id === payload.userId) {
      return res.status(403).json({ error: '无法修改自己的管理员身份' });
    }

    const success = db.updateUserRole(req.params.id, role);
    if (!success) return res.status(404).json({ error: '用户不存在' });
    addLog('info', 'admin', `修改用户角色: ${req.params.id} → ${role}`);
    res.json({ success: true });
  });

  // 禁用/启用用户（管理员）
  app.put("/api/admin/users/:id/disabled", authenticate, requireAdmin, (req, res) => {
    const { disabled } = req.body;
    const payload = (req as any).user as JwtPayload;
    const targetUser = db.getUserById(req.params.id);
    if (!targetUser) return res.status(404).json({ error: '用户不存在' });
    if (targetUser.id === payload.userId) return res.status(403).json({ error: '无法禁用自己的账号' });
    if (targetUser.role === 'admin') return res.status(403).json({ error: '无法禁用管理员账号' });
    const success = db.updateUserDisabled(req.params.id, disabled ? 1 : 0);
    if (!success) return res.status(404).json({ error: '用户不存在' });
    addLog('info', 'admin', `${disabled ? '禁用' : '启用'}用户: ${req.params.id}`);
    res.json({ success: true });
  });

  // 管理员按用户开启/关闭共享 API 权限；共享的是服务端调用权限，不返回管理员 API Key。
  app.put("/api/admin/users/:id/api-share", authenticate, requireAdmin, (req, res) => {
    const enabled = req.body?.enabled;
    if (typeof enabled !== 'boolean') {
      return res.status(400).json({ error: 'enabled 必须是布尔值' });
    }

    const targetUser = db.getUserById(req.params.id);
    if (!targetUser) return res.status(404).json({ error: '用户不存在' });

    const success = db.updateUserAdminApiSharing(req.params.id, enabled ? 1 : 0);
    if (!success) return res.status(404).json({ error: '用户不存在' });

    addLog('info', 'admin', `${enabled ? '开启' : '关闭'}用户管理员 API 共享: ${req.params.id}`);
    res.json({
      success: true,
      enabled,
      adminApiAvailable: Boolean(db.getAdminSharedApiKey()),
    });
  });

  app.get('/api/admin/account-operations/:id', authenticate, requireAdmin, (req, res) => {
    if (!accountOperationId.test(req.params.id)) return res.status(400).json({ error: '操作 ID 必须为 UUID' });
    res.set('Cache-Control', 'no-store').json(accountChangeStatus((req as any).user.userId, req.params.id.toLowerCase()));
  });

  type Request = Parameters<RequestHandler>[0];
  const accountMutation = (
    key: (req: Request) => string,
    apply: (actorId: string, req: Request, operationId: string) => ReturnType<typeof changeAccountData>,
  ): RequestHandler => async (req, res, next) => {
    const operationId = key(req).toLowerCase();
    if (!accountOperationId.test(operationId)) return res.status(400).json({ error: '操作 ID 必须为 UUID' });
    res.set('Cache-Control', 'no-store').set('X-Orbit-Operation-Id', operationId);
    try {
      const result = await withExclusiveStorage(() => {
        if (res.destroyed || !reauthorize(req, res, authenticate, requireAdmin)) return;
        const operator = (req as any).user as JwtPayload;
        return apply(operator.userId, req, operationId);
      }, 'business');
      if (result && !res.destroyed) res.json(result);
    } catch (error) {
      if (sendOperationError(res, error)) return;
      if (error instanceof AccountChangeError) return res.status(error.status).json({ operationId, error: error.message, state: error.state });
      next(error);
    }
  };
  const change = (action: 'delete' | 'clear') => accountMutation(req => req.header('Idempotency-Key') ?? randomUUID(),
    (actorId, req, operationId) => changeAccountData(actorId, req.params.id, action, String(req.body?.confirmEmail ?? ''), operationId));
  app.delete('/api/admin/users/:id', authenticate, requireAdmin, change('delete'));
  app.post('/api/admin/users/:id/clear-data', authenticate, requireAdmin, change('clear'));
  app.post('/api/admin/account-operations/:id/cleanup', authenticate, requireAdmin,
    accountMutation(req => req.params.id, (actorId, _req, operationId) => resumeAccountCleanup(actorId, operationId)));

  // ============= 今日行动中心 / 完成记录 / 通知中心 =============
  return app;
}
