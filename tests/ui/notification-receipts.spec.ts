import { expect, test, type Page } from '@playwright/test';
import { fixtureToken } from './auth-fixture';
import { diagnosticScreenshot } from './visual-check';
import type { DeliveryReceipt, ReceiptItem } from '../../src/utils/notification-receipt';

const base = 'http://127.0.0.1:4187';
const endpoint = base + '/api/notifications/receipts';
const control = base + '/api/notifications/*/control';
const time = '2026-12-26T12:34:00.000Z';
const rev = (digit: string) => digit.repeat(64);
const trigger = (page: Page) => page.getByRole('button', { name: /^投递记录/ });
const dialog = (page: Page) => page.getByRole('dialog', { name: '投递记录', exact: true });

async function visit(page: Page, actor = 'preview-settings', path = '/settings/notifications') {
  const token = await fixtureToken(page.context(), actor + '@example.invalid');
  await page.context().addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  await page.context().route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
  await page.goto(base + path);
  await expect(trigger(page)).toBeVisible();
}

function record(deliveryId: string, title: string, patch: Partial<DeliveryReceipt> = {}): ReceiptItem {
  return { title, scheduledAt: time, receipt: {
    deliveryId, channel: 'email', state: 'pending', revision: rev('1'), actions: ['pause'],
    missingOccurrence: false, requiresDuplicateConsent: false, createdAt: time, queuedAt: time, acceptedAt: null,
    acceptedBy: null, deviceReceiptAt: null, displayedAt: null, viewedAt: null, pausedAt: null, resumedAt: null,
    deadline: null, nextRetryAt: null, quietUntil: null, review: null, attempts: [], previousAttempts: 0,
    importedHistory: null, browserObservations: [], ...patch,
  } };
}
const attempt = { number: 1, outcome: 'unknown' as const, startedAt: time, submittedAt: time, endedAt: time,
  nextRetryAt: null, lateAcceptedAt: null };
const unresolved = record('unsure', '下午的安排', { state: 'paused', pausedAt: time,
  requiresDuplicateConsent: true, actions: ['resume', 'review'], attempts: [attempt] });

test('receipt panel loads the real preview on demand and returns to its settings row without marking read', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', req => {
    const path = new URL(req.url()).pathname;
    if (req.url().startsWith(endpoint) || /\/notifications\/.*\/(read|control)$/.test(path)) requests.push(req.method() + ' ' + path);
  });
  await visit(page, 'preview-chat-experience', '/settings/notifications?settings=setting-notifications-receipts');
  await expect(trigger(page)).toBeFocused();
  expect(requests).toEqual([]);
  await page.keyboard.press('Enter');
  const panel = dialog(page);
  const row = panel.getByRole('button', { name: /做融资平台/ });
  await expect(row).toBeVisible();
  await row.press('Enter');
  await expect(panel.getByText('投递编号', { exact: false })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(trigger(page)).toBeFocused();
  expect(requests).toEqual(['GET /api/notifications/receipts']);
});

for (const [width, height, theme] of [[320, 630, 'light'], [390, 844, 'dark'], [768, 900, 'light'], [1440, 900, 'dark']] as const) {
  test(`receipt evidence at ${width} ${theme} keeps email, browser, card and archived facts separate`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.context().addInitScript(theme => localStorage.setItem('theme', theme), theme);
    const entries = [
      record('smtp', '周报已生成', { state: 'sent', actions: [], acceptedAt: time, acceptedBy: 'smtp' }),
      record('popup', '下周行程提醒', { channel: 'browser', state: 'sent', actions: [], deviceReceiptAt: time,
        browserObservations: [{ receivedAt: time, issuedAt: time, displayedAt: null, viewedAt: null, errorAt: time }] }),
      record('content', '出发前检查', { channel: 'in_app', state: 'sent', actions: [], viewedAt: time }),
      record('old', '历史存档' + 'LongWord'.repeat(22), { state: 'imported', queuedAt: null, actions: [], importedHistory: [attempt] }),
    ];
    await page.route(endpoint, route => route.fulfill({ json: { items: entries, nextBefore: null } }));
    await visit(page);
    await trigger(page).click();
    const panel = dialog(page);
    const expand = async (label: string) => panel.getByRole('button', { name: new RegExp(label) }).click();
    const fits = async () => {
      expect(await panel.evaluate(el => [el, ...el.querySelectorAll('.oui-popup-body,.receipt-details,.oui-accordion-head')]
        .every(e => e.scrollWidth <= e.clientWidth + 1))).toBe(true);
    };
    await expand('周报已生成');
    await expect(panel.getByText(/是否到达请查看收件箱/)).toBeVisible();
    await expect(panel.getByText('系统展示', { exact: true })).toHaveCount(0);
    await fits();
    await diagnosticScreenshot(page, { path: test.info().outputPath('receipts.png'), animations: 'disabled' });
    await expand('下周行程提醒');
    await expect(panel.getByText('请求系统弹窗')).toBeVisible();
    await expect(panel.getByText('弹窗报错', { exact: true }).last()).toBeVisible();
    await expect(panel.locator('dt').filter({ hasText: '系统展示' }).first().locator('..')).toContainText('未记录');
    await expand('出发前检查');
    await expect(panel.locator('dt').filter({ hasText: '卡片显示' }).locator('..')).toContainText('未记录');
    await expect(panel.locator('dt').filter({ hasText: '点击' }).locator('..')).not.toContainText('未记录');
    await expand('历史存档');
    await expect(panel.getByText(/来自个人备份/)).toBeVisible();
    await expect(panel.getByText('备份中的尝试')).toBeVisible();
    await expect(panel.getByRole('button', { name: /恢复投递|暂停投递|停止补投/ })).toHaveCount(0);
    await fits();
    await page.unrouteAll({ behavior: 'wait' });
  });
}

