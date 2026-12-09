import fs from 'node:fs/promises';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { fixtureToken } from './auth-fixture';

const base = 'http://127.0.0.1:4187';

async function login(context: BrowserContext, account = 'preview-settings') {
  const token = await fixtureToken(context, account + '@example.invalid');
  await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  await context.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
}

type NativeFixture = {
  notificationPermission: boolean;
  exactAlarmPermission: boolean;
  pendingLocal: { exact: boolean; dueAt: number } | null;
  localResult: string;
  notificationDiagnostics: { localChannelEnabled: boolean };
};

async function addAndroidBridge(page: Page, failReads = 0) {
  await page.addInitScript(failures => {
    let remaining = failures;
    const state = {
      version: 'synthetic', notificationPermission: true, exactAlarmPermission: false, pendingLocal: null,
      localResult: '尚未安排本地测试', fcmConfigured: false, fid: null, pendingRevocations: 0,
      installationId: 'synthetic-android-id', installationKey: 'synthetic-android-proof', binding: null,
      notificationDiagnostics: { androidApi: 36, localChannelEnabled: true, fcmChannelEnabled: true, googlePlayAvailable: true },
    } satisfies Omit<NativeFixture, 'notificationDiagnostics'> & Record<string, unknown>;
    const fixture = window as typeof window & { __orbitNativeTest: NativeFixture; __orbitNativeCalls: string[] };
    fixture.__orbitNativeTest = state;
    fixture.__orbitNativeCalls = [];
    const bridge: NonNullable<Window['OrbitNative']> = { postMessage(raw) {
      const { id, method, params } = JSON.parse(raw);
      fixture.__orbitNativeCalls.push(method);
      if (method === 'scheduleLocal') {
        fixture.__orbitNativeTest.pendingLocal = { exact: params.exact, dueAt: Date.now() + 60_000 };
        fixture.__orbitNativeTest.localResult = '合成本地测试已安排';
      }
      if (method === 'cancelLocal') fixture.__orbitNativeTest.pendingLocal = null;
      if (method === 'exactPermission') state.exactAlarmPermission = true;
      const error = method === 'status' && remaining-- > 0 ? '合成桥接读取失败' : undefined;
      queueMicrotask(() => bridge.onmessage?.({ data: JSON.stringify({ id, result: state, error }) }));
    } };
    window.OrbitNative = bridge;
  }, failReads);
}

test('notifications diagnostics navigates and returns, and keeps exact, non-exact and offline gates', async ({ context, page }) => {
  await login(context);
  await addAndroidBridge(page);
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto(base + '/settings/notifications');
  await expect(page.getByRole('heading', { name: '每日摘要' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^系统通知.*已开启/ })).toBeVisible();
  await page.getByRole('button', { name: '搜索设置', exact: true }).click();
  await page.getByRole('combobox', { name: '搜索设置' }).fill('通知诊断');
  await page.getByRole('combobox', { name: '搜索设置' }).press('Enter');
  await expect(page.getByRole('heading', {level:1,name:'通知诊断'})).toBeFocused();
  await expect(page).toHaveURL(base + '/settings/notifications/diagnostics');
  await expect(page.locator('main > .settings-heading-description')).toHaveText('检查本地提醒、推送服务及设备接收情况。');
  const local = page.getByRole('region', { name: '本地提醒测试' });
  const start = local.getByRole('button', { name: '开始测试' }), cancel = local.getByRole('button', { name: '取消测试' });
  const exact = local.getByRole('button', { name: '精确提醒', exact: true });
  const inexact = local.getByRole('button', { name: '非精确提醒', exact: true });
  await expect(start).toBeDisabled(); await expect(cancel).toBeDisabled();
  await expect(local.getByText(/精确提醒需要/)).toBeVisible();
  expect((await exact.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await exact.press('ArrowRight');
  await expect(inexact).toBeFocused(); await expect(inexact).toHaveAttribute('aria-pressed', 'true');
  await page.route('**/api/android-push', route => route.abort());
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByText(/服务端通知状态暂不可用/)).toBeVisible();
  await expect(start).toBeEnabled();
  await start.click();
  await expect(local.getByText(/非精确测试待触发/)).toBeVisible(); await expect(cancel).toBeEnabled();
  await cancel.click(); await expect(cancel).toBeDisabled();
  await local.getByRole('button', { name: '离线测试面板' }).click();
  expect(await page.evaluate(() => (window as typeof window & { __orbitNativeCalls: string[] }).__orbitNativeCalls)).toContain('openLocalDiagnostics');
  expect(await page.evaluate(() => window.__orbitHandleBack?.('system'))).toBe('handled');
  await expect(page).toHaveURL(base + '/settings/notifications');
  await page.getByRole('button', { name: /^闹钟和提醒/ }).click();
  await page.getByRole('link', { name: /^通知诊断/ }).click();
  await expect(exact).toHaveAttribute('aria-pressed', 'true');
  await expect(start).toBeEnabled(); await start.click();
  await expect(local.getByText(/^精确测试待触发/)).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.getByRole('navigation', { name: '设置分类' }).getByRole('link', { name: '通知与提醒' })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('button', { name: '发送测试' })).toBeDisabled();
  await page.getByRole('button', { name: '无谷歌服务设备说明' }).click();
  await expect(page.getByRole('link', { name: '查看荣耀 Push 申请条件' })).toBeVisible();
});

