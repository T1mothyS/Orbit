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
  await expect(page.getByRole('heading', { level: 1, name: '通知与提醒', exact: true })).toBeVisible();
  await expect(search).toBeFocused();
  await expect(search).toHaveAttribute('aria-activedescendant', 'setting-result-android-notification-diagnostics');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(base + '/settings/notifications/diagnostics');
  await expect(page.getByRole('heading', { level: 1, name: '通知诊断' })).toBeFocused();
  const fallback = page.getByRole('status').filter({ hasText: '请在 Orbit Android 客户端中使用通知诊断' });
  await expect(fallback).toBeVisible();
  await expect(page.getByRole('button', { name: '开始测试' })).toHaveCount(0);
  await fallback.getByRole('link', { name: '返回通知与提醒' }).click();
  await expect(page.getByText('当前设备：Web')).toBeVisible();
});

async function failClipboardWrite(page: Page, attempt: number) {
  await page.addInitScript(failure => {
    let count = 0;
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => {
      if (++count === failure) throw new Error('Clipboard unavailable');
    } } });
    document.execCommand = () => false;
  }, attempt);
}

function hitsCenter(element: Element) {
  const box = element.getBoundingClientRect();
  return element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
}

test('library uses one export action and explicit rotate and revoke with no cancelled requests', async ({ context, page }) => {
  await login(context, 'preview-settings-library');
  await failClipboardWrite(page, 1);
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
  await expect(exportRow).toContainText('已开始下载完整知识库');
  await expect(page.getByRole('alert').filter({ hasText: '令牌状态暂时不可用' })).toBeVisible();
  breakStatus = false;
  await page.getByRole('button', { name: '重试令牌状态' }).click();
  await expect(page.getByText('尚未生成', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '生成令牌' }).click();
  const once = page.locator('.settings-token-once');
  await expect(once).toContainText('只显示一次');
  await page.setViewportSize({width:390,height:844});
  const toast = page.locator('.oui-toast').filter({ hasText: '知识库发布令牌已生成' });
  await expect(toast).toBeVisible();
  const copy = once.getByRole('button', { name: '复制令牌' });
  await copy.click();
  await expect(once.getByRole('alert')).toHaveText('自动复制失败，请手动选择令牌');
  await copy.click();
  await expect(once.getByRole('alert')).toHaveCount(0);
  await expect(once).toContainText('令牌已复制');
  for (const action of [exportRow, ...['轮换令牌', '撤销令牌'].map(name => page.getByRole('button', { name, exact: true }))]) {
    await expect(action).toBeInViewport();
    expect(await action.evaluate(hitsCenter)).toBe(true);
  }
  await page.getByRole('button',{name:'轮换令牌', exact:true}).click();
  const mobileConfirm = page.getByRole('dialog',{name:'轮换知识库发布令牌？'});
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
  await expect(exportRow).toContainText('下载当前账号的完整知识库');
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
  await expect(once).not.toContainText('令牌已复制');
  await expect(toast).toHaveCount(1);
  await revoke.click();
  await page.getByRole('dialog', { name: '撤销知识库发布令牌？' }).getByRole('button', { name: '撤销令牌' }).click();
  await expect(page.getByText('已撤销', { exact: true })).toBeVisible();
  await expect(once).toHaveCount(0);
  expect(writes).toEqual(['POST', 'POST', 'DELETE']);
});

for (const scenario of ['search', 'write failure', 'copy failure']) {
  test(`library feedback isolates ${scenario} on a phone`, async ({ context, page }) => {
    await login(context, 'preview-settings-library');
    await page.setViewportSize({ width: 390, height: 844 });
    let writes = 0;
    await page.route('**/api/integrations/library-token', route => {
      if (route.request().method() === 'GET') return route.fulfill({ json: { status: { active: false } } });
      if (++writes === 2) return route.fulfill({ status: 503, json: { error: '轮换暂不可用，请重试' } });
      return route.fulfill({ json: { status: { active: true, prefix: '示例' }, token: '演示文本' + writes } });
    });
    await failClipboardWrite(page, 2);
    await page.goto(base + '/settings/library');
    await page.getByRole('button', { name: '生成令牌', exact: true }).click();
    const notice = page.locator('.oui-toast').filter({ hasText: '知识库发布令牌已生成' });
    const once = page.locator('.settings-token-once');
    await expect(notice).toBeVisible();
    await expect(once.locator('code')).toHaveText('演示文本1');
    if (scenario === 'search') {
      await page.getByRole('button', { name: '搜索设置', exact: true }).click();
      const search = page.getByRole('combobox', { name: '搜索设置' });
      await search.fill('知识库');
      const first = page.getByRole('listbox', { name: '设置搜索结果' }).getByRole('option').first();
      await expect(first).toBeVisible();
      expect(await first.evaluate(hitsCenter)).toBe(true);
      await expect(notice).toBeVisible();
      await first.click();
      await expect(page.getByRole('listbox', { name: '设置搜索结果' })).toHaveCount(0);
    } else if (scenario === 'write failure') {
      const area = page.getByRole('region', { name: '外部发布', exact: true });
      const rotate = async () => {
        await area.getByRole('button', { name: '轮换令牌', exact: true }).click();
        const dialog = page.getByRole('dialog', { name: '轮换知识库发布令牌？' });
        await dialog.getByRole('button', { name: '轮换令牌', exact: true }).click();
        await expect(dialog).toHaveCount(0);
      };
      await rotate();
      await expect(area.getByRole('alert')).toHaveText('轮换暂不可用，请重试');
      await expect(area.getByRole('alert')).toBeVisible();
      await expect(notice).toHaveCount(0);
      await expect(once.locator('code')).toHaveText('演示文本1');
      await rotate();
      await expect(once.locator('code')).toHaveText('演示文本3');
      await expect(page.getByText('轮换暂不可用，请重试', { exact: true })).toHaveCount(0);
      await expect(notice).toHaveCount(1);
      expect(await page.getByRole('button', { name: /^导出全库/ }).evaluate(hitsCenter)).toBe(true);
      expect(writes).toBe(3);
    } else {
      const copy = once.getByRole('button', { name: '复制令牌' });
      await copy.click();
      await expect(copy).toHaveAttribute('data-copied', 'true');
      await copy.click();
      await expect(once.getByRole('alert')).toHaveText('自动复制失败，请手动选择令牌');
      expect(await copy.getAttribute('data-copied')).toBeNull();
      await expect(once).not.toContainText('令牌已复制');
    }
  });
}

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