for (const [button, label, result] of [
  ['恢复投递', '接受重复风险并恢复', null], ['我已收到', '确认已收到', 'observed'], ['停止补投', '确认停止补投', 'stop'],
] as const) {
  test('receipt decision requires an explicit confirmation and sends one revision, ' + button, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 700 });
    const posts: unknown[] = [];
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    await page.route(endpoint, route => route.fulfill({ json: { items: [unresolved], nextBefore: null } }));
    await page.route(control, async route => {
      posts.push(route.request().postDataJSON());
      await gate;
      await route.fulfill({ json: { receipt: { ...unresolved.receipt, revision: rev('2'), requiresDuplicateConsent: false,
        state: result ? 'reviewed' : 'uncertain', actions: result ? [] : ['pause', 'review'],
        review: result ? { at: time, result } : null } } });
    });
    await visit(page);
    await trigger(page).click();
    const panel = dialog(page);
    await panel.getByRole('button', { name: /下午的安排/ }).click();
    const choose = panel.getByRole('button', { name: button, exact: true });
    await choose.click();
    const prompt = page.getByRole('dialog', { name: button, exact: true });
    await expect(prompt.getByRole('button', { name: '取消' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(prompt).toBeHidden();
    await expect(panel).toBeVisible();
    await expect(choose).toBeFocused();
    expect(posts).toEqual([]);
    await choose.click();
    if (!result) {
      await expect(prompt.getByText(/请先检查收件箱/)).toBeVisible();
      await diagnosticScreenshot(page, { path: test.info().outputPath('confirmation.png'), animations: 'disabled' });
    }
    const submit = prompt.getByRole('button', { name: label });
    try {
      await submit.click();
      await expect.poll(() => posts.length).toBe(1);
      await expect(submit).toBeDisabled();
      await submit.dispatchEvent('click');
      await page.keyboard.press('Escape');
      await expect(prompt).toBeVisible();
    } finally { release(); }
    await expect(prompt).toBeHidden();
    await expect(panel.getByText(result ? /已结束核对/ : /已恢复，系统/)).toBeVisible();
    await expect(panel.locator('.receipt-decision')).toBeFocused();
    if (result) {
      await expect(panel.getByText(result === 'observed' ? '本人确认收到' : '本人停止补投')).toBeVisible();
      await expect(panel.locator('dt').filter({ hasText: 'SMTP 接受' }).locator('..')).toContainText('未记录');
    }
    expect(posts).toEqual([result ? { revision: rev('1'), action: 'review', confirm: true, result }
      : { revision: rev('1'), action: 'resume', confirm: true, acceptDuplicate: true }]);
    await page.unrouteAll({ behavior: 'wait' });
  });
}

