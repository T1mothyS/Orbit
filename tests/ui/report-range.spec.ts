import { expect, test, type Page } from '@playwright/test';
import { fixtureToken } from './auth-fixture';
import { diagnosticScreenshot, waitForLayoutMotion } from './visual-check';

const base = 'http://127.0.0.1:4187';
const url = (from: string, to: string) =>
  base + '/project?' + new URLSearchParams({ view: 'statistics', period: 'custom', from, to });
const first = '2026-11-01T06:30:17.987Z';
const last = '2026-11-01T07:00:00.222Z';

test.use({ timezoneId: 'America/New_York' });
test.beforeEach(async ({ context, page }) => {
  const token = await fixtureToken(context, 'preview-guards@example.invalid');
  await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  await page.setViewportSize({ width: 390, height: 770 });
});

async function range(page: Page) {
  await page.getByRole('button', { name: '自定义', exact: true }).click();
  const popover = page.locator('.activity-range-popover');
  const field = (name: string) => popover.getByLabel('范围' + name, { exact: true });
  const apply = popover.getByRole('button', { name: '应用', exact: true });
  await expect(apply).toBeVisible();
  return { popover, field, apply };
}

for (const changeEnd of [true, false]) {
  test(`activity report keeps the later repeated hour and original seconds (change end ${changeEnd})`, async ({ page }) => {
    const seen: string[] = [];
    page.on('request', request => {
      const query = new URL(request.url());
      if (query.pathname === '/api/orbit/statistics') seen.push(query.searchParams.get('from')!);
    });
    await page.goto(url(first, last));
    await expect(page.locator('.activity-window')).toBeVisible();
    const { field, apply, popover } = await range(page);
    await expect(field('开始时间')).toHaveValue('01:30');
    await expect(field('结束时间')).toHaveValue('02:00');
    if (changeEnd) await field('结束时间').fill('02:15');
    await apply.press('Enter');
    await expect(popover).toHaveCount(0);
    await expect.poll(() => seen.length).toBeGreaterThan(1);
    const params = new URL(page.url()).searchParams;
    expect(params.get('from')).toBe(first);
    expect(params.get('to')).toBe(changeEnd ? '2026-11-01T07:15:00.000Z' : last);
    expect(seen.every(value => value === first)).toBe(true);
    await expect(page.locator('.activity-window')).toBeVisible();
  });
}

test('activity range rejects a skipped device hour, retains choices, and applies a valid minute', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 664 });
  const address = url('2026-03-08T05:00:00.000Z', '2026-03-08T09:00:22.090Z');
  await page.goto(address);
  await expect(page.locator('.activity-window')).toBeVisible();
  const { field, apply, popover } = await range(page);
  await field('开始时间').fill('02:30');
  await expect(apply).toBeDisabled();
  await expect(popover).toContainText('设备时区');
  await expect(field('开始时间')).toHaveValue('02:30');
  await expect(page).toHaveURL(address);
  await page.evaluate(() => document.fonts.ready);
  expect(await popover.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await diagnosticScreenshot(page, { path: test.info().outputPath('skipped-minute-320.png'), animations: 'disabled' });
  await waitForLayoutMotion(page);
  const actions = await Promise.all([apply, popover.getByRole('button', { name: '取消', exact: true })].map(button =>
    button.evaluate(el => {
      const { left, right, width, height } = el.getBoundingClientRect();
      return { left, right, width, height };
    })));
  for (const button of actions) {
    expect(button.width).toBeGreaterThanOrEqual(44);
    expect(button.height).toBeGreaterThanOrEqual(44);
  }
  expect(actions[1].left - actions[0].right).toBeGreaterThanOrEqual(8);
  await field('开始时间').fill('03:30');
  await apply.click();
  await expect(popover).toHaveCount(0);
  const applied = new URL(page.url()).searchParams;
  expect(applied.get('from')).toBe('2026-03-08T07:30:00.000Z');
  expect(applied.get('to')).toBe('2026-03-08T09:00:22.090Z');
});

for (const [name, from] of [
  ['invalid leap date', '2026-02-29T08:00:00Z'],
  ['missing offset', '2026-03-01T09:00'],
  ['overflow', '2024-01-01T00:00:00Z'],
] as const) {
  test('activity range blocks a malformed link before reading statistics: ' + name, async ({ page }) => {
    const calls: string[] = [];
    await page.route('**/api/orbit/statistics?*', route => {
      calls.push(route.request().method());
      return route.fulfill({ status: 400, json: { error: '已进入合成统计路由' } });
    });
    await page.goto(url(from, '2026-03-08T10:00:00Z'));
    await expect(page.getByRole('button', { name: '重试读取' })).toBeVisible();
    expect(calls).toEqual([]);
    const { apply } = await range(page);
    await expect(apply).toBeDisabled();
  });
}

test('a legacy offset link can retry its failed read by applying the unchanged selection', async ({ page }) => {
  const seen: string[][] = [];
  await page.route('**/api/orbit/statistics?*', route => {
    const params = new URL(route.request().url()).searchParams;
    seen.push([params.get('from')!, params.get('to')!]);
    if (seen.length === 1) return route.fulfill({ status: 503, json: { error: '统计暂不可用' } });
    return route.continue();
  });
  await page.goto(url('2026-11-01T01:30:17.987-0500', '2026-11-01T02:00:00.222-05:00'));
  await expect(page.getByRole('button', { name: '重试读取' })).toBeVisible();
  const { apply } = await range(page);
  await apply.click();
  await expect(page.locator('.activity-window')).toBeVisible({ timeout: 3000 });
  expect(seen).toEqual([[first, last], [first, last]]);
  expect(new URL(page.url()).searchParams.get('from')).toBe(first);
});

test('exact report times include both UTC endpoints and their original precision', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 664 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await page.goto(url(first, last));
  await page.getByRole('button', { name: /精确时间范围/ }).click();
  const detail = page.locator('.activity-info-popover').filter({ hasText: '精确时间范围' });
  await expect(detail).toContainText(first, { timeout: 2500 });
  await expect(detail).toContainText(last);
  await expect(detail).toContainText('UTC');
  await expect(detail).toContainText('时区');
  await expect(detail).toContainText('17.987');
  await page.evaluate(() => document.fonts.ready);
  expect(await detail.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await diagnosticScreenshot(page, { path: test.info().outputPath('exact-offset-320.png'), animations: 'disabled' });
});

test.describe('first calendar year', () => {
  test.use({ timezoneId: 'Asia/Shanghai' });

  test('the first calendar year is readable but cannot apply a year outside the date picker', async ({ page }) => {
    await page.goto(base + '/project?view=statistics&period=month&date=0000-01-15');
    const trigger = page.getByRole('button', { name: /0000-01-01 至 0000-01-31，精确时间范围/ });
    await expect(trigger).toBeVisible();
    const { apply, popover } = await range(page);
    await expect(apply).toBeDisabled({ timeout: 2500 });
    await expect(popover).toContainText('0001');
    await popover.getByRole('button', { name: '取消', exact: true }).click();
    await trigger.click();
    await expect(page.locator('.activity-info-popover').filter({ hasText: '精确时间范围' })).toContainText('0000-01-01');
    await expect(page).toHaveURL(/date=0000-01-15/);
  });
});
