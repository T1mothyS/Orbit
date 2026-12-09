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

async function addAndroidBridge(page: Page) {
  await page.addInitScript(() => {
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
      queueMicrotask(() => bridge.onmessage?.({ data: JSON.stringify({ id, result: state }) }));
    } };
    window.OrbitNative = bridge;
  });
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
  await expect(page.locator('#android-notification-diagnostics')).toBeFocused();
  await page.locator('#android-notification-diagnostics').press('Enter');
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
  await page.goto(base + '/settings/notifications/diagnostics');
  await expect(page.getByRole('heading', { level: 1, name: '通知诊断' })).toBeVisible();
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
  await recovery.getByLabel('选择备份文件', { exact: true }).setInputFiles(file);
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
