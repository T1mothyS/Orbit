import { expect, test, type Page, type BrowserContext } from '@playwright/test';
import { fixtureToken } from './auth-fixture';
import { diagnosticScreenshot } from './visual-check';

const base = 'http://127.0.0.1:4187';
const endpoint = base + '/api/orbit/weekly/preferences';
const initial = {
  enabled: false, weekday: 0, hour: 20, minute: 0,
  timezone: 'Asia/Shanghai', runnerEnabled: false, emailRunnerEnabled: false,
};

async function open(context: BrowserContext, page: Page, width: number) {
  const token = await fixtureToken(context, 'preview-guards@example.invalid');
  await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  await page.setViewportSize({ width, height: width <= 390 ? 600 : 900 });
  await page.goto(base + '/settings/notifications');
  const toggle = page.getByRole('switch', { name: '开启自动周报', exact: true });
  await toggle.scrollIntoViewIfNeeded();
  return toggle;
}

test('an incomplete weekly response cannot enable editing, a failed read recovers online', async ({ context, page }) => {
  let reads = 0;
  await page.route(endpoint, route => {
    if (++reads === 1) return route.fulfill({ json: { ...initial, weekday: 7, enabled: true } });
    if (reads === 2) return route.fulfill({ status: 503, json: { error: '合成偏好暂不可用' } });
    return route.fulfill({ json: initial });
  });
  const toggle = await open(context, page, 390);
  const alert = page.getByRole('alert').filter({ hasText: '周报设置需要核对' });
  await expect(alert).toBeVisible();
  await expect(toggle).toBeDisabled();
  await expect(page.getByRole('button', { name: /^发送星期/ })).toHaveCount(0);
  await alert.getByRole('button', { name: '重新读取' }).click();
  await expect(alert).toContainText('合成偏好暂不可用');
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(toggle).toBeEnabled();
  await expect(toggle).not.toBeChecked();
  await expect(alert).toHaveCount(0);
  expect(reads).toBe(3);
});

test('weekly settings confirm an interrupted save by reading before accepting another change', async ({ context, page }) => {
  let reads = 0;
  const writes: unknown[] = [];
  await page.route(endpoint, route => {
    if (route.request().method() === 'PATCH') {
      writes.push(route.request().postDataJSON());
      return route.abort();
    }
    if (++reads === 2) return route.fulfill({ status: 503, json: { error: '暂时无法确认' } });
    return route.fulfill({ json: { ...initial, enabled: reads > 1 } });
  });
  const toggle = await open(context, page, 320);
  await toggle.click();
  await expect.poll(() => reads).toBe(2);
  await expect(toggle).toBeDisabled();
  const check = page.getByRole('alert').filter({ hasText: '暂时无法确认' });
  await expect(check).toContainText('周报');
  await expect(check).toContainText('上次确认于');
  await expect(check).toContainText('周日 20:00');
  await check.scrollIntoViewIfNeeded();
  await page.evaluate(() => document.fonts.ready);
  const retry = check.getByRole('button', { name: '重新读取' });
  await expect(retry).toBeInViewport({ ratio: 1 });
  const box = await retry.boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(28);
  expect(box!.height).toBeGreaterThanOrEqual(44);
  expect(box!.x + box!.width).toBeLessThanOrEqual(320 - 28);
  await diagnosticScreenshot(page, { path: test.info().outputPath('weekly-320.png'), animations: 'disabled' });
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(toggle).toBeEnabled();
  await expect(toggle).toBeChecked();
  await expect(page.getByRole('button', { name: /^发送星期/ })).toContainText('周日');
  await expect(page.getByRole('button', { name: /^发送时间/ })).toContainText('20:00');
  expect(writes).toEqual([{ enabled: true, weekday: 0, hour: 20, minute: 0 }]);
  expect(reads).toBe(3);
});

