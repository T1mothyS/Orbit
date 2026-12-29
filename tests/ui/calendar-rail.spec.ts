import { diagnosticScreenshot } from './visual-check';
import { expect, test, type Page, type BrowserContext } from '@playwright/test';
import { base, day, list, setup } from './calendar-fixture';

test.use({ timezoneId: 'Asia/Shanghai' });

async function open(context: BrowserContext, page: Page, width: number) {
  await setup(context, page, width);
  if (width === 390) await context.addInitScript(() => localStorage.setItem('theme', 'dark'));
  await page.clock.setFixedTime(new Date(day + 'T11:00:00+08:00'));
  await page.route(list, route => route.fulfill({ json: { schedules: [] } }));
  await page.goto(base + '/schedule?date=' + day);
  const trigger = page.getByRole('button', { name: '打开日历侧栏', exact: true });
  await trigger.press('Enter');
  const rail = page.locator('.schedule-left-rail');
  await expect(rail).toBeInViewport({ ratio: 1 });
  return { trigger, rail };
}

for (const width of [320, 390, 768]) {
  test('calendar navigation keeps keyboard focus and returns it to the opener at ' + width, async ({ context, page }) => {
    const { trigger, rail } = await open(context, page, width);
    const first = rail.getByRole('button', { name: /^关闭日历(导航|侧栏)$/ });
    const last = rail.getByRole('button', { name: '节日', exact: true });
    await expect(first).toBeFocused();
    await diagnosticScreenshot(page, { path: test.info().outputPath(`rail-${width}.png`), animations: 'disabled' });
    await page.keyboard.press('Shift+Tab');
    await expect(last).toBeFocused();
    await expect(last).toBeInViewport({ ratio: 1 });
    await page.keyboard.press('Tab');
    await expect(first).toBeFocused();
    await expect(rail).toHaveRole('dialog');
    await expect(rail).toHaveAccessibleName('日历导航');
    await expect(page.getByRole('button', { name: '添加日程', exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(rail).toBeHidden();
    await expect(trigger).toBeFocused();
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator('.agenda-day.selected')).toHaveAttribute('data-agenda-date', day);
  });
}

test('a narrow overlay closes before becoming a permanently visible calendar and does not reopen on resize', async ({ context, page }) => {
  const { rail, trigger } = await open(context, page, 899);
  const selected = page.locator('.agenda-day.selected');
  await rail.getByRole('button', { name: '下个月' }).press('Enter');
  await expect(rail.locator('.mini-month-head strong')).toHaveText('2030年12月');
  await page.keyboard.press('Tab');
  await expect(rail.getByRole('button', { name: /^2030\/12\/3 / })).toBeFocused();
  for (const width of [900, 999, 1000, 1001]) {
    await page.setViewportSize({ width, height: 820 });
    await expect(rail).toBeVisible();
    await expect(page.getByRole('dialog', { name: '日历导航' })).toHaveCount(0);
    await expect(rail.locator('.mini-month-head strong')).toHaveText('2030年12月');
    await expect(selected).toHaveAttribute('data-agenda-date', day);
    await expect(trigger).toHaveCount(0);
    const cursor = rail.getByRole('button', { name: /^2030\/12\/3 / });
    await expect(cursor).toBeFocused();
    await expect(cursor).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  }
  await page.setViewportSize({ width: 767, height: 820 });
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await expect(rail).toBeHidden();
  await expect(trigger).toBeFocused();
  await trigger.press('Enter');
  await expect(rail.locator('.mini-month-head strong')).toHaveText('2030年12月');
  await rail.getByRole('button', { name: /^2030\/12\/3 / }).press('Enter');
  await expect(rail).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect(selected).toHaveAttribute('data-agenda-date', '2030-12-03');
});

test('system back closes the calendar only once, retaining its current month', async ({ context, page }) => {
  const { rail, trigger } = await open(context, page, 430);
  await rail.getByRole('button', { name: '下个月', exact: true }).click();
  expect(await page.evaluate(() => window.__orbitHandleBack?.('system'))).toBe('handled');
  await expect(rail).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect(page).toHaveURL(base + '/schedule?date=' + day);
  await trigger.press('Enter');
  await expect(rail.locator('.mini-month-head strong')).toHaveText('2030年12月');
  await page.mouse.click(420, 250);
  await expect(rail).toBeHidden();
  await expect(trigger).toBeFocused();
});

for (const label of ['节日', '工作', '下个月']) {
  test('calendar navigation keeps the same control across a short layout change – ' + label, async ({ context, page }) => {
    const { rail, trigger } = await open(context, page, 899);
    await page.setViewportSize({ width: 899, height: 320 });
    const control = rail.getByRole('button', { name: label, exact: true });
    if (label === '节日') await page.keyboard.press('Shift+Tab');
    else await control.focus();
    await expect(control).toBeFocused();
    await expect(control).toBeInViewport({ ratio: 1 });
    const offset = () => rail.locator('.schedule-rail-sections').evaluate(node => node.scrollTop);
    const before = await offset();
    if (label !== '下个月') expect(before).toBeGreaterThan(0);
    await page.setViewportSize({ width: 900, height: 320 });
    await expect(rail).toHaveRole('complementary');
    await expect.soft(control).toBeFocused({ timeout: 2000 });
    await expect.soft(control).toBeInViewport({ ratio: 1, timeout: 1500 });
    const after = await offset();
    console.log('rail resize', label, before, after);
    if (label !== '下个月') expect.soft(after).toBeGreaterThan(0);
    expect.soft(await control.evaluate(node => {
      const box = node.getBoundingClientRect();
      return node.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    })).toBe(true);
    await page.setViewportSize({ width: 899, height: 320 });
    await expect(rail).toBeHidden();
    await expect(trigger).toBeFocused();
    await trigger.press('Enter');
    await expect(rail).toBeInViewport({ ratio: 1 });
    await expect(rail.getByRole('button', { name: '关闭日历导航' })).toBeFocused();
    const maximum = await rail.locator('.schedule-rail-sections').evaluate(node => node.scrollHeight - node.clientHeight);
    const restored = await offset();
    console.log('restore rail', label, restored);
    expect(restored).toBe(Math.min(after, maximum));
    await expect.soft(control).toBeInViewport({ ratio: 1, timeout: 1800 });
    await expect(page.locator('.agenda-day.selected')).toHaveAttribute('data-agenda-date', day);
  });
}