test('diagnostics direct URL in Web explains the requirement and returns', async ({ context, page }) => {
  await login(context);
  await page.setViewportSize({ width:1440,height:900 });
  await page.goto(base + '/settings/notifications?settings=android-notification-diagnostics');
  await expect(page).toHaveURL(base + '/settings/notifications/diagnostics?settings=android-notification-diagnostics');
  await page.getByRole('link', { name:'返回通知与提醒',exact:true }).first().click();
  const search = page.getByRole('combobox', {name:'搜索设置'});
  await search.fill('通知诊断');
  await search.press('Enter');
  await expect(page).toHaveURL(base + '/settings/notifications/diagnostics');
  await expect(page.getByRole('heading', { level: 1, name: '通知诊断' })).toBeFocused();
  const fallback = page.getByRole('status').filter({ hasText: '请在 Orbit Android 客户端中使用通知诊断' });
  await expect(fallback).toBeVisible();
  await expect(page.getByRole('button', { name: '开始测试' })).toHaveCount(0);
  await fallback.getByRole('link', { name: '返回通知与提醒' }).click();
  await expect(page.getByText('当前设备：Web')).toBeVisible();
});

test('library uses one export action and explicit rotate and revoke with no cancelled requests', async ({ context, page }) => {
  await login(context, 'preview-settings-library');
  const writes: string[] = [];
  let breakStatus = true;
  await page.route('**/api/integrations/library-token', route => {
    const method = route.request().method();
    if (method !== 'GET') writes.push(method);
    return method === 'GET' && breakStatus ? route.fulfill({ status: 503, json: { error: '令牌状态暂时不可用' } }) : route.continue();
  });
  await page.goto(base + '/settings/library');
  const exportRow = page.getByRole('button', { name: /^导出全库/ });
  await expect(exportRow).toHaveCount(1);
  const download = page.waitForEvent('download');
  await exportRow.click(); expect((await download).suggestedFilename()).toBe('library-export.json');
  await expect(page.getByRole('alert').filter({ hasText: '令牌状态暂时不可用' })).toBeVisible();
  breakStatus = false;
  await page.getByRole('button', { name: '重试令牌状态' }).click();
  await expect(page.getByText('尚未生成', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '生成令牌' }).click();
  const once = page.locator('.settings-token-once');
  await expect(once).toContainText('只显示一次');
  await page.setViewportSize({width:390,height:844});
  await page.getByRole('button',{name:'轮换令牌', exact:true}).click();
  const mobileConfirm = page.getByRole('dialog',{name:'轮换知识库发布令牌？'});
  const toast = page.locator('.oui-toast').filter({ hasText: '知识库发布令牌已生成' });
  await expect(toast).toBeVisible();
  const cancelOnPhone = mobileConfirm.getByRole('button',{name:'取消',exact:true});
  await expect(cancelOnPhone).toBeFocused();
  const [toastBox,cancelBox,confirmBox] = await Promise.all([toast.boundingBox(),cancelOnPhone.boundingBox(),mobileConfirm.getByRole('button',{name:'轮换令牌',exact:true}).boundingBox()]);
  expect(toastBox!.y + toastBox!.height).toBeLessThan(Math.min(cancelBox!.y,confirmBox!.y));
  await page.screenshot({path:test.info().outputPath('gate15-toast-confirm-390-light.png'),fullPage:true,animations:'disabled'});
  await cancelOnPhone.click();
  await page.setViewportSize({width:1440,height:900});
  const token = await once.locator('code').innerText();
  expect(token).toMatch(/^klp_[\w-]{43}$/);
  await expect(page.getByText(token.slice(0, 12) + '…', { exact: true })).toBeVisible();
  await expect(page.getByText('尚未使用', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /令牌前缀|最近使用/ })).toHaveCount(0);
  await page.getByRole('navigation', { name: '设置分类' }).getByRole('link', { name: '数据与备份' }).click();
  await page.getByRole('navigation', { name: '设置分类' }).getByRole('link', { name: '知识库' }).click();
  await expect(once).toHaveCount(0);
  expect(await page.evaluate(value => Object.values(localStorage).some(item => item.includes(value)), token)).toBe(false);

  const publication = page.getByRole('region', { name: '外部发布', exact: true });
  const rotate = publication.getByRole('button', { name: '轮换令牌', exact: true });
  const revoke = publication.getByRole('button', { name: '撤销令牌', exact: true });
  for (const [trigger, title] of [[rotate, '轮换知识库发布令牌？'], [revoke, '撤销知识库发布令牌？']] as const) {
    await trigger.click();
    const dialog = page.getByRole('dialog', { name: title });
    const cancel = dialog.getByRole('button', { name: '取消' });
    await expect(cancel).toBeFocused();
    await cancel.click();
    await expect(trigger).toBeFocused();
  }
  expect(writes).toEqual(['POST']);

  await rotate.click();
  await page.getByRole('dialog', { name: '轮换知识库发布令牌？' }).getByRole('button', { name: '轮换令牌' }).click();
  await expect(once.locator('code')).not.toHaveText(token);
  await revoke.click();
  await page.getByRole('dialog', { name: '撤销知识库发布令牌？' }).getByRole('button', { name: '撤销令牌' }).click();
  await expect(page.getByText('已撤销', { exact: true })).toBeVisible();
  await expect(once).toHaveCount(0);
  expect(writes).toEqual(['POST', 'POST', 'DELETE']);
});