const reportTokenPath = '**/api/integrations/daily-report-token';
const reportTokenCard = (page: Page) => page.locator('#setting-daily-report-mnulcn');
const reportPage = '/settings/reports/delivery';
const integrationPage = '/settings/integrations';

test('daily report token retries, requires rotation and revocation confirmation, and clears the reveal on tab exit', async ({ context, page }) => {
  await login(context, 'preview-settings-library');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  let failRead = true;
  const writes: string[] = [];
  await page.route(reportTokenPath, route => {
    const method = route.request().method();
    if (method !== 'GET') writes.push(method);
    if (failRead && method === 'GET') return route.fulfill({ status: 503, json: { error: '合成读取失败' } });
    return route.continue();
  });
  await page.goto(base + reportPage + '?settings=setting-daily-report-mnulcn');
  const card = reportTokenCard(page);
  await expect(card.getByRole('alert')).toContainText('日报令牌状态加载失败');
  await page.screenshot({ path: test.info().outputPath('gate2-state-report-error.png') });
  failRead = false;
  await card.getByRole('button', { name: '重试令牌状态' }).click();
  await expect(card.getByRole('status')).toContainText('尚未生成');
  await card.getByRole('button', { name: '生成令牌' }).click();
  const reveal = card.locator('.settings-token-once');
  await expect(reveal.getByText('只显示一次')).toBeVisible();
  await expect(card.getByText('尚未使用')).toBeVisible();
  const code = reveal.locator('code');
  const firstToken = await code.innerText();
  expect(firstToken.length).toBeGreaterThan(20);

  await card.getByRole('button', { name: '轮换令牌' }).click();
  const rotation = page.getByRole('dialog', { name: '轮换日报令牌？' });
  await expect(rotation.getByRole('button', { name: '取消' })).toBeFocused();
  await page.screenshot({ path: test.info().outputPath('gate2-state-report-rotate.png'), mask: [code], maskColor: '#64748b' });
  await rotation.getByRole('button', { name: '取消' }).click();
  expect(writes).toEqual(['POST']);
  await card.getByRole('button', { name: '轮换令牌' }).click();
  await rotation.getByRole('button', { name: '轮换令牌' }).click();
  await expect(code).not.toHaveText(firstToken);

  await page.getByRole('tab', { name: '个性化' }).click();
  await page.getByRole('tab', { name: '接收与邮件' }).click();
  await expect(card.getByRole('status')).toContainText('已启用');
  await expect(reveal).toHaveCount(0);
  const revoke = card.getByRole('button', { name: '撤销令牌' });
  await revoke.click();
  const confirmation = page.getByRole('dialog', { name: '撤销日报令牌？' });
  await confirmation.getByRole('button', { name: '取消' }).click();
  expect(writes).toEqual(['POST', 'POST']);
  await revoke.click();
  await confirmation.getByRole('button', { name: '撤销令牌' }).click();
  await expect(card.getByRole('status')).toContainText('已撤销');
  expect(writes).toEqual(['POST', 'POST', 'DELETE']);

  const cloud = page.getByRole('switch', { name: '接收并转发 Cloud 日报' });
  await expect(cloud).not.toBeChecked();
  await cloud.click();
  await expect(cloud).toBeChecked();
  await expect(page.getByText(/日报来源接收设置已保存/)).toBeVisible();
  await page.route('**/api/daily-report/delivery-policy', route => route.request().method() === 'PUT'
    ? route.fulfill({ status: 503, json: { error: '合成来源保存失败' } }) : route.continue());
  await cloud.click();
  await expect(page.getByRole('alert').filter({ hasText: '合成来源保存失败' })).toBeVisible();
  await expect(cloud).toBeChecked();
});