for (const response of ['conflict', 'invalid', 'offline'] as const) {
  test('receipt panel stops writes until rechecked after ' + response, async ({ page }) => {
    let reads = 0;
    const posts: unknown[] = [];
    await page.route(endpoint, route => {
      const item = ++reads === 1 ? record('one', '网球练习') : record('one', '网球练习',
        { state: 'paused', revision: rev('2'), actions: ['resume'] });
      return route.fulfill({ json: { items: [item], nextBefore: null } });
    });
    await page.route(control, route => {
      posts.push(route.request().postDataJSON());
      if (response === 'offline') return route.abort();
      return route.fulfill({ status: response === 'conflict' ? 409 : 200, json: { receipt: record('other', '无关').receipt } });
    });
    await visit(page);
    await trigger(page).click();
    const panel = dialog(page);
    await panel.getByRole('button', { name: /网球练习/ }).click();
    await panel.getByRole('button', { name: '暂停投递' }).click();
    await page.getByRole('button', { name: '确认暂停' }).click();
    await expect(panel.getByRole('alert')).toContainText(response === 'conflict' ? '已变化' : '结果不明');
    await expect(panel.getByRole('button', { name: '暂停投递' })).toHaveCount(0);
    expect(reads).toBe(1);
    await panel.getByRole('button', { name: '刷新核对' }).click();
    await panel.getByRole('button', { name: /网球练习.*已暂停/ }).click();
    await expect(panel.getByRole('button', { name: '恢复投递' })).toBeVisible();
    expect(reads).toBe(2);
    expect(posts).toEqual([{ revision: rev('1'), action: 'pause', confirm: true }]);
    await page.unrouteAll({ behavior: 'wait' });
  });
}

test('receipt pages preserve filter ownership, recover from a failed load and close without a settings save', async ({ page }) => {
  const requests: string[] = [];
  let writes = 0;
  page.on('request', req => {
    if (req.method() !== 'GET' && req.url().includes('/api/notification-preferences')) writes++;
  });
  await page.route(endpoint + '*', route => {
    const url = new URL(route.request().url());
    requests.push(url.search);
    if (requests.length === 1) return route.fulfill({ status: 503, json: {} });
    if (url.searchParams.has('attention')) return route.fulfill({ json: { items: [], nextBefore: null } });
    const prior = url.searchParams.has('before');
    return route.fulfill({ json: { items: [prior ? record('b', '上一条提醒') : record('a/b', '健身提醒')],
      nextBefore: prior ? null : 'a/b' } });
  });
  await visit(page);
  await trigger(page).click();
  const panel = dialog(page);
  await expect(panel.getByRole('alert')).toContainText('无法读取投递记录');
  await panel.getByRole('button', { name: '重新读取' }).click();
  await panel.getByRole('button', { name: '下一页' }).click();
  await expect(panel.getByRole('button', { name: /上一条提醒/ })).toBeVisible();
  await panel.getByRole('button', { name: '上一页' }).click();
  await expect(panel.getByRole('button', { name: /健身提醒/ })).toBeVisible();
  await panel.getByRole('button', { name: '全部记录' }).press('ArrowRight');
  await expect(panel.getByText('暂无暂停或待核对的通知')).toBeVisible();
  await panel.getByRole('button', { name: '关闭投递记录' }).click();
  await expect(trigger(page)).toBeFocused();
  expect(requests).toEqual(['', '', '?before=a%2Fb', '', '?attention=1']);
  expect(writes).toBe(0);
  await page.unrouteAll({ behavior: 'wait' });
});

test('receipt confirmation cannot cross a login change', async ({ page }) => {
  let writes = 0;
  await page.route(endpoint, route => route.fulfill({ json: { items: [unresolved], nextBefore: null } }));
  await page.route(control, route => { writes++; return route.abort(); });
  await visit(page);
  await trigger(page).click();
  const panel = dialog(page);
  await panel.getByRole('button', { name: /下午的安排/ }).click();
  await panel.getByRole('button', { name: '停止补投' }).click();
  await page.evaluate(() => localStorage.removeItem('aicalendar_token'));
  await page.getByRole('button', { name: '确认停止补投' }).click();
  await expect(panel.getByRole('alert')).toContainText('无法读取投递记录');
  await expect(panel.getByText('下午的安排')).toHaveCount(0);
  expect(writes).toBe(0);
  await page.unrouteAll({ behavior: 'wait' });
});

test('receipt panel refuses incomplete evidence and never displays an unparseable timestamp as a click', async ({ page }) => {
  const invalid = record('bad', '格式错误的记录', { channel: 'browser', state: 'sent',
    actions: [], viewedAt: 'missing-time' });
  await page.route(endpoint, route => route.fulfill({ json: { items: [invalid], nextBefore: null } }));
  await visit(page);
  await trigger(page).click();
  await expect(dialog(page).getByRole('alert')).toContainText('无法读取投递记录');
  await expect(dialog(page).getByText('已点击')).toHaveCount(0);
  await page.unrouteAll({ behavior: 'wait' });
});