test('backup dialogs isolate passwords, require inspection, and only restore on confirmation', async ({ context, page }) => {
  await login(context, 'preview-settings-backup');
  await page.setViewportSize({ width: 390, height: 844 });
  const writes: string[] = [];
  await page.route('**/api/backups/**', route => {
    writes.push(new URL(route.request().url()).pathname + new URL(route.request().url()).search);
    return route.continue();
  });
  await page.goto(base + '/settings/data');
  const create = page.getByRole('button', { name: /^创建加密备份/ }), restore = page.getByRole('button', { name: /^从备份恢复/ });
  const createDialog = page.getByRole('dialog', { name: '创建加密备份', exact: true });
  const recovery = page.getByRole('dialog', { name: '从备份恢复', exact: true });
  const password = '隔离测试 Backup 2026';
  await create.click();
  await expect(createDialog).toHaveClass(/oui-sheet-bottom/);
  const exportInput = createDialog.getByLabel('备份密码', { exact: true });
  await expect(exportInput).toBeFocused();
  const submit = createDialog.getByRole('button', { name: '导出加密备份' });
  await exportInput.fill('short');
  await expect(submit).toBeDisabled();
  await exportInput.fill(password);
  await createDialog.getByRole('button', { name: '取消', exact: true }).click();
  expect(writes).toEqual([]);
  await expect(create).toBeFocused();
  await create.click();
  await expect(exportInput).toHaveValue('');
  await exportInput.fill(password);
  const downloaded = page.waitForEvent('download');
  await submit.click();
  const backup = await downloaded;
  const file = { name: backup.suggestedFilename(), mimeType: 'application/octet-stream', buffer: await fs.readFile((await backup.path())!) };
  expect(file.name).toMatch(/\.aicalendar-backup$/);
  await expect(createDialog).toHaveCount(0);
  await restore.click();
  const recoverInput = recovery.getByLabel('恢复密码', { exact: true });
  const inspect = recovery.getByRole('button', { name: '检查备份内容' });
  await expect(recoverInput).toHaveCount(0);
  await expect(inspect).toBeDisabled();
  const picker = recovery.getByLabel('选择备份文件', { exact: true });
  await expect(picker).toBeFocused();
  await expect(picker).toHaveAttribute('accept', '.aicalendar-backup,application/octet-stream');
  await picker.setInputFiles(file);
  await expect(recoverInput).toHaveValue('');
  await recoverInput.fill('wrong-password');
  await inspect.click();
  await expect(recovery.getByRole('alert')).toContainText(/密码错误|文件已经损坏/);
  await expect(recovery.getByText(file.name, { exact: true })).toBeVisible();
  await recoverInput.fill(password);
  await inspect.click();
  await expect(recovery.getByText('备份预览', { exact: true })).toBeFocused();
  await expect(recovery.getByText('preview-settings-backup@example.invalid')).toBeVisible();
  const replace = recovery.getByRole('button', { name: '替换当前数据' });
  const confirmation = page.getByRole('dialog', { name: '替换当前数据？', exact: true });
  await replace.click();
  const cancel = confirmation.getByRole('button', { name: '取消' });
  await expect(cancel).toBeFocused();
  await cancel.click();
  await expect(replace).toBeFocused();
  expect(writes).toEqual(['/api/backups/export', '/api/backups/inspect', '/api/backups/inspect']);

  await replace.click();
  await confirmation.getByRole('button', { name: '替换当前数据', exact: true }).click();
  await expect(recovery).toHaveCount(0);
  await expect(restore).toBeFocused();
  expect(writes.slice(-1)).toEqual(['/api/backups/restore?mode=replace']);
  await restore.click();
  await expect(recoverInput).toHaveCount(0);
  await expect(inspect).toBeDisabled();
  await recovery.getByRole('button', { name: '取消', exact: true }).click();
  await page.setViewportSize({ width: 1440, height: 900 });
  await create.click();
  await expect(createDialog).not.toHaveClass(/oui-sheet-bottom/);
  await expect(exportInput).toHaveValue('');
});

