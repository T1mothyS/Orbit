export interface AndroidStatus {
  developerTools?:boolean;
  notificationDiagnostics?: {
    androidApi: number;
    personal: boolean;
    urgentChannelEnabled?: boolean;
    urgentAudible?: boolean;
    bootReceived?: boolean | null;
    localChannelEnabled: boolean;
    fcmChannelEnabled: boolean;
    googlePlayAvailable: boolean;
  };
  reminderSync?: { count: number; lastSyncAt: number; accessExpiresAt: number; result: string; lastOutcome?: string; lastOutcomeAt?: number; batteryUnrestricted: boolean };
  version:string; installationId:string; installationKey:string; fid:string|null;
  notificationPermission:boolean; exactAlarmPermission:boolean; fcmConfigured:boolean;
  fcmState:string; binding:{accountId:string;id:string;generation:string}|null;
  pendingLocal:{dueAt:number;exact:boolean}|null; localResult:string; fcmResult:string;
  pendingNotification:string|null; pendingRevocations:number;
}
declare global {interface Window {OrbitNative?:{postMessage(message:string):void;onmessage?:((event:{data:string})=>void)|null}}}
const pending=new Map<string,{resolve:(value:any)=>void;reject:(error:Error)=>void;timer:ReturnType<typeof setTimeout>}>();
export const isAndroid = () => !!window.OrbitNative;
export function androidCall<T=AndroidStatus>(method:string,params:Record<string,unknown>={}):Promise<T>{
  const bridge=window.OrbitNative;if(!bridge)return Promise.reject(new Error('请在 Orbit Android 客户端中操作'));
  bridge.onmessage=event=>{try{const response=JSON.parse(event.data),request=pending.get(response.id);if(!request)return;clearTimeout(request.timer);pending.delete(response.id);response.error?request.reject(new Error(response.error)):request.resolve(response.result);}catch{/* Ignore malformed bridge replies. */}};
  const id=crypto.randomUUID();
  return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{pending.delete(id);reject(new Error('Android 操作超时，请重试'));},20000);pending.set(id,{resolve,reject,timer});bridge.postMessage(JSON.stringify({version:1,id,method,params}));});
}
let syncing:Promise<AndroidStatus>|undefined;
let logoutBinding: { id: string; generation: string; key: string } | undefined;
export function syncAndroid():Promise<AndroidStatus>{
  if(syncing)return syncing;
  syncing=(async()=>{
    const authToken=localStorage.getItem('aicalendar_token');
    const headers={Authorization:`Bearer ${authToken||''}`};
    const me=await fetch('/api/auth/me',{headers});if(!me.ok)throw new Error('请登录后重试');
    const {user}=await me.json();
    if(authToken!==localStorage.getItem('aicalendar_token'))throw new Error('登录状态已变化');
    const status=await androidCall('account',{accountId:user.id});
    const response=await fetch('/api/android-push/devices',{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({installationId:status.installationId,installationKey:status.installationKey,fid:status.fid,permission:status.notificationPermission,label:status.notificationDiagnostics?.personal?'Orbit Android 个人版':'Orbit Android',version:status.version})});
    const value=await response.json();if(!response.ok)throw new Error(value.error||'设备注册失败');
    try{
      if(authToken!==localStorage.getItem('aicalendar_token'))throw new Error('登录状态已变化');
      await androidCall('binding',{accountId:user.id,id:value.id,generation:value.generation,fid:status.fid});
      logoutBinding = { id: value.id, generation: value.generation, key: status.installationKey };
    }catch(e){await androidCall('abandonBinding',{id:value.id,generation:value.generation});throw e;}
    const bound = await androidCall('status');
    if (!bound.reminderSync || bound.reminderSync.accessExpiresAt > Date.now() + 24 * 60 * 60_000) return bound;
    const grant = await fetch('/api/android-push/reminder-sync-access', {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId: value.id }), signal: AbortSignal.timeout(15_000),
    });
    if (grant.status === 404) return bound; // A newer APK can run the previous server during rollout.
    if (!grant.ok) throw new Error('无法获取手机提醒同步权限');
    const { credential, expiresAt } = await grant.json();
    if (authToken !== localStorage.getItem('aicalendar_token')) throw new Error('登录状态已变化');
    return androidCall('reminderSyncAccess', { accountId: user.id, deviceId: value.id, generation: value.generation, credential, expiresAt });
  })().finally(()=>{syncing=undefined;});return syncing;
}
export function androidLogout() {
  if (!isAndroid()) return;
  const previous = logoutBinding;
  logoutBinding = undefined;
  void androidCall('logout').catch(() => undefined);
  if (previous) void fetch('/api/android-push/revoke', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(previous), keepalive: true,
  }).catch(() => undefined);
}