test('receipt confirmation drops an inaccessible page when access changes during a write', async ({ page }) => {
  await page.route(endpoint, route => route.fulfill({ json: { items: [unresolved], nextBefore: null } }));
  await page.route(control, route => route.fulfill({ status: 404, json: {} }));
  await visit(page);
  await trigger(page).click();
  const panel = dialog(page);
  await panel.getByRole('button', { name: /下午的安排/ }).click();
  await panel.getByRole('button', { name: '停止补投' }).click();
  await page.getByRole('button', { name: '确认停止补投' }).click();
  await expect(panel.getByRole('alert')).toContainText('已变化');
  await expect(panel.getByText('下午的安排')).toHaveCount(0);
  await page.unrouteAll({ behavior: 'wait' });
});

test('receipt panel ignores a late response from the previous filter', async ({ page }) => {
  let entered!: () => void, release!: () => void;
  const waiting = new Promise<void>(resolve => { entered = resolve; });
  const suspended = new Promise<void>(resolve => { release = resolve; });
  await page.route(endpoint + '*', async route => {
    const previous = !new URL(route.request().url()).searchParams.has('attention');
    if (previous) { entered(); await suspended; }
    await route.fulfill({ json: { items: previous ? [record('old', '已切走的记录')] : [unresolved], nextBefore: null } });
  });
  await visit(page);
  await trigger(page).click();
  await waiting;
  const panel = dialog(page);
  try {
    await expect(panel.getByText('正在读取投递记录…')).toBeVisible();
    await panel.getByRole('button', { name: '暂停与核对' }).click();
    await expect(panel.getByText('下午的安排')).toBeVisible();
  } finally { release(); }
  await page.unrouteAll({ behavior: 'wait' });
  await expect(panel.getByText('已切走的记录')).toHaveCount(0);
  await expect(panel.getByText('下午的安排')).toBeVisible();
});

for (const state of ['confirm', 'pending', 'conflict'] as const) {
  test('receipt session invalidation clears the page and controls during ' + state, async ({ page }) => {
    let writes = 0;
    let unblock!: () => void;
    const pending = new Promise<void>(resolve => { unblock = resolve; });
    await page.route(endpoint, route => route.fulfill({ json: { items: [unresolved], nextBefore: 'unsure' } }));
    await page.route(control, async route => {
      writes++;
      if (state === 'pending') {
        await pending;
        return route.abort();
      }
      return route.fulfill({ status: 409, json: {} });
    });
    try {
      await visit(page);
      await trigger(page).click();
      const panel = dialog(page);
      await panel.getByRole('button', { name: /下午的安排/ }).click();
      await expect(panel.getByRole('button', { name: '下一页' })).toBeVisible();
      await panel.getByRole('button', { name: '停止补投' }).click();
      const confirm = page.getByRole('button', { name: '确认停止补投' });
      await expect(confirm).toBeVisible();
      if (state !== 'confirm') {
        await confirm.click();
        await expect.poll(() => writes).toBe(1);
      }
      if (state === 'conflict') await expect(panel.getByRole('alert')).toContainText('已变化');
      // Simulate returning from a suspended page without an intervening storage event.
      await page.evaluate(() => {
        localStorage.removeItem('aicalendar_token');
        window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
      });
      await expect(panel.getByRole('alert')).toContainText('无法读取投递记录');
      unblock();
      await page.unrouteAll({ behavior: 'wait' });
      await expect(page.getByText('下午的安排')).toHaveCount(0);
      await expect(confirm).toHaveCount(0);
      await expect(panel.getByRole('button', { name: '下一页' })).toHaveCount(0);
      await expect(panel.getByRole('alert')).toContainText('无法读取投递记录');
      expect(writes).toBe(state === 'confirm' ? 0 : 1);
    } finally {
      unblock();
      await page.unrouteAll({ behavior: 'wait' });
    }
  });
}

test('receipt session invalidation clears cached titles when the same account loses its role', async ({ page }) => {
  let admin = true, writes = 0;
  await page.route(base + '/api/auth/me', async route => {
    const response = await route.fetch();
    const value = await response.json();
    value.user.role = admin ? 'admin' : 'user';
    await route.fulfill({ response, json: value });
  });
  await page.route(endpoint, route => route.fulfill({ json: { items: admin ? [unresolved] : [], nextBefore: null } }));
  await page.route(control, route => { writes++; return route.abort(); });
  await visit(page);
  await trigger(page).click();
  const panel = dialog(page);
  await panel.getByRole('button', { name: /下午的安排/ }).click();
  await panel.getByRole('button', { name: '停止补投' }).click();
  await expect(page.getByRole('button', { name: '确认停止补投' })).toBeVisible();
  admin = false;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(panel).toHaveCount(0);
  await expect(page.getByText('下午的安排')).toHaveCount(0);
  await trigger(page).click();
  await expect(panel.getByText('暂无投递记录')).toBeVisible();
  expect(writes).toBe(0);
  await page.unrouteAll({ behavior: 'wait' });
});