const gate2CalDavPlan = {
  complete: false, scopeVersion: 'synthetic-scope', planToken: 'synthetic-plan', migrationRequired: true,
  counts: { event: 2, todo: 1 }, breakdown: { completed: 2, current_cycle: 1 },
  exclusions: { unscheduled: 1 },
  operations: [{ action: 'create', sourceId: 'sample-event' }, { action: 'delete', sourceId: 'sample-old-event' }],
  sourceMappings: [{ cycleId: 'sample-cycle', taskId: 'sample-task', sourceId: 'sample-cycle-schedule',
    derivedSourceIds: ['sample-cycle-projection'], current: false, status: 'completed', enabled: false, included: true }],
  issues: [{ code: 'AMBIGUOUS_ALL_DAY_RANGE', sourceId: 'sample-long-calendar-source-'.repeat(5) }],
};

async function fixtureCalDav(page: Page) {
  const requests: { action: string; body: unknown }[] = [];
  let confirmed = false, enabled = false, locked = false;
  await page.route('**/api/integrations/caldav/*', route => {
    const action = route.request().url().split('/').at(-1)!;
    if (route.request().method() === 'POST') requests.push({ action, body: route.request().postDataJSON() });
    if (locked && action === 'preview') return route.fulfill({ status: 409, json: { error: 'BRIDGE_LOCKED' } });
    if (action === 'preview') return route.fulfill({ json: gate2CalDavPlan });
    if (action === 'sync') {
      confirmed = true;
      return route.fulfill({ json: { complete: true } });
    }
    if (action === 'automation') enabled = route.request().postDataJSON().enabled;
    return route.fulfill({ json: { enabled, writeEnabled: true, automationAvailable: true, includeCompleted: true,
      mode: 'full-one-way', scopeVersion: gate2CalDavPlan.scopeVersion,
      ...(confirmed ? { confirmedScope: gate2CalDavPlan.scopeVersion } : {}),
    } });
  });
  return { requests, lock: () => { locked = true; } };
}

test('CalDAV preview disclosure, scoped write, phone verification and failure recovery', async ({ context, page }) => {
  await login(context);
  const fixture = await fixtureCalDav(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(base + integrationPage); await page.getByRole('button', { name: /^同步状态/ }).click();
  const caldav = page.locator('#settings-caldav');
  const preview = caldav.getByRole('button', { name: '预览变更', exact: true });
  await expect(preview).toHaveClass(/oui-setting-disclosure/);
  await expect(caldav.getByRole('button', {name: '刷新状态', exact: true})).toBeEnabled();
  await expect(caldav.getByRole('button', {name: '确认同步'})).toHaveCount(0);
  await preview.click();
  await expect(preview).toHaveClass(/oui-setting-disclosure/);
  await expect(caldav.getByRole('button', {name: '确认同步'})).toHaveClass(/oui-button--primary/);
  const operations = caldav.getByRole('button', { name: /^查看逐项变更/ });
  await expect(operations).toHaveAttribute('aria-expanded', 'false');
  await operations.focus();
  await operations.press('Enter');
  await expect(operations).toHaveAttribute('aria-expanded', 'true');
  await expect(caldav.getByText(/sample-old-event/)).toBeVisible();
  const auto = caldav.getByRole('switch', { name: '自动同步' });
  await expect(auto).toBeDisabled();
  const sync = caldav.getByRole('button', { name: '确认同步' });
  await sync.click();
  const confirm = page.getByRole('dialog', { name: '执行本次同步？' });
  await expect(confirm).toContainText('撤回 1 条手机投影');
  await expect(confirm).toContainText('升级同步账本');
  await page.screenshot({ path: test.info().outputPath('gate2-state-caldav-confirm.png') });
  await confirm.getByRole('button', { name: '取消' }).click();
  expect(fixture.requests.map(item => item.action)).toEqual(['preview']);
  await sync.click();
  await confirm.getByRole('button', { name: '执行同步' }).click();
  await expect(caldav.getByText(/已写入 CalDAV/)).toBeVisible();
  expect(fixture.requests[1]).toEqual({ action: 'sync', body: { planToken: gate2CalDavPlan.planToken } });
  await expect(auto).toBeDisabled();
  await caldav.getByRole('checkbox', { name: '我已完成手机核心验证' }).check();
  await auto.click();
  await expect(auto).toBeChecked();
  expect(fixture.requests[2]).toEqual({ action: 'automation', body: { enabled: true, scopeVersion: gate2CalDavPlan.scopeVersion, phoneVerified: true } });
  fixture.lock();
  await preview.click();
  await expect(caldav.getByRole('alert')).toBeVisible();
  await expect(sync).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('gate2-state-caldav-error.png') });
});

const gate2MailAccount = { configured: true, enabled: true, provider: 'qq', username: 'orbit-qa@example.invalid',
  encryptionConfigured: true, updatedAt: '2026-12-09T03:00:00Z' };