test('a failed first Android status can be retried without leaving diagnostics', async ({ context, page }) => {
  await login(context);
  await addAndroidBridge(page, 1);
  await page.goto(base + '/settings/notifications/diagnostics');
  await expect(page.getByRole('alert')).toContainText('合成桥接读取失败');
  await page.getByRole('button', {name:'重新读取',exact:true}).click();
  await expect(page.getByRole('region',{name:'本地提醒测试'})).toBeVisible();
});

for (const [width,height] of [[360,800],[390,844],[1440,900]]) for (const theme of ['light','dark']) {
  test(`Gate 1.5 diagnostic segments align at ${width} ${theme}`, async ({ context, page }) => {
    await login(context);
    await addAndroidBridge(page);
    await page.setViewportSize({width,height});
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.addInitScript(value=>localStorage.setItem('theme',value),theme);
    await page.goto(base + '/settings/notifications/diagnostics');
    const segmented = page.getByRole('group',{name:'本地提醒测试方式'});
    const options = segmented.getByRole('button');
    for (const i of [0,1]) {
      await options.nth(i).click();
      const [left,right,indicator] = await Promise.all([
        options.first().boundingBox(),options.last().boundingBox(),segmented.locator('.oui-segmented-indicator').boundingBox(),
      ]);
      expect(left!.width).toBeCloseTo(right!.width,0);
      expect(indicator!.width).toBeCloseTo(left!.width,0);
      expect(indicator!.x).toBeCloseTo((i===0?left:right)!.x,0);
    }
    await segmented.screenshot({path:test.info().outputPath(`gate15-segments-${width}-${theme}.png`),animations:'disabled'});
  });
}

