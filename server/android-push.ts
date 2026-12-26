import { canStartWriter, runAdmittedContinuation } from './runtime/maintenance.js';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { getMessaging, type Message } from 'firebase-admin/messaging';
import { queryAll, queryOne, run } from './database/connection.js';
import * as db from './db.js';
import { withPersistenceTransaction } from './persistence.js';
import { androidReminderOccurrences } from './android-reminders.js';
import { quietAdjustedDate } from './notification-service.js';
import { readReminderProjectionSources } from './reminder-store.js';
import { syncReminderTaskToCalendar } from './reminder-calendar-sync.js';
import { createJobRunner } from './runtime/job-runner.js';
import { addLog } from './log-service.js';

interface Device {
  id:string; installation_id:string; user_id:string; key_hash:string; fid:string|null;
  generation:string; auth_version:number; permission:number; label:string; version:string;
  revoked:number; created_at:string; updated_at:string;
}
export interface PushDelivery {
  id:string; user_id:string; device_id:string; generation:string; schedule_id:string|null;
  expected_state:string|null; trigger_at:string; expires_at:string; kind:string;
  title:string; body:string; target_path:string; status:string; attempts:number;
  next_retry_at:string|null; error:string|null; receipt:string|null; created_at:string; sent_at:string|null;
}
export class PushInputError extends Error { constructor(message:string,public status=400){super(message);} }
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEVICE_HEARTBEAT_MS = 5 * 60_000;
const PUSH_WINDOW = 5 * 60_000;
const MAX_ATTEMPTS = 4;
const waiting = "status IN ('pending','failed')";
const interruptedBinding = ['binding_changed', 'binding_invalid', 'device_revoked'];
const hash = (key:string) => createHash('sha256').update(key).digest('hex');
const sameKey = (key:string,stored:string) => typeof key==='string' && /^[0-9a-f]{64}$/.test(stored) && timingSafeEqual(Buffer.from(hash(key),'hex'),Buffer.from(stored,'hex'));
export const pushConfigured = () => !!process.env.FIREBASE_SERVICE_ACCOUNT_FILE;
export const pushEnabled = (userId:string) => queryOne<{enabled:number}>('SELECT enabled FROM android_push_preferences WHERE user_id=?',[userId])?.enabled===1;
export function setPushEnabled(userId:string,enabled:boolean) {
  withPersistenceTransaction(()=>{
    run('INSERT INTO android_push_preferences (user_id,enabled) VALUES (?,?) ON CONFLICT(user_id) DO UPDATE SET enabled=excluded.enabled',[userId,enabled?1:0]);
    // Suppress retries immediately, including an in-flight request which can
    // still report success. Re-enabling does not revoke this decision.
    if (!enabled) run(`UPDATE android_push_deliveries SET status='suppressed',error='push_disabled'
      WHERE user_id=? AND kind<>'test' AND (${waiting} OR status='sending' OR (status='suppressed' AND error IN (?,?,?)))`,
      [userId, ...interruptedBinding]);
  });
}
export function publicDevices(userId:string) {
  return queryAll<Device>('SELECT * FROM android_push_devices WHERE user_id=? AND revoked=0',[userId]).map(d=>{
    const test=queryOne<PushDelivery>("SELECT * FROM android_push_deliveries WHERE device_id=? AND user_id=? AND generation=? AND kind='test' ORDER BY created_at DESC LIMIT 1",[d.id,userId,d.generation]);
    return {id:d.id,label:d.label,version:d.version,permission:!!d.permission,registered:!!d.fid,updatedAt:d.updated_at,lastTest:test?{id:test.id,status:test.status,error:test.error,createdAt:test.created_at,sentAt:test.sent_at}:null};
  });
}
export function registerDevice(userId:string,input:{installationId:string;installationKey:string;fid?:string|null;permission:boolean;label:string;version:string}) {
  if(!uuid.test(input.installationId)||!/^[-\w]{32,128}$/.test(input.installationKey)||typeof input.permission!=='boolean'||typeof input.label!=='string'||input.label.length>80||typeof input.version!=='string'||input.version.length>80||input.fid!=null&&!/^[A-Za-z0-9_-]{22}$/.test(input.fid))throw new PushInputError('设备注册格式不正确');
  const user=db.getUserById(userId);if(!user||user.disabled)throw new PushInputError('账号不可用',403);
  const old=queryOne<Device>('SELECT * FROM android_push_devices WHERE installation_id=?',[input.installationId]);
  if(old&&!sameKey(input.installationKey,old.key_hash))throw new PushInputError('设备身份不匹配',403);
  // A known installation capability permits a physical account switch.
  const fid=input.fid||null;
  const other=fid?queryOne<Device>('SELECT * FROM android_push_devices WHERE fid=?',[fid]):undefined;
  if(other&&other.id!==old?.id)throw new PushInputError('注册身份已绑定其他设备',409);
  const authVersion=user.auth_version??0;
  const bindingChanged=!old||!!old.revoked||old.user_id!==userId||old.fid!==fid||old.auth_version!==authVersion;
  const permission=input.permission?1:0;
  const now=new Date();
  if(old&&!bindingChanged&&old.permission===permission&&old.label===input.label&&old.version===input.version){
    const elapsed=now.getTime()-Date.parse(old.updated_at);
    if(elapsed>=0&&elapsed<DEVICE_HEARTBEAT_MS){
      return {id:old.id,generation:old.generation,registered:!!fid};
    }
  }
  // All binding reads and writes are synchronous.
  return withPersistenceTransaction(()=>{
    const id=old?.id||randomUUID(),generation=bindingChanged?randomUUID():old!.generation;
    const timestamp=now.toISOString();
    if(bindingChanged&&old)run("UPDATE android_push_deliveries SET status='suppressed',error='binding_changed' WHERE device_id=? AND status IN ('pending','failed')",[id]);
    run(`INSERT INTO android_push_devices (id,installation_id,user_id,key_hash,fid,generation,auth_version,permission,label,version,revoked,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,0,?,?) ON CONFLICT(installation_id) DO UPDATE SET user_id=excluded.user_id,fid=excluded.fid,generation=excluded.generation,auth_version=excluded.auth_version,permission=excluded.permission,label=excluded.label,version=excluded.version,revoked=0,updated_at=excluded.updated_at`,
      [id,input.installationId,userId,hash(input.installationKey),fid,generation,authVersion,permission,input.label,input.version,timestamp,timestamp]);
    return {id,generation,registered:!!fid};
  });
}
export function revokeDevice(userId:string,id:string) {
  const device=queryOne<Device>('SELECT * FROM android_push_devices WHERE id=? AND user_id=?',[id,userId]);
  if(!device)throw new PushInputError('设备不存在',404);
  revoke(device);
}
function revoke(device:Device) {
  withPersistenceTransaction(()=>{
    // An invalid-registration response may arrive after this installation
    // has changed accounts or refreshed its registration.
    const binding = [device.id, device.user_id, device.generation];
    const changed = run(`UPDATE android_push_devices SET revoked=1,fid=NULL,generation=?,updated_at=?
      WHERE id=? AND user_id=? AND generation=? AND revoked=0`, [randomUUID(), new Date().toISOString(), ...binding]);
    if (changed.changes) run(`UPDATE android_push_deliveries SET status='suppressed',error='device_revoked'
      WHERE device_id=? AND user_id=? AND generation=? AND ${waiting}`, binding);
  });
}
// A revoke-only capability allows offline logout compensation without retaining a login bearer token.
export function revokeByCapability(id:string,generation:string,key:string) {
  const device=queryOne<Device>('SELECT * FROM android_push_devices WHERE id=?',[id]);
  if(!device||device.revoked||device.generation!==generation)return;
  if(!sameKey(key,device.key_hash))throw new PushInputError('解绑凭据无效',403);
  revoke(device);
}
function enqueue(device:Device,input:Pick<PushDelivery,'schedule_id'|'expected_state'|'trigger_at'|'expires_at'|'kind'|'title'|'body'|'target_path'>,key:string) {
  const old=queryOne<PushDelivery>('SELECT * FROM android_push_deliveries WHERE dedupe_key=?',[key]);if(old)return old;
  const id=randomUUID();
  run(`INSERT INTO android_push_deliveries (id,user_id,device_id,generation,schedule_id,expected_state,trigger_at,expires_at,kind,title,body,target_path,created_at,dedupe_key) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,[id,device.user_id,device.id,device.generation,input.schedule_id,input.expected_state,input.trigger_at,input.expires_at,input.kind,input.title.slice(0,180),input.body.slice(0,180),input.target_path,new Date().toISOString(),key]);
  return queryOne<PushDelivery>('SELECT * FROM android_push_deliveries WHERE id=?',[id])!;
}
export function queuePushTest(userId:string,id:string,now=new Date()) {
  const device=queryOne<Device>('SELECT * FROM android_push_devices WHERE id=? AND user_id=? AND revoked=0',[id,userId]);
  if(!device)throw new PushInputError('设备不存在',404);
  if(!device.permission||!device.fid)throw new PushInputError('请先授权通知并完成 FCM 注册');
  if(!pushConfigured()&&sender===firebaseSender)throw new PushInputError('服务端 FCM 尚未配置',503);
  const recent=queryOne('SELECT id FROM android_push_deliveries WHERE device_id=? AND kind=\'test\' AND created_at>?',[id,new Date(now.getTime()-30000).toISOString()]);
  if(recent)throw new PushInputError('请间隔至少 30 秒再次测试',429);
  return enqueue(device,{schedule_id:null,expected_state:null,trigger_at:now.toISOString(),expires_at:new Date(now.getTime()+PUSH_WINDOW).toISOString(),kind:'test',title:'Orbit FCM 测试',body:now.toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}),target_path:'/today'},`test:${randomUUID()}`);
}
export function pushResult(userId:string,id:string) {
  const d=queryOne<PushDelivery>('SELECT * FROM android_push_deliveries WHERE id=? AND user_id=?',[id,userId]);
  if(!d)throw new PushInputError('通知不存在',404);
  return {id:d.id,status:d.status,attempts:d.attempts,error:d.error,sentAt:d.sent_at,receipt:d.receipt,targetPath:d.target_path};
}
export async function scanPushReminders(now=new Date()) {
  let queued=0;
  const users=queryAll<{id:string}>(`SELECT u.id FROM users u JOIN android_push_preferences p ON p.user_id=u.id WHERE u.disabled=0 AND p.enabled=1`);
  for(const {id:userId} of users){
    if(quietAdjustedDate(userId,now.toISOString())>now.toISOString())continue;
    for(const p of readReminderProjectionSources(userId).filter(p=>p.current&&p.cycle))syncReminderTaskToCalendar({...p.task,currentCycle:p.cycle,nextReminderDate:null,lastReminderDate:null,sentReminderTypes:[]});
    const devices=queryAll<Device>('SELECT * FROM android_push_devices WHERE user_id=? AND revoked=0 AND permission=1 AND fid IS NOT NULL',[userId]);
    for (const occurrence of androidReminderOccurrences(userId, now.getTime() - PUSH_WINDOW, now.getTime())) {
      const { triggerAt, expectedState, scheduleId, title, body, targetPath } = occurrence;
      const trigger = Date.parse(triggerAt);
      const deadline = Math.min(trigger + PUSH_WINDOW, Date.parse(occurrence.expiresAt));
      if (!(deadline > now.getTime())) continue;
      const expires = new Date(deadline).toISOString();
      for (const device of devices) {
        if (device.auth_version !== (db.getUserById(userId)?.auth_version ?? 0)) continue;
        const key = `push:${userId}:${device.id}:${scheduleId}:${triggerAt}`;
        const old = queryOne<PushDelivery>('SELECT * FROM android_push_deliveries WHERE dedupe_key=?', [key]);
        if (old) {
          if (old.sent_at || old.receipt || old.attempts >= MAX_ATTEMPTS ||
              old.user_id !== userId || old.device_id !== device.id || old.schedule_id !== scheduleId) continue;
          const rotated = old.generation !== device.generation;
          const interrupted = rotated && old.status === 'suppressed' && interruptedBinding.includes(old.error ?? '');
          if (!interrupted && (!['pending', 'failed'].includes(old.status) || (!rotated && old.expected_state === expectedState))) continue;
          // Changing the target or the title does not renew this delivery's
          // retry budget or let it bypass an existing backoff.
          run(`UPDATE android_push_deliveries SET generation=?,expected_state=?,title=?,body=?,target_path=?,
            expires_at=?,status='pending',error=NULL WHERE id=?`,
            [device.generation, expectedState, title, body, targetPath, expires, old.id]);
        } else enqueue(device, { schedule_id: scheduleId, expected_state: expectedState, trigger_at: triggerAt,
          expires_at: expires, kind: 'reminder', title, body, target_path: targetPath }, key);
        queued++;
      }
    }
  }
  return {queued};
}
export type PushSender = (message:Message)=>Promise<string>;
const firebaseSender:PushSender=async message=>{
  const file=process.env.FIREBASE_SERVICE_ACCOUNT_FILE;if(!file)throw Object.assign(new Error('configuration_missing'),{code:'configuration_missing'});
  let app=getApps().find(a=>a.name==='orbit-android');
  if(!app){try{app=initializeApp({credential:cert(JSON.parse(fs.readFileSync(file,'utf8')))},'orbit-android');}catch{throw Object.assign(new Error('configuration_invalid'),{code:'configuration_invalid'});}}
  return getMessaging(app).send(message);
};
let sender:PushSender=firebaseSender;
export function setPushSender(next:PushSender){const old=sender;sender=next;return old;}
const due = `${waiting} AND attempts<? AND trigger_at<=? AND (next_retry_at IS NULL OR next_retry_at<=?)
  AND sent_at IS NULL AND receipt IS NULL`;
const identity = 'id=? AND user_id=? AND device_id=? AND generation=?';
type Target = Pick<PushDelivery, 'id' | 'user_id' | 'device_id' | 'generation'>;
type Occurrence = ReturnType<typeof androidReminderOccurrences>[number];

function pushMessage(d: PushDelivery, device: Device, occurrence: Occurrence | undefined, deadline: number, now: number): Message {
  const data: Record<string, string> = { notificationId: d.id, accountId: d.user_id, generation: d.generation };
  if (occurrence) Object.assign(data, {
    occurrenceKey: occurrence.occurrenceKey, revision: occurrence.revision, tier: String(occurrence.tier),
    tag: `orbit:rem:${occurrence.occurrenceKey}`, triggerAt: occurrence.triggerAt, expiresAt: new Date(deadline).toISOString(),
    title: occurrence.title, body: occurrence.body, targetPath: occurrence.targetPath,
  });
  const version = /^(\d+)\.(\d+)/.exec(device.version);
  const dataOnly = !!occurrence && !!version && (Number(version[1]) > 0 || Number(version[2]) >= 77);
  return { fid: device.fid!, data, android: {
    priority: 'high', ttl: deadline - now,
    ...(dataOnly ? {} : { notification: { channelId: 'orbit_reminders', tag: data.tag || `fcm-test:${device.id}`,
      clickAction: 'io.github.t1mothys.orbit.OPEN_NOTIFICATION', sound: 'default' } }),
  }, ...(dataOnly ? {} : { notification: { title: occurrence?.title ?? d.title, body: occurrence?.body ?? d.body } }) };
}

let processing = false;
export async function processPushQueue(now?: Date, onlyId?: string) {
  return runAdmittedContinuation(() => deliverPushQueue(() => now ?? new Date(), onlyId));
}

async function deliverPushQueue(clock: () => Date, onlyId?: string) {
  if (processing) return { sent: 0, failed: 0 };
  processing = true;
  let sent = 0, failed = 0;
  try {
    const start = clock().toISOString();
    const rows = queryAll<Target>(`SELECT id,user_id,device_id,generation FROM android_push_deliveries
      WHERE ${due} ${onlyId ? 'AND id=?' : ''} ORDER BY created_at,id LIMIT 100`,
      [MAX_ATTEMPTS, start, start, ...(onlyId ? [onlyId] : [])]);
    for (const target of rows) {
      if (!canStartWriter()) break;
      // A previous send can yield to an edit, opt-out or registration change.
      // Work only on the still-due version of the original binding.
      const keys = [target.id, target.user_id, target.device_id, target.generation];
      const now = clock().toISOString();
      const d = queryOne<PushDelivery>(`SELECT * FROM android_push_deliveries WHERE ${identity} AND ${due}`,
        [...keys, MAX_ATTEMPTS, now, now]);
      if (!d) continue;
      const device = queryOne<Device>('SELECT * FROM android_push_devices WHERE id=?', [d.device_id]);
      const user = db.getUserById(d.user_id);
      const suppress = (reason: string) => run(`UPDATE android_push_deliveries SET status='suppressed',error=?
        WHERE ${identity} AND ${waiting}`, [reason, ...keys]);
      if (!device || device.revoked || device.user_id !== d.user_id || device.generation !== d.generation ||
          !device.fid || !device.permission || !user || user.disabled || device.auth_version !== (user.auth_version ?? 0)) {
        suppress('binding_invalid');
        continue;
      }

      let deadline = Date.parse(d.expires_at);
      let occurrence: Occurrence | undefined;
      if (d.kind !== 'test') {
        const trigger = Date.parse(d.trigger_at);
        occurrence = androidReminderOccurrences(d.user_id, trigger, trigger, d.schedule_id ?? undefined)
          .find(item => item.scheduleId === d.schedule_id);
        if (!pushEnabled(d.user_id) || !occurrence) {
          suppress('reminder_changed');
          continue;
        }
        deadline = Math.min(deadline, trigger + PUSH_WINDOW, Date.parse(occurrence.expiresAt));
        if (quietAdjustedDate(d.user_id, now) > now) {
          suppress('quiet_hours');
          continue;
        }
      }
      if (!(deadline > clock().getTime())) {
        suppress('expired');
        continue;
      }
      // There is still an active occurrence at this exact trigger. Let the
      // next scan refresh its facts without silencing the remaining device.
      if (occurrence && occurrence.expectedState !== d.expected_state) continue;
      if (!run(`UPDATE android_push_deliveries SET status='sending',attempts=attempts+1
        WHERE ${identity} AND ${due} AND attempts=?`, [...keys, MAX_ATTEMPTS, now, now, d.attempts]).changes) continue;
      const claim = `${identity} AND status='sending' AND attempts=?`;
      const owned = [...keys, d.attempts + 1];
      const dispatch = clock();
      if (dispatch.getTime() >= deadline || (occurrence && quietAdjustedDate(d.user_id, dispatch.toISOString()) > dispatch.toISOString())) {
        run(`UPDATE android_push_deliveries SET status='suppressed',error=? WHERE ${claim}`,
          [dispatch.getTime() >= deadline ? 'expired' : 'quiet_hours', ...owned]);
        continue;
      }
      let providerAccepted = false;
      try {
        const receipt = await sender(pushMessage(d, device, occurrence, deadline, dispatch.getTime()));
        providerAccepted = true;
        // A switch-off while the provider was responding can stop retries but
        // cannot take back a request the provider already accepted.
        if (!run(`UPDATE android_push_deliveries SET status='sent',sent_at=?,receipt=?,error=NULL,next_retry_at=NULL
          WHERE ${identity} AND attempts=? AND (status='sending' OR (status='suppressed' AND error='push_disabled'))`,
          [clock().toISOString(), receipt, ...owned]).changes) throw new Error('推送领取状态已变化');
        sent++;
      } catch (error) {
        if (providerAccepted) {
          failed++;
          addLog('warn', 'system', 'FCM 已接受，投递状态需核对', { event: 'push_delivery_unconfirmed', notificationId: d.id });
          continue;
        }
        // Provider text can contain identifiers. Persist only the error category.
        const raw = String((error as { code?: string })?.code || '');
        const code = /^(messaging\/[a-z-]+|app\/[a-z-]+|configuration_(missing|invalid))$/.test(raw) ? raw : 'transport_failure';
        if (['messaging/registration-token-not-registered', 'messaging/invalid-registration-token',
          'messaging/installation-not-found'].includes(code)) revoke(device);
        const delay = [15_000, 30_000, 60_000][d.attempts];
        const next = delay ? new Date(clock().getTime() + delay).toISOString() : null;
        run(`UPDATE android_push_deliveries SET status='failed',error=?,next_retry_at=? WHERE ${claim}`, [code, next, ...owned]);
        failed++;
      }
    }
  } finally {
    processing = false;
  }
  return { sent, failed };
}

export function createAndroidPushJobs(isReady:()=>boolean){let ticking=false;return createJobRunner([{name:'android-push',expression:'*/15 * * * * *',run:async()=>{if(!isReady()||ticking||!pushConfigured())return {status:'skipped',reason:!isReady()?'DATABASE_NOT_READY':ticking?'ALREADY_RUNNING':'PUSH_NOT_CONFIGURED'};ticking=true;try{await scanPushReminders();const result=await processPushQueue();if(result.failed)return {status:'failed',reason:'ANDROID_PUSH_DELIVERY_FAILED'};}finally{ticking=false;}}}],()=>addLog('error','system','Android Push 扫描失败',{event:'android_push_tick_failed'}));}