test('mail actions use their own loading and confirmation, and authorization input clears on tab exit', async ({ context, page }) => {
  await login(context);
  await page.setViewportSize({ width: 360, height: 800 });
  const actions: string[] = [];
  await page.route('**/api/user-mail-account', route => {
    const method = route.request().method();
    if (method !== 'GET') actions.push(method);
    return route.fulfill({ json: { account: method === 'DELETE' ? { ...gate2MailAccount, configured: false } : gate2MailAccount } });
  });
  await page.route('**/api/user-mail-account/test', route => {
    actions.push('TEST');
    return route.fulfill({ json: { result: { status: 'OK', unreadCount: 2 } } });
  });
  await page.goto(base + reportPage); await page.getByRole('button', { name: /^邮箱账号/ }).click();
  const mail = page.locator('#settings-mail');
  const key = mail.getByLabel('客户端授权码', { exact: true });
  const save = mail.getByRole('button', { name: '保存邮箱配置' });
  await expect(save).toHaveCount(0);
  await key.fill('synthetic-memory-only');
  await expect(save).toHaveClass(/oui-button--primary/);
  await expect(save).toBeEnabled();
  const [input, button] = await Promise.all([key.boundingBox(), save.boundingBox()]);
  expect(button!.y).toBeGreaterThanOrEqual(input!.y + input!.height);
  await key.fill('synthetic-memory-only');
  const personal = page.getByRole('tab', { name: '个性化' });
  const discard = page.getByRole('dialog', { name: '放弃未保存的修改？', exact: true });
  await personal.click();
  const keep = discard.getByRole('button', { name: '继续编辑' });
  await expect(keep).toBeFocused();
  await keep.click();
  await expect(discard).toBeHidden();
  await expect(page.getByRole('tab', { name: '接收与邮件' })).toBeFocused();
  await expect(key).toHaveValue('synthetic-memory-only');
  await personal.click();
  await discard.getByRole('button', { name: '放弃修改', exact: true }).click();
  await expect(personal).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('tab', { name: '接收与邮件' }).click();
  await expect(key).toHaveValue('');
  expect(actions).toEqual([]);

  await mail.getByRole('button', { name: '测试读取' }).click();
  const tested = page.locator('.oui-toast').filter({ hasText: 'QQ 邮箱读取成功' });
  await expect(tested).toBeVisible();
  await tested.getByRole('button', { name: '关闭操作反馈' }).click();
  const remove = mail.getByRole('button', { name: '删除配置' });
  await expect(remove).toHaveClass(/oui-button--danger/);
  await remove.click();
  const dialog = page.getByRole('dialog', { name: '删除 QQ 邮箱配置？' });
  await page.screenshot({ path: test.info().outputPath('gate2-state-mail-confirm.png') });
  await dialog.getByRole('button', { name: '取消' }).click();
  expect(actions).toEqual(['TEST']);
  await remove.click();
  await dialog.getByRole('button', { name: '删除配置' }).click();
  await expect(mail.getByText('尚未配置 QQ 邮箱。', { exact: true })).toBeVisible();
  expect(actions).toEqual(['TEST', 'DELETE']);
});

test('admin search uses a stacked credential field and requires explicit removal', async ({ context, page }) => {
  await login(context, 'preview');
  await page.setViewportSize({ width: 390, height: 844 });
  const keys: string[] = [];
  let configured = true, failSave = true;
  await page.route('**/api/orbit/search', route => {
    if (route.request().method() === 'PUT') {
      const { key } = route.request().postDataJSON();
      keys.push(key);
      if (failSave) return route.fulfill({ status: 503, json: { error: '合成搜索配置保存失败' } });
      configured = !!key;
    }
    return route.fulfill({ json: { configured, used: 1, limit: 20, stopped: false } });
  });
  await page.goto(base + '/settings/ai'); await page.getByRole('button', { name: /^联网搜索/ }).click();
  const secret = page.locator('#settings-search-key');
  await expect(secret).toHaveCount(0);
  await page.getByRole('button', {name:/^服务端 Tavily Key/}).click();
  const area = page.locator('.settings-detail').filter({has: page.getByText(/使用 Tavily 搜索/)});
  const save = area.getByRole('button', { name: '保存 Key' });
  const remove = area.getByRole('button', { name: '移除服务端 Key' });
  await expect(remove).toBeEnabled();
  const [input, button] = await Promise.all([secret.boundingBox(), save.boundingBox()]);
  expect(button!.y).toBeGreaterThanOrEqual(input!.y + input!.height);
  await secret.fill('synthetic-search-key');
  await save.click();
  await expect(area.getByRole('alert')).toContainText('合成搜索配置保存失败');
  await expect(secret).toHaveValue('synthetic-search-key');
  await area.screenshot({ path: test.info().outputPath('gate2-state-search-error.png') });
  failSave = false;
  await save.click();
  await expect(secret).toHaveCount(0);
  await page.getByRole('button',{name:/^服务端 Tavily Key/}).click();
  await expect(secret).toHaveValue('');
  await area.getByRole('button',{name:'取消',exact:true}).click();
  await remove.click();
  const dialog = page.getByRole('dialog', { name: '移除服务端 Tavily Key？' });
  await page.screenshot({ path: test.info().outputPath('gate2-state-search-confirm.png') });
  await dialog.getByRole('button', { name: '取消' }).click();
  expect(keys).toEqual(['synthetic-search-key', 'synthetic-search-key']);
  await remove.click();
  await dialog.getByRole('button', { name: '移除服务端 Key' }).click();
  await expect(page.getByRole('button',{name:/^联网搜索/})).toContainText('未配置');
  expect(keys.at(-1)).toBe('');
});