const drawer = (page: Page) => page.getByRole('dialog',{name:'个人菜单',exact:true});
const permissionCard = (page: Page) => drawer(page).locator('.account-notification-notice');

async function notificationEnvironment(page: Page, permission: NotificationPermission | 'unavailable') {
  await page.addInitScript(value => {
    const fixture = window as typeof window & { __permissionRequests: number; __noticeTitles: string[] };
    fixture.__permissionRequests = 0;
    fixture.__noticeTitles = [];
    if (value === 'unavailable') {
      Object.defineProperty(window,'Notification',{configurable:true,value:undefined});
    } else {
      class TestNotification {
        static permission = value;
        static async requestPermission() { fixture.__permissionRequests++; return 'granted'; }
        constructor(title: string) { fixture.__noticeTitles.push(title); }
      }
      Object.defineProperty(window,'Notification',{configurable:true,value:TestNotification});
    }
  }, permission);
}

for (const [width,height] of [[360,800],[390,844],[768,1024],[1440,900]]) for (const theme of ['light','dark']) {
  test(`calendar and avatar notification guidance at ${width} ${theme}`, async ({ context, page }) => {
    await login(context);
    await notificationEnvironment(page,'default');
    await page.setViewportSize({width,height});
    await page.addInitScript(value=>localStorage.setItem('theme',value),theme);
    await page.goto(base + '/schedule');
    await expect(page.getByRole('button',{name:'添加日程',exact:true})).toBeVisible();
    await expect(page.getByText('你有日程设置了提醒，请开启浏览器通知权限')).toHaveCount(0);
    await page.screenshot({path:test.info().outputPath(`gate15-calendar-${width}-${theme}.png`),fullPage:true,animations:'disabled'});
    await page.getByRole('button',{name:'个人菜单',exact:true}).click();
    await expect(permissionCard(page)).toContainText('浏览器通知尚未授权');
    const close = permissionCard(page).getByRole('button',{name:'关闭通知权限提示'});
    expect((await close.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({path:test.info().outputPath(`gate15-avatar-${width}-${theme}.png`),fullPage:true,animations:'disabled'});
    expect(await page.evaluate(()=>(window as typeof window & {__permissionRequests:number}).__permissionRequests)).toBe(0);
    if (width === 390 && theme === 'light') {
      await permissionCard(page).getByRole('button',{name:'前往设置'}).click();
      await expect(page).toHaveURL(base + '/settings/notifications');
      await expect(page.getByRole('button',{name:'授权此浏览器'})).toBeVisible();
      expect(await page.evaluate(()=>(window as typeof window & {__permissionRequests:number}).__permissionRequests)).toBe(0);
    }
  });
}

for (const permission of ['granted','denied','unavailable'] as const) {
  test(`avatar checks web notification state ${permission} without requesting permission`, async ({context,page})=>{
    await login(context);
    await notificationEnvironment(page,permission);
    await page.goto(base+'/');
    await page.getByRole('button',{name:'个人菜单',exact:true}).click();
    if (permission==='denied') await expect(permissionCard(page)).toContainText('浏览器已阻止通知');
    else await expect(permissionCard(page)).toHaveCount(0);
    expect(await page.evaluate(()=>(window as typeof window & {__permissionRequests:number}).__permissionRequests)).toBe(0);
  });
}

test('Android avatar guidance follows native permission and ignores the browser permission', async ({context,page})=>{
  await login(context);
  await notificationEnvironment(page,'default');
  await addAndroidBridge(page);
  await page.goto(base+'/');
  await page.getByRole('button',{name:'个人菜单',exact:true}).click();
  await expect.poll(() => page.evaluate(()=>(window as typeof window & {__orbitNativeCalls:string[]}).__orbitNativeCalls.includes('status'))).toBe(true);
  await expect(permissionCard(page)).toHaveCount(0);
  await page.evaluate(()=>{
    (window as typeof window & {__orbitNativeTest: NativeFixture}).__orbitNativeTest.notificationPermission=false;
    window.dispatchEvent(new Event('orbit:android-state'));
  });
  await expect(permissionCard(page)).toContainText('手机通知未开启');
  await expect(permissionCard(page)).not.toContainText('浏览器');
  expect(await page.evaluate(()=>(window as typeof window & {__permissionRequests:number}).__permissionRequests)).toBe(0);
});

test('avatar dismissal survives refresh and signing into either account in the same browser', async ({context,page})=>{
  const first = await fixtureToken(context,'preview-settings@example.invalid');
  const second = await fixtureToken(context,'preview-guards@example.invalid');
  await notificationEnvironment(page,'default');
  await page.addInitScript(token=>{ if (!localStorage.getItem('aicalendar_token')) localStorage.setItem('aicalendar_token',token); },first);
  await page.goto(base+'/');
  const menu = page.getByRole('button',{name:'个人菜单',exact:true});
  await menu.click();
  await permissionCard(page).getByRole('button',{name:'关闭通知权限提示'}).click();
  await expect(permissionCard(page)).toHaveCount(0);
  await page.reload();
  await menu.click();
  await expect(permissionCard(page)).toHaveCount(0);
  await page.evaluate(token=>localStorage.setItem('aicalendar_token',token),second);
  await page.reload();
  await menu.click();
  await expect(drawer(page)).toContainText('preview-guards@example.invalid');
  await expect(permissionCard(page)).toBeVisible();
  await page.evaluate(token=>localStorage.setItem('aicalendar_token',token),first);
  await page.reload();
  await menu.click();
  await expect(drawer(page)).toContainText('preview-settings@example.invalid');
  await expect(permissionCard(page)).toHaveCount(0);
});

test('calendar refresh replaces browser timers and the channel preference can suppress them', async ({context,page})=>{
  const token=await fixtureToken(context,'preview-schedule-recovery@example.invalid');
  const headers={Authorization:'Bearer '+token};
  await context.addInitScript(value=>localStorage.setItem('aicalendar_token',value),token);
  await notificationEnvironment(page,'granted');
  const clock = new Date('2026-12-09T02:00:00Z');
  await page.clock.install({time:clock});
  const title='隔离日历计时器';
  const start=new Date(clock.getTime()+15*60_000+20_000).toISOString();
  const created=await context.request.post(base+'/api/schedules',{
    headers,data:{title,start_time:start,type:'event',priority:'medium',reminders:['15']},
  });
  expect(created.status()).toBe(200);
  const {schedule}=await created.json();
  const deliveries=()=>page.evaluate(value=>(window as typeof window & {__noticeTitles:string[]}).__noticeTitles.filter(title=>title===value).length,title);
  const refresh=async ()=>{
    const response=page.waitForResponse(res=>res.url().endsWith('/api/notification-preferences')&&res.request().method()==='GET');
    await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
    await response;
  };
  try {
    const firstRead=page.waitForResponse(res=>res.url().endsWith('/api/notification-preferences')&&res.request().method()==='GET');
    await page.goto(base+'/schedule');
    await expect(page.getByRole('button',{name:'添加日程',exact:true})).toBeVisible();
    await firstRead;
    await refresh();
    await refresh();
    await page.clock.runFor(21_000);
    await expect.poll(deliveries).toBe(1);

    await page.route('**/api/notification-preferences',route=>route.fulfill({json:{preference:{browserEnabled:false}}}));
    await page.clock.setSystemTime(clock);
    const preferenceRead=page.waitForResponse(res=>res.url().endsWith('/api/notification-preferences')&&res.request().method()==='GET');
    await page.reload();
    await preferenceRead;
    await page.clock.runFor(21_000);
    expect(await deliveries()).toBe(0);
  } finally {
    await context.request.delete(base+'/api/schedules/'+schedule.id,{headers});
  }
});