test('receipt session boundaries reject browser events in email records', async ({ page }) => {
  const invalid = record('bad', '混合渠道', { browserObservations: [{
    receivedAt: time, issuedAt: time, displayedAt: time, viewedAt: time, errorAt: null,
  }] });
  await page.route(endpoint, route => route.fulfill({ json: { items: [invalid], nextBefore: null } }));
  await visit(page);
  await trigger(page).click();
  await expect(dialog(page).getByRole('alert')).toContainText('无法读取投递记录');
  await expect(dialog(page).getByText('混合渠道')).toHaveCount(0);
  await page.unrouteAll({ behavior: 'wait' });
});

const mobile = base + '/api/android-push/notifications';
const phoneLabel = '出差用手机';
function pushItem(deliveryId: string, title: string, patch: Partial<DeliveryReceipt> = {}, deviceLabel: string | null = phoneLabel) {
  return { ...record(deliveryId, title, { channel: 'push', unavailable: false, ...patch }), deviceLabel };
}

async function openMobile(page: Page) {
  await visit(page);
  await trigger(page).click();
  const panel = dialog(page);
  await panel.getByRole('button', { name: '手机推送', exact: true }).click();
  return panel;
}

for (const [width, height, theme] of [[320, 630, 'light'], [390, 844, 'dark'], [768, 900, 'light'], [1440, 900, 'dark']] as const) {
  test(`phone receipt at ${width} ${theme} distinguishes FCM acceptance from device observations`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.context().addInitScript(theme => localStorage.setItem('theme', theme), theme);
    const label = 'الهاتف ' + 'Android12'.repeat(9);
    const items = [
      pushItem('sent', '收取快递', { actions: [], acceptedAt: time, acceptedBy: 'fcm', state: 'sent' }, label),
      pushItem('paused', '旧手机提醒', { actions: [], pausedAt: time, state: 'paused', unavailable: true }, null),
      pushItem('bad', '旧回执', { actions: [], state: 'invalid' }),
    ];
    await page.route(mobile, route => route.fulfill({ json: { items, nextBefore: null } }));
    const panel = await openMobile(page);
    const accepted = panel.getByRole('button', { name: /收取快递/ });
    await expect(accepted).toContainText('FCM 已接受');
    await accepted.press('Enter');
    await expect(panel.getByText(label)).toBeVisible();
    for (const stage of ['手机收到', '系统展示', '点击']) {
      await expect(panel.getByText(stage, { exact: true }).locator('..')).toContainText('未记录');
    }
    await expect(panel.getByText(/手机是否收到或展示/)).toBeVisible();
    expect(await panel.evaluate(root => [root, ...root.querySelectorAll('.oui-popup-body,.receipt-details,.oui-accordion-head')]
      .every(el => el.scrollWidth <= el.clientWidth + 1))).toBe(true);
    await diagnosticScreenshot(page, { path: test.info().outputPath('phone.png'), animations: 'disabled' });
    await panel.getByRole('button', { name: /旧手机提醒/ }).click();
    await expect(panel.getByText('原设备已解绑或更新')).toBeVisible();
    await expect(panel.getByText(/暂时无法恢复/)).toBeVisible();
    await expect(panel.getByRole('button', { name: '恢复投递' })).toHaveCount(0);
    await panel.getByRole('button', { name: /旧回执/ }).click();
    await expect(panel.getByText(/无法据此补投/)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(trigger(page)).toBeFocused();
  });
}