for (const [width, height] of [[360,800], [390,844], [768,1024], [1440,900]]) for (const theme of ['light', 'dark']) {
  test(`Gate 2 settings and avatar at ${width} ${theme}`, async ({ context, page }) => {
    test.setTimeout(60_000);
    await login(context, 'preview');
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addInitScript(value => localStorage.setItem('theme', value), theme);
    await notificationEnvironment(page, 'default');
    await fixtureCalDav(page);

    await page.route(reportTokenPath, route => route.fulfill({ json: { status: {
      exists: true, active: true, prefix: 'synthetic', lastUsedAt: '2026-12-09T02:30:00Z',
    } } }));
    await page.route('**/api/user-mail-account', route => route.fulfill({ json: { account: gate2MailAccount } }));
    await page.route('**/api/orbit/search', route => route.fulfill({ json: { configured: true, used: 1, limit: 20, stopped: false } }));
    await page.route('**/api/orbit/chatgpt', route => route.fulfill({ json: { eligible: true, connected: false } }));

    const capture = async (name: string, area: ReturnType<Page['locator']>) => {
      await expect(area).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await area.screenshot({ path: test.info().outputPath(`gate2-${name}-${width}-${theme}.png`), animations: 'disabled' });
    };
    await page.goto(base + reportPage); await page.getByRole('button', { name: /^邮箱账号/ }).click();
    await page.getByRole('button', { name: /^外部工具授权/ }).click(); await expect(reportTokenCard(page).getByRole('status')).toContainText('已启用');
    await capture('report', page.locator('#settings-daily-report'));
    await expect(page.locator('#settings-mail').getByRole('button', { name: '测试读取' })).toBeEnabled();
    await capture('mail', page.locator('#settings-mail'));

    await page.goto(base + integrationPage); await page.getByRole('button', { name: /^同步状态/ }).click();
    const caldav = page.locator('#settings-caldav');
    await caldav.getByRole('button', { name: '预览变更', exact: true }).click();
    await caldav.getByRole('button', { name: /^查看逐项变更/ }).click();
    await caldav.getByRole('button', { name: /^周期来源映射/ }).click();
    await caldav.getByRole('button', { name: /提示或待处理项/ }).click();
    await expect(caldav.getByText(/sample-long-calendar/)).toBeVisible();
    await capture('caldav', caldav);

    await page.goto(base + '/settings/ai'); await page.getByRole('button', { name: /^联网搜索/ }).click();
    await page.getByRole('button', { name: /^WorkBuddy/ }).click(); await page.getByRole('button', { name: /^ChatGPT/ }).click(); await page.getByRole('button', { name: /^其他 API 连接/ }).click(); await page.getByRole('button', { name: /^模型能力测试/ }).click(); await page.getByRole('button', { name: /^价格与汇率/ }).click(); await expect(page.getByRole('button', { name: 'Continue with ChatGPT' })).toBeVisible();
    await capture('ai-workbuddy', page.getByRole('region', { name: '账号与连接' }));
    await capture('ai-connections', page.locator('#settings-byok'));
    await expect(page.getByRole('button', { name: '移除服务端 Key' })).toBeEnabled();
    await capture('ai-search-capability', page.getByRole('region', { name: '功能', exact:true }));
    await page.getByRole('button',{name:/^参考汇率/}).click();
    await expect(page.getByRole('button', { name: '保存汇率' })).toBeVisible();
    await capture('ai-pricing', page.locator('#ai-usage-pricing'));

    await page.goto(base + '/schedule');
    await page.getByRole('button', { name: '个人菜单', exact: true }).click();
    const card = permissionCard(page);
    const go = card.getByRole('button', { name: '前往设置' });
    await expect(go).toBeVisible();
    const alignment = await go.evaluate(button => ({
      inset: button.querySelector('span:last-child')!.getBoundingClientRect().left - button.parentElement!.querySelector('h3')!.getBoundingClientRect().left,
      height: button.getBoundingClientRect().height,
    }));
    expect(Math.abs(alignment.inset)).toBeLessThanOrEqual(1);
    expect(alignment.height).toBeGreaterThanOrEqual(44);
    await capture('avatar', card);
  });
}

for (const [width, theme] of [[360, 'light'], [768, 'dark']] as const)
test(`Android reminder health distinguishes boot evidence from vendor settings and never requests access ${theme}`, async ({ context, page }, info) => {
  await page.addInitScript(value => localStorage.setItem('theme', value), theme);
  await login(context);
  await addAndroidBridge(page);
  await page.setViewportSize({ width, height: 800 });
  await page.goto(base + '/settings/notifications');
  const health = page.getByRole('region', { name: '提醒健康检查' });
  await expect(health.getByText(/当前客户端无法检查强提醒类别/)).toBeVisible();
  await expect(health.getByText(/当前使用系统时间窗口/)).toBeVisible();
  await page.evaluate(() => {
    const fixture = window as typeof window & { __orbitNativeTest: NativeFixture };
    Object.assign(fixture.__orbitNativeTest.notificationDiagnostics, { urgentChannelEnabled: false, bootReceived: false });
    window.dispatchEvent(new Event('orbit:android-state'));
  });
  await expect(health.getByText(/请开启「强提醒」/)).toBeVisible();
  await expect(health.getByText(/尚未记录启动广播/)).toBeVisible();
  await health.locator('summary').click();
  await expect(health.getByText(/手动管理并允许自启动/)).toBeVisible();
  await expect(health.getByText(/无法读取或更改/)).toBeVisible();
  await health.screenshot({ path: info.outputPath('health.png'), animations: 'disabled' });
  await page.evaluate(() => {
    const fixture = window as typeof window & { __orbitNativeTest: NativeFixture };
    Object.assign(fixture.__orbitNativeTest.notificationDiagnostics, { urgentChannelEnabled: true, urgentAudible: false, bootReceived: true });
    window.dispatchEvent(new Event('orbit:android-state'));
  });
  await expect(health.getByText(/本次开机已收到/)).toBeVisible();
  await expect(health.getByText(/可能静音/)).toBeVisible();
  const calls = await page.evaluate(() => (window as typeof window & { __orbitNativeCalls: string[] }).__orbitNativeCalls);
  expect(calls.filter(method => ['permission', 'exactPermission', 'notificationChannel', 'batterySettings'].includes(method))).toEqual([]);
});

