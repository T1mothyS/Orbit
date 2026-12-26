import { writerRouter as Router } from '../runtime/http-writers.js';
import type { createAuth, JwtPayload } from '../auth.js';
import * as push from '../android-push.js';
import { androidReminderSnapshot, checkAndroidReminder, createAndroidReminderAccess, reminderKeyPattern } from '../android-reminders.js';

export function createAndroidPushRouter({authenticate, JWT_SECRET}:Pick<ReturnType<typeof createAuth>,'authenticate'> & { JWT_SECRET: string }) {
  const router=Router();
  const handle=(fn:(req:any,res:any)=>unknown)=>async(req:any,res:any)=>{try{await fn(req,res);}catch(e){res.status(e instanceof push.PushInputError?e.status:500).json({error:e instanceof push.PushInputError?e.message:'Android 通知操作失败'});}};
  const user=(req:any)=>(req.user as JwtPayload).userId;
  router.get('/api/android-push', authenticate, handle((req, res) => {
    const userId = user(req);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ enabled: push.pushEnabled(userId), configured: push.pushConfigured(),
      scannerEnabled: process.env.ANDROID_PUSH_ENABLED === 'true', devices: push.publicDevices(userId) });
  }));
  router.put('/api/android-push/preferences',authenticate,handle((req,res)=>{if(typeof req.body.enabled!=='boolean')throw new push.PushInputError('enabled 必须为布尔值');push.setPushEnabled(user(req),req.body.enabled);res.json({enabled:push.pushEnabled(user(req))});}));
  router.post('/api/android-push/devices',authenticate,handle((req,res)=>res.json(push.registerDevice(user(req),req.body))));
  router.delete('/api/android-push/devices/:id',authenticate,handle((req,res)=>{push.revokeDevice(user(req),req.params.id);res.json({revoked:true});}));
  router.post('/api/android-push/revoke',handle((req,res)=>{if(typeof req.body.id!=='string'||typeof req.body.generation!=='string'||typeof req.body.key!=='string'||req.body.key.length>128)throw new push.PushInputError('解绑格式不正确');push.revokeByCapability(req.body.id,req.body.generation,req.body.key);res.json({revoked:true});}));
  router.post('/api/android-push/devices/:id/test',authenticate,handle(async(req,res)=>{const d=push.queuePushTest(user(req),req.params.id);await push.processPushQueue(undefined,d.id);res.json(push.pushResult(user(req),d.id));}));
  router.get('/api/android-push/notifications', authenticate, handle((req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    const { before, attention } = req.query;
    if ((before !== undefined && (typeof before !== 'string' || !before || before.length > 200)) ||
        (attention !== undefined && attention !== '1')) throw new push.PushInputError('请核对投递记录筛选条件');
    res.json(push.listPushReceipts(user(req), attention === '1', before));
  }));
  router.post('/api/android-push/notifications/:id/control', authenticate, handle((req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ receipt: push.changePushReceipt(user(req), req.params.id, req.body) });
  }));
  router.get('/api/android-push/notifications/:id',authenticate,handle((req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.json(push.pushResult(user(req), req.params.id));
  }));
  const access = createAndroidReminderAccess(JWT_SECRET);
  router.post('/api/android-push/reminder-sync-access', authenticate, handle((req, res) => {
    res.set('Cache-Control', 'no-store');
    const deviceId = req.body?.deviceId;
    const grant = typeof deviceId === 'string' && access.issue(req.user as JwtPayload, deviceId);
    if (!grant) throw new push.PushInputError('设备绑定不可用', 403);
    res.json(grant);
  }));
  function reminderAccount(req: import('express').Request, res: import('express').Response) {
    res.set('Cache-Control', 'no-store');
    const authorization = req.get('Authorization');
    const userId = authorization?.startsWith('Bearer ') && access.verify(authorization.slice(7), req.get('X-Orbit-Device') || '');
    if (!userId) throw new push.PushInputError('提醒同步凭据无效', 401);
    return userId;
  }
  router.get('/api/android-push/reminders-sync', handle((req, res) => {
    const userId = reminderAccount(req, res);
    const watch = typeof req.query.watch === 'string' ? req.query.watch.split(',').filter((id: string) => reminderKeyPattern.test(id)).slice(0, 80) : [];
    const enabled = push.pushEnabled(userId);
    res.json({ enabled, ...(enabled ? androidReminderSnapshot(userId, Date.now(), watch) : { reminders: [], recent: [], retained: [] }) });
  }));
  router.get('/api/android-push/reminders-check', handle((req, res) => {
    const userId = reminderAccount(req, res);
    const { occurrenceKey, revision, targetPath } = req.query;
    if (typeof occurrenceKey !== 'string' || !reminderKeyPattern.test(occurrenceKey) || typeof revision !== 'string' || revision.length > 128) {
      throw new push.PushInputError('提醒核验格式不正确');
    }
    const target = typeof targetPath === 'string' && targetPath.length <= 1024 ? new URL(targetPath, 'https://orbit.invalid') : undefined;
    const cycle = target?.pathname === '/reminders' ? target.searchParams.get('cycle') : null;
    const scheduleId = target?.pathname === '/schedule' ? target.searchParams.get('schedule') : cycle ? 'reminder-cycle:' + cycle : null;
    res.json({ active: push.pushEnabled(userId) && checkAndroidReminder(userId, occurrenceKey, revision, Date.now(), scheduleId || undefined) });
  }));
  return router;
}