for (const [button, confirm, result] of [
  ['恢复投递', '接受重复风险并恢复', null], ['我已收到', '确认已收到', 'observed'], ['停止补投', '确认停止补投', 'stop'],
] as const) {
  test('phone receipt decisions identify the device and isolate owner observations, ' + button, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    const row = pushItem('push/1', '会议开始', { state: 'paused', pausedAt: time,
      actions: ['resume', 'review'], attempts: [attempt], requiresDuplicateConsent: true });
    const posts: unknown[] = [];
    await page.route(mobile, route => route.fulfill({ json: { items: [row], nextBefore: null } }));
    await page.route(mobile + '/push%2F1/control', async route => {
      expect(route.request().method()).toBe('POST');
      posts.push(route.request().postDataJSON());
      await route.fulfill({ json: { receipt: { ...row.receipt, revision: rev('2'), requiresDuplicateConsent: false,
        state: result ? 'reviewed' : 'uncertain', actions: result ? [] : ['pause', 'review'],
        review: result ? { at: time, result } : null } } });
    });
    const panel = await openMobile(page);
    await panel.getByRole('button', { name: /会议开始/ }).click();
    const choice = panel.getByRole('button', { name: button, exact: true });
    await choice.click();
    const prompt = page.getByRole('dialog', { name: button, exact: true });
    await expect(prompt.getByText(phoneLabel)).toBeVisible();
    await prompt.getByRole('button', { name: '取消' }).click();
    await expect(choice).toBeFocused();
    expect(posts).toEqual([]);
    await choice.click();
    if (!result) {
      await expect(prompt.getByText(/请先查看这台手机的通知/)).toBeVisible();
      await expect(prompt.getByText(/收件箱/)).toHaveCount(0);
      await diagnosticScreenshot(page, { path: test.info().outputPath('phone-confirm.png'), animations: 'disabled' });
    }
    await prompt.getByRole('button', { name: confirm }).click();
    await expect(panel.getByText(result ? /已结束核对/ : /已恢复，/)).toBeVisible();
    expect(posts).toEqual([{
      revision: rev('1'), confirm: true, ...(result ? { action: 'review', result } : { action: 'resume', acceptDuplicate: true }),
    }]);
    if (result) {
      await expect(panel.getByText(result === 'observed' ? '本人确认收到' : '本人停止补投')).toBeVisible();
      await expect(panel.getByRole('button', { name: '恢复投递' })).toHaveCount(0);
    }
    for (const stage of ['FCM 接受', '手机收到', '系统展示', '点击']) {
      await expect(panel.getByText(stage, { exact: true }).locator('..')).toContainText('未记录');
    }
  });
}

test('phone receipt navigation clears cursors, attention and expanded rows across channels', async ({ page }) => {
  const requests: string[] = [];
  await page.route(endpoint + '*', route => route.fulfill({ json: { items: [record('same', '常规提醒')], nextBefore: null } }));
  await page.route(mobile + '*', route => {
    const query = new URL(route.request().url()).search;
    requests.push(query);
    const row = query ? pushItem('older', '上次提醒') : pushItem('same', '手机提醒');
    return route.fulfill({ json: { items: [row], nextBefore: query ? null : 'same' } });
  });
  await visit(page);
  await trigger(page).click();
  const panel = dialog(page);
  await panel.getByRole('button', { name: /常规提醒/ }).click();
  expect(requests).toEqual([]);
  await panel.getByRole('button', { name: '常规通知', exact: true }).press('ArrowRight');
  await expect(panel.getByRole('button', { name: /手机提醒/ })).toBeVisible();
  await expect(panel.getByText('投递编号', { exact: false })).toHaveCount(0);
  await panel.getByRole('button', { name: '下一页' }).click();
  await expect(panel.getByRole('button', { name: /上次提醒/ })).toBeVisible();
  await panel.getByRole('button', { name: '暂停与核对' }).click();
  await expect(panel.getByRole('button', { name: '上一页' })).toHaveCount(0);
  await expect(panel.getByRole('button', { name: /上次提醒/ })).toBeVisible();
  await panel.getByRole('button', { name: '常规通知', exact: true }).click();
  await expect(panel.getByRole('button', { name: /常规提醒/ })).toBeVisible();
  await panel.getByRole('button', { name: '手机推送', exact: true }).click();
  await expect(panel.getByRole('button', { name: /手机提醒/ })).toBeVisible();
  expect(requests).toEqual(['', '?before=same', '?attention=1', '']);
});

for (const [why, patch] of [
  ['email source', { channel: 'email' }], ['SMTP receipt', { acceptedAt: time, acceptedBy: 'smtp' }],
  ['missing availability', { unavailable: undefined }], ['unverified display', { displayedAt: time }],
  ['incomplete acceptance', { state: 'sent', actions: [] }],
  ['invalid control', { state: 'invalid' }], ['unknown submission', { attempts: [attempt] }],
  ['earlier submissions', { previousAttempts: 1 }], ['device unavailable', { unavailable: true }],
  ['missing occurrence', { missingOccurrence: true }],
  ['active attempt', { attempts: [{ ...attempt, outcome: 'active' }] }],
  ['accepted attempt', { attempts: [{ ...attempt, outcome: 'accepted' }] }],
  ['late acceptance', { attempts: [{ ...attempt, lateAcceptedAt: time }], requiresDuplicateConsent: true }],
  ['missing pause time', { pausedAt: null }],
] as const) {
  test('phone receipt rejects inconsistent evidence before rendering controls, ' + why, async ({ page }) => {
    const row = pushItem('bad', '异常的手机提醒', { state: 'paused', actions: ['resume'], pausedAt: time,
      ...patch } as Partial<DeliveryReceipt>);
    await page.route(mobile, route => route.fulfill({ json: { items: [row], nextBefore: null } }));
    const panel = await openMobile(page);
    await expect(panel.getByRole('alert')).toContainText('无法读取投递记录');
    await expect(panel.getByText(row.title)).toHaveCount(0);
    await expect(panel.getByRole('button', { name: '恢复投递' })).toHaveCount(0);
  });
}