test('timed creation offers strong Android reminders and respects opt-out and all-day mode', async ({ context, page }, info) => {
  await login(context);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(base + '/schedule');
  await page.getByRole('button', { name: '添加日程', exact: true }).click();
  const form = page.getByRole('dialog', { name: '新增日程' });
  const strong = form.getByRole('checkbox', { name: 'Android 强提醒' });
  await expect(strong).toBeChecked();
  await expect(form.getByRole('radio', { name: '15 分钟' })).toBeChecked();
  await strong.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('create.png'), animations: 'disabled' });
  await form.getByText('Android 强提醒', { exact: true }).click();
  await expect(strong).not.toBeChecked();
  await form.getByRole('radio', { name: '全天', exact: true }).press('Space');
  await expect(strong).toHaveCount(0);
  await form.getByRole('radio', { name: '指定时间', exact: true }).press('Space');
  await expect(strong).not.toBeChecked();
  await form.getByRole('radio', { name: '不提醒', exact: true }).press('Space');
  await expect(strong).toHaveCount(0);
});

test('schedule step drag updates the draft immediately without submitting', async ({ context, page }) => {
  await login(context);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(base + '/schedule');
  await page.getByRole('button', { name: '添加日程', exact: true }).click();
  const form = page.getByRole('dialog', { name: '新增日程' });
  const reminder = form.getByRole('group', { name: '提醒', exact: true });
  await reminder.scrollIntoViewIfNeeded();
  const current = reminder.getByRole('radio', { name: '15 分钟' });
  const later = reminder.getByRole('radio', { name: '1 小时' });
  const start = (await current.boundingBox())!, end = (await later.boundingBox())!;
  await page.mouse.move(start.x + start.width / 2, start.y + 16);
  await page.mouse.down();
  await page.mouse.move(end.x + end.width / 2, end.y + 16, { steps: 6 });
  await expect(later).toBeChecked();
  await page.mouse.up();
  await expect(later).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(reminder.getByRole('radio', { name: '30 分钟' })).toBeChecked();
  await expect(form).toBeVisible();
});

test('report content controls keep long unsaved edits and preserve entry labels', async ({ context, page }) => {
  await login(context);
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto(base + '/settings/reports');
  await page.getByRole('button', { name: /^内容与来源要求/ }).click(); await page.getByRole('button', { name: '添加偏好内容', exact: true }).click();
  const field = page.getByRole('textbox', { name: /偏好内容第\d+项/ }).last();
  const long = 'SyntheticLongTopic'.repeat(10);
  await field.fill(long);
  await page.getByRole('button', {name: '保存到草稿'}).click();
  const summary = page.getByRole('button',{name:/^内容与来源要求/});
  await summary.click();
  await summary.click();
  await expect(page.getByText(long,{exact:true})).toBeVisible();
  await expect(page.getByRole('link', { name: '日报接收设置' })).toHaveCount(0);
  await page.getByRole('tab', {name: '接收与邮件'}).click();
  await expect(page).toHaveURL(/settings\/reports\/delivery/);
  await page.getByRole('tab', {name: '个性化'}).click();
  await expect(page.getByText(long,{exact:true})).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
});

test('delivery switches line up on the right at phone and desktop widths', async ({ context, page }) => {
  await login(context);
  await page.goto(base + '/settings/reports/delivery');
  await page.route('**/api/daily-report/delivery-policy', route => route.request().method() === 'PUT'
    ? route.fulfill({ status: 503, json: { error: '合成来源保存失败' } }) : route.continue());
  const status = page.locator('.settings-delivery-status');
  await expect(status.locator('.settings-note')).toBeVisible();
  await page.getByRole('switch', { name: '接收并转发 Cloud 日报' }).click();
  await expect(status.getByRole('alert')).toContainText('合成来源保存失败');
  for (const width of [320, 390, 768, 1360]) {
    await page.setViewportSize({ width, height: 844 });
    const label = page.locator('.oui-setting-label').filter({ hasText: '接收并转发 Cloud 日报' });
    const left = (await label.boundingBox())!.x;
    for (const message of [status.locator('.settings-note'), status.getByRole('alert')]) {
      expect(Math.abs((await message.boundingBox())!.x - left)).toBeLessThanOrEqual(1);
    }
    const edges: number[] = [];
    for (const name of ['日报邮件', '接收并转发本地日报', '接收并转发 Cloud 日报']) {
      const toggle = page.getByRole('switch', { name, exact: true });
      await expect(toggle).toBeVisible();
      const rect = (await toggle.boundingBox())!;
      edges.push(rect.x + rect.width);
    }
    expect(Math.max(...edges) - Math.min(...edges)).toBeLessThanOrEqual(2);
  }
});