test('weekly settings guard the last confirmed schedule while rereading a returned category', async ({ context, page }) => {
  let reads = 0;
  const writes: unknown[] = [];
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  await page.route(endpoint, async route => {
    if (route.request().method() === 'PATCH') {
      writes.push(route.request().postDataJSON());
      return route.fulfill({ json: { ...initial, weekday: 4 } });
    }
    if (++reads === 1) return route.fulfill({ json: { ...initial, enabled: true } });
    await waiting;
    return route.fulfill({ json: { ...initial, enabled: true, weekday: 4 } });
  });
  const toggle = await open(context, page, 1440);
  const nav = page.getByRole('navigation', { name: '设置分类' });
  const weekday = page.getByRole('button', { name: /^发送星期/ });
  await expect(weekday).toContainText('周日');
  await nav.getByRole('link', { name: '使用统计', exact: true }).click();
  await expect(toggle).toBeHidden();
  await nav.getByRole('link', { name: '通知与提醒', exact: true }).click();
  try {
    await expect.poll(() => reads).toBe(2);
    await expect(toggle).toBeDisabled();
    await expect(weekday).toBeDisabled();
    await expect(page.getByRole('button', { name: /^发送时间/ })).toBeDisabled();
  } finally { release(); }
  await expect(weekday).toContainText('周四');
  await toggle.click();
  await expect(toggle).toBeEnabled();
  await expect(toggle).not.toBeChecked();
  expect(writes).toEqual([{ enabled: false, hour: 20, minute: 0, weekday: 4 }]);
});

test('an inconsistent weekly receipt is checked once and discloses a different saved time', async ({ context, page }) => {
  let reads = 0, writes = 0;
  await page.route(endpoint, route => {
    if (route.request().method() === 'PATCH') {
      writes++;
      return route.fulfill({ json: { ...initial, enabled: true, weekday: 6 } });
    }
    return route.fulfill({ json: ++reads === 1 ? initial : { ...initial, enabled: true, weekday: 2, hour: 9, minute: 15 } });
  });
  const toggle = await open(context, page, 430);
  await toggle.click();
  await expect.poll(() => reads).toBe(2);
  await expect(page.getByRole('status').filter({ hasText: '与刚才的选择' })).toContainText('周日 20:00');
  await expect(page.getByRole('button', { name: /^发送星期/ })).toContainText('周二');
  await expect(page.getByRole('button', { name: /^发送时间/ })).toContainText('09:15');
  await expect(toggle).toBeEnabled();
  expect(writes).toBe(1);
});

test('weekly toggle stays on the confirmed value and keeps keyboard focus across a refusal', async ({ context, page }) => {
  let reads = 0, writes = 0;
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route(endpoint, async route => {
    if (route.request().method() === 'PATCH') {
      writes++;
      await held;
      return route.fulfill({ status: 400, json: { error: '这个时段暂不可用' } });
    }
    reads++;
    return route.fulfill({ json: initial });
  });
  const toggle = await open(context, page, 390);
  await expect(toggle).toBeEnabled();
  try {
    await toggle.press('Space');
    await expect.poll(() => writes).toBe(1);
    await expect(toggle).toBeDisabled();
    await expect(toggle).not.toBeChecked();
    await expect(toggle).toBeFocused();
    await expect(page.getByText('正在保存周报设置…', { exact: true })).toBeVisible();
    await page.keyboard.press('Space');
  } finally {
    release();
  }
  await expect(toggle).toBeEnabled();
  await expect(toggle).not.toBeChecked();
  await expect(toggle).toBeFocused();
  await expect(page.getByText('这个时段暂不可用', { exact: true })).toHaveCount(1);
  await expect(page.getByRole('button', { name: /^发送星期/ })).toHaveCount(0);
  expect([reads, writes]).toEqual([1, 1]);
});

test('a late weekly write cannot replace a newer schedule after leaving and returning', async ({ page, context }) => {
  let reads = 0, writes = 0;
  let release!: () => void, done!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const finished = new Promise<void>(resolve => { done = resolve; });
  await page.route(endpoint, async route => {
    if (route.request().method() === 'PATCH') {
      writes++;
      await held;
      try { await route.fulfill({ json: { ...initial, enabled: true } }); }
      finally { done(); }
      return;
    }
    return route.fulfill({ json: ++reads === 1 ? initial : { ...initial, enabled: true, weekday: 5, hour: 6 } });
  });
  const toggle = await open(context, page, 1440);
  const nav = page.getByRole('navigation', { name: '设置分类' });
  try {
    await toggle.click();
    await expect.poll(() => writes).toBe(1);
    await nav.getByRole('link', { name: '使用统计', exact: true }).click();
    await expect(toggle).toBeHidden();
    await nav.getByRole('link', { name: '通知与提醒', exact: true }).click();
    await expect.poll(() => reads).toBe(2);
    await expect(page.getByRole('button', { name: /^发送星期/ })).toContainText('周五');
  } finally { release(); }
  await finished;
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect(toggle).toBeChecked();
  await expect(toggle).toBeEnabled();
  await expect(page.getByRole('button', { name: /^发送星期/ })).toContainText('周五');
  await expect(page.getByRole('button', { name: /^发送时间/ })).toContainText('06:00');
  expect([reads, writes]).toEqual([2, 1]);
});