test('phone receipt attention can continue past a sparse window without claiming there are no older results', async ({ page }) => {
  const older = pushItem('old', '待处理的历史提醒', { state: 'paused', actions: ['resume'], pausedAt: time });
  await page.route(mobile + '*', route => {
    const params = new URL(route.request().url()).searchParams;
    const cursor = params.get('before');
    if (!params.has('attention')) return route.fulfill({ json: { items: [], nextBefore: null } });
    if (cursor === 'window') return route.fulfill({ json: { items: [older], nextBefore: null } });
    return route.fulfill({ json: { items: [], nextBefore: 'window' } });
  });
  const panel = await openMobile(page);
  await panel.getByRole('button', { name: '暂停与核对' }).click();
  await expect(panel.getByText(/还有更早的记录/)).toBeVisible();
  await expect(panel.getByText('暂无暂停或待核对的通知')).toHaveCount(0);
  await panel.getByRole('button', { name: '下一页' }).click();
  await expect(panel.getByRole('button', { name: /待处理的历史提醒/ })).toBeVisible();
  await panel.getByRole('button', { name: '上一页' }).click();
  await expect(panel.getByText(/还有更早的记录/)).toBeVisible();
});

test('phone receipt first visit uses the signed-in preview, then reopens on the standard channel', async ({ page }) => {
  const seen: string[] = [];
  page.on('request', req => {
    if (req.url().startsWith(mobile) || req.url().startsWith(endpoint)) seen.push(req.method() + ' ' + req.url());
  });
  await visit(page);
  await trigger(page).click();
  const panel = dialog(page);
  await expect(panel.getByText('正在读取投递记录…')).toHaveCount(0);
  const response = page.waitForResponse(mobile);
  await panel.getByRole('button', { name: '手机推送', exact: true }).click();
  const received = await response;
  expect(received.status()).toBe(200);
  expect(received.headers()['cache-control']).toContain('no-store');
  await expect(panel.getByText('针对 Android 设备发起的推送会在这里记录。')).toBeVisible();
  await panel.getByRole('button', { name: '关闭投递记录' }).click();
  await expect(trigger(page)).toBeFocused();
  await trigger(page).click();
  await expect(panel.getByText('邮件、站内、浏览器 · 本机时间')).toBeVisible();
  await expect.poll(() => seen).toEqual(['GET ' + endpoint, 'GET ' + mobile, 'GET ' + endpoint]);
});

test('phone receipt cannot offer a restart on a retired device but supports unnamed current devices', async ({ page }) => {
  const held = pushItem('device', '设备提醒', { state: 'paused', pausedAt: time, actions: ['resume'] }, null);
  let retired = true;
  await page.route(mobile, route => route.fulfill({ json: {
    items: [{ ...held, deviceLabel: retired ? null : '   ' }], nextBefore: null,
  } }));
  const panel = await openMobile(page);
  await expect(panel.getByRole('alert')).toContainText('无法读取投递记录');
  retired = false;
  await panel.getByRole('button', { name: '重新读取' }).click();
  await panel.getByRole('button', { name: /设备提醒/ }).click();
  await expect(panel.getByText('未命名的 Android 设备')).toBeVisible();
  await panel.getByRole('button', { name: '恢复投递' }).click();
  const prompt = page.getByRole('dialog', { name: '恢复投递' });
  await expect(prompt.getByText('未命名的 Android 设备')).toBeVisible();
  await expect(prompt.getByRole('button', { name: '确认恢复' })).toBeEnabled();
  await prompt.getByRole('button', { name: '取消' }).click();
});

test('phone receipt final empty attention window still acknowledges previous results', async ({ page }) => {
  const held = pushItem('earlier', '还需核对', { state: 'paused', pausedAt: time, actions: ['resume'] });
  await page.route(mobile + '*', route => {
    const last = new URL(route.request().url()).searchParams.has('before');
    return route.fulfill({ json: { items: last ? [] : [held], nextBefore: last ? null : 'cursor' } });
  });
  const panel = await openMobile(page);
  await panel.getByRole('button', { name: '暂停与核对' }).click();
  await panel.getByRole('button', { name: '下一页' }).click();
  await expect(panel.getByText(/返回上一页/)).toBeVisible();
  await expect(panel.getByText('暂无暂停或待核对的通知')).toHaveCount(0);
  await panel.getByRole('button', { name: '上一页' }).click();
  await expect(panel.getByRole('button', { name: /还需核对/ })).toBeVisible();
});