test('AI settings refresh untouched pricing and retain search read failures after cancel', async ({ context, page }) => {
  await login(context, 'preview');
  await page.setViewportSize({width: 1360, height: 900});
  let rate = 7.13;
  await page.route('**/api/orbit/ai-pricing', async route => {
    const response = await route.fetch();
    await route.fulfill({response, json: {...await response.json(), usdToCnyRate: rate}});
  });
  await page.route('**/api/orbit/search', route => route.fulfill({status: 503, json: {}}));
  await page.goto(base + '/settings/ai');
  await page.getByRole('button', {name: /^联网搜索/}).click();
  const search = page.locator('.settings-detail').filter({has: page.getByText('无法读取搜索配置', {exact: true})});
  await search.getByRole('button', {name: /^服务端 Tavily Key/}).click();
  await search.getByRole('button', {name: '取消', exact: true}).click();
  await expect(search.getByRole('alert')).toHaveText('无法读取搜索配置');
  const detail = page.getByRole('button', {name: /^价格与汇率/});
  await detail.click();
  const summary = page.getByRole('button', {name: /^参考汇率/});
  await expect(summary).toContainText('7.13');
  const nav = page.getByRole('navigation', {name: '设置分类'});
  await nav.getByRole('link', {name: '账户与安全', exact: true}).click();
  rate = 7.46;
  await nav.getByRole('link', {name: 'AI 与模型', exact: true}).click();
  if (await detail.getAttribute('aria-expanded') !== 'true') await detail.click();
  await expect(summary).toContainText('7.46');
  await summary.click();
  await expect(page.getByLabel('USD 兑 CNY 参考汇率')).toHaveValue('7.46');
  await expect(page.getByRole('button', {name: '保存汇率'})).toBeDisabled();
});

test('profile picker filters localized zones and keeps a cancelled item in its draft', async ({ context, page }) => {
  await login(context, 'preview');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(base + '/settings/account/profile');
  const zone = page.getByRole('button', { name: /^资料时区/ });
  await zone.press('Enter');
  const search = page.getByRole('searchbox');
  await search.fill('NoSuchOrbitZone');
  await expect(page.getByText('没有匹配项', {exact:true})).toBeVisible();
  await search.fill('上海');
  await expect(page.getByRole('button', { name: /Asia\/Shanghai/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('button', { name: /^长期专业兴趣/ }).click();
  await page.getByRole('button', { name: '添加长期专业兴趣' }).click();
  const item = 'SyntheticTopicForRemoval';
  await page.getByRole('dialog').getByRole('textbox').fill(item);
  await page.getByRole('button', { name: '保存到草稿' }).click();
  await page.getByRole('button', { name: /^移除长期专业兴趣/ }).last().click();
  await page.getByRole('button', { name: '取消', exact: true }).last().click();
  await expect(page.getByText(item, {exact:true})).toBeVisible();
});

test('custom language values stay literal during editing and search', async ({ context, page }) => {
  await login(context, 'preview');
  await page.goto(base + '/settings/account/profile');
  const language = page.getByRole('button', { name: /^语言/ });
  await language.click();
  for (const literal of ['__proto__', 'constructor']) {
    const picker = page.getByRole('dialog');
    await picker.getByLabel('自定义语言').fill(literal);
    await picker.getByRole('button', { name: '使用', exact: true }).click();
    await expect(language).toContainText(literal);
    await language.click();
    await picker.getByRole('searchbox').fill(literal);
    await expect(picker.getByRole('button', {name: new RegExp(literal)})).toHaveAttribute('aria-pressed', 'true');
  }
});

test('a new watchlist company has ordered keyboard priority and a cancellable name', async ({ context, page }) => {
  await login(context, 'preview');
  await page.setViewportSize({ width: 320, height: 680 });
  await page.goto(base + '/settings/reports');
  await page.getByRole('button', {name: /^关注名单/}).click();
  await page.getByRole('button', {name: '添加公司', exact: true}).click();
  const company = page.getByRole('region', {name:'公司', exact:true});
  const priority = company.getByRole('group', {name:'优先级'}).last();
  const middle = priority.getByRole('radio', {name:'中', exact:true});
  await expect(middle).toBeChecked();
  await middle.press('ArrowRight');
  await expect(priority.getByRole('radio', {name:'高', exact:true})).toBeChecked();
  await company.getByRole('button', {name:'编辑名称', exact:true}).last().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('textbox').fill('DiscardedSyntheticName');
  await dialog.getByRole('button', {name:'取消', exact:true}).click();
  await expect(company).not.toContainText('DiscardedSyntheticName');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test.describe('calendar account clock', () => {
  test.use({ timezoneId: 'America/Los_Angeles' });

  test('calendar browser timers interpret floating times in the account zone and offsets as instants', async ({ context, page }) => {
    const token = await fixtureToken(context, 'preview-schedule-recovery@example.invalid');
    await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
    await notificationEnvironment(page, 'granted');
    await page.clock.install({ time: new Date('2026-12-09T02:00:00Z') });
    const event = {
      type: 'event', all_day: false, is_completed: false, is_repeated: false,
      category: 'work', priority: 'medium', calendar_id: 'personal', reminders: ['15'],
    };
    const instant = '2026-12-09T02:15:20Z';
    const schedules = [
      { ...event, id: 'wall', title: '上海墙钟', start_time: '2026-12-09T10:15:20' },
      { ...event, id: 'utc', title: '绝对时刻', start_time: instant },
      { ...event, id: 'later', title: '切换账户后不可见', start_time: '2026-12-09T02:15:40Z' },
      { ...event, id: 'done', title: '已完成', start_time: instant, is_completed: true },
      { ...event, id: 'undated', title: '占位', start_time: instant, type: 'todo', is_unscheduled: true },
      { ...event, id: 'day', title: '全天', start_time: instant, all_day: true },
      { ...event, id: 'device', title: '设备同钟点', start_time: '2026-12-08T18:15:20' },
    ];
    const timezone = 'Asia/Shanghai';
    await page.route('**/api/schedules', route => route.fulfill({ json: { schedules, timezone } }));
    await page.route('**/api/notification-preferences', route =>
      route.fulfill({ json: { preference: { browserEnabled: true, timezone } } }));
    const read = page.waitForResponse(response =>
      response.url().endsWith('/api/notification-preferences') && response.request().method() === 'GET');
    await page.goto(base + '/schedule');
    await expect(page.getByRole('button', { name: '添加日程', exact: true })).toBeVisible();
    await read;
    const notices = () => page.evaluate(() =>
      [...(window as typeof window & { __noticeTitles: string[] }).__noticeTitles].sort());
    expect(await notices()).toEqual([]);
    await page.clock.runFor(21_000);
    await expect.poll(notices).toEqual(['上海墙钟', '绝对时刻'].sort());
    await page.evaluate(() => localStorage.removeItem('aicalendar_token'));
    await page.clock.runFor(21_000);
    expect(await notices()).toEqual(['上海墙钟', '绝对时刻'].sort());
  });
});

test('calendar timers preserve explicit midnight reminders while ignoring unconfigured all-day rows', async ({ context, page }) => {
  const token = await fixtureToken(context, 'preview-schedule-recovery@example.invalid');
  await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  await notificationEnvironment(page, 'granted');
  await page.clock.install({ time: new Date('2031-01-02T23:44:40Z') });
  const event = {
    type: 'event', all_day: true, is_completed: false, is_repeated: false, start_time: '2031-01-03T00:00:00',
    category: 'work', priority: 'medium', calendar_id: 'personal',
  };
  const schedules = [
    { ...event, id: 'explicit', title: '明确零点提醒', reminders: ['15'] },
    { ...event, id: 'plain', title: '普通全天', reminders: [] },
  ];
  await page.route('**/api/schedules', route => route.fulfill({ json: { schedules, timezone: 'UTC' } }));
  await page.route('**/api/notification-preferences', route =>
    route.fulfill({ json: { preference: { browserEnabled: true } } }));
  const read = page.waitForResponse(res => res.url().endsWith('/api/notification-preferences') && res.request().method() === 'GET');
  await page.goto(base + '/schedule');
  await expect(page.getByRole('button', { name: '添加日程', exact: true })).toBeVisible();
  await read;
  await page.clock.runFor(21_000);
  await expect.poll(() => page.evaluate(() => (window as typeof window & { __noticeTitles: string[] }).__noticeTitles))
    .toEqual(['明确零点提醒']);
});

for (const width of [390, 1280]) {
  test(`CalDAV pending resource stays visible without offering a second create at ${width}`, async ({ context, page }) => {
    await login(context);
    await page.setViewportSize({ width, height: 844 });
    let requests = 0;
    await page.route('**/api/integrations/caldav/*', route => {
      if (route.request().method() !== 'POST') {
        return route.fulfill({ json: { enabled: false, writeEnabled: true, automationAvailable: true,
          scopeVersion: gate2CalDavPlan.scopeVersion, mode: 'full-one-way' } });
      }
      requests++;
      return route.fulfill({ json: {
        complete: false, migrationRequired: false, planToken: gate2CalDavPlan.planToken,
        scopeVersion: gate2CalDavPlan.scopeVersion, counts: { event: 1 },
        operations: [{ action: 'held', sourceId: 'fixture-event' }],
        issues: [{ code: 'PENDING_RESOURCE_MISSING', sourceId: 'fixture-event' }],
      } });
    });
    await page.goto(base + integrationPage);
    await page.getByRole('button', { name: /^同步状态/ }).click();
    const panel = page.locator('#settings-caldav');
    await panel.getByRole('button', { name: '预览变更', exact: true }).click();
    await expect(panel.getByText('存在待处理项，尚未完成全量')).toBeVisible();
    await expect(panel.getByText(/本次变更：保留待处理 1/)).toBeVisible();
    await panel.getByRole('button', { name: /提示或待处理项/ }).click();
    await expect(panel.getByText(/上次写入结果未确认.*不会重复创建.*fixture-event/)).toBeVisible();
    await expect(panel.getByRole('switch', { name: '自动同步' })).toBeDisabled();
    expect(await panel.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
    expect(requests).toBe(1);
    await panel.screenshot({ path: test.info().outputPath(`caldav-unconfirmed-${width}.png`) });
  });
}