test('phone receipt pause and ordinary restart apply only to one remote delivery', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 480 });
  const row = pushItem('unique', '等车提醒');
  const posts: unknown[] = [];
  await page.route(mobile, route => route.fulfill({ json: { items: [row], nextBefore: null } }));
  await page.route(mobile + '/unique/control', async route => {
    posts.push(route.request().postDataJSON());
    const paused = posts.length === 1;
    await route.fulfill({ json: { receipt: { ...row.receipt, revision: rev(paused ? '2' : '3'),
      pausedAt: time, resumedAt: paused ? null : time, actions: [paused ? 'resume' : 'pause'], state: paused ? 'paused' : 'pending' } } });
  });
  const panel = await openMobile(page);
  await panel.getByRole('button', { name: /等车提醒/ }).click();
  for (const [button, confirm, message] of [
    ['暂停投递', '确认暂停', /已暂停这条通知/], ['恢复投递', '确认恢复', /已恢复，/],
  ] as const) {
    await panel.getByRole('button', { name: button }).click();
    const prompt = page.getByRole('dialog', { name: button });
    await expect(prompt.getByText(/不影响手机本地提醒或其他设备/)).toBeVisible();
    await expect(prompt.getByText(phoneLabel)).toBeVisible();
    await prompt.getByRole('button', { name: confirm }).click();
    await expect(panel.getByText(message)).toBeVisible();
  }
  expect(posts).toEqual([{ revision: rev('1'), action: 'pause', confirm: true },
    { revision: rev('2'), action: 'resume', confirm: true }]);
});

for (const [label, status, first] of [
  ['a pending reply', 202, { items: [], nextBefore: null }],
  ['a partial page', 206, { items: [record('part', '未核对的记录')], nextBefore: null }],
  ['an explicit refusal', 200, { items: [], nextBefore: null, success: false }],
] as const) {
  test('receipt list keeps ' + label + ' out of the result and retries only the read', async ({ page }) => {
    const methods: string[] = [];
    await page.route(endpoint + '*', route => {
      methods.push(route.request().method());
      return methods.length === 1 ? route.fulfill({ status, json: first })
        : route.fulfill({ json: { items: [], nextBefore: null } });
    });
    await visit(page);
    expect(methods).toEqual([]);
    await trigger(page).click();
    const panel = dialog(page);
    await expect(panel.getByRole('alert')).toContainText('无法读取投递记录');
    await expect(panel.getByText('未核对的记录')).toHaveCount(0);
    await expect(panel.getByText('暂无投递记录')).toHaveCount(0);
    expect(methods).toEqual(['GET']);
    await panel.getByRole('button', { name: '重新读取' }).press('Enter');
    await expect(panel.getByText('暂无投递记录')).toBeVisible();
    await expect(panel.getByRole('alert')).toHaveCount(0);
    expect(methods).toEqual(['GET', 'GET']);
  });
}

test.describe('receipt panel reading on a west coast device', () => {
  test.use({ timezoneId: 'America/Los_Angeles' });

  test('receipt panel projects offset dates but does not invent a normalized scheduled day', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 790 });
    await page.route(endpoint, route => route.fulfill({ json: { items: [
      { ...record('history', '旧时刻', { createdAt: '2027-01-01T00:05:00+0800', actions: [] }),
        scheduledAt: '2026-03-08T10:00:00.000Z' },
      { ...record('invalid-day', '待核对时刻', { actions: [] }), scheduledAt: '2026-02-29T12:00:00.000Z' },
    ], nextBefore: null } }));
    await visit(page);
    await trigger(page).click();
    const panel = dialog(page);
    const history = panel.getByRole('button', { name: /旧时刻/ });
    await expect(history).toContainText('2026/12/31 08:05');
    await history.click();
    const scheduled = panel.locator('dt').filter({ hasText: '计划时间' }).locator('..');
    await expect(scheduled).toContainText('2026/03/08 03:00');
    await panel.getByRole('button', { name: /待核对时刻/ }).click();
    await expect(scheduled).toContainText('时间未知');
    await expect(panel.getByText('2026/03/01 04:00')).toHaveCount(0);
    await diagnosticScreenshot(page, { path: test.info().outputPath('receipt-time-320.png'), animations: 'disabled' });
  });
});
