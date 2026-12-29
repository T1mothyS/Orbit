import { expect, test } from '@playwright/test';
import { fixtureToken } from './auth-fixture';
import { diagnosticScreenshot } from './visual-check';

for (const theme of ['dark', 'light']) {
  test('the report keeps both years and the complete keyboard path across the compact breakpoint ' + theme, async ({ page, context }) => {
    const token = await fixtureToken(context, 'preview-guards@example.invalid');
    await context.addInitScript(({ token, theme }) => {
      localStorage.setItem('aicalendar_token', token);
      localStorage.setItem('theme', theme);
    }, { token, theme });
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto('http://127.0.0.1:4187/project?view=statistics&period=week&date=2026-12-28');
    const group = page.getByRole('group', { name: '切换周期' });
    const dates = group.getByRole('button', { name: /2026-12-28 至 2027-01-03，精确时间范围/ });
    await expect(dates).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    for (const width of [320, 360, 390, 430, 480, 481, 767, 768, 1440]) {
      await page.setViewportSize({ width, height: width < 640 ? 640 : 900 });
      await expect(group.getByRole('button')).toHaveCount(4);
      const rects = await group.getByRole('button').evaluateAll(buttons => buttons.map(button => {
        const { x, y, width, height } = button.getBoundingClientRect();
        const hit = document.elementFromPoint(x + width / 2, y + height / 2);
        return { x, y, width, height, hit: button.contains(hit), overflow: button.scrollWidth - button.clientWidth };
      }));
      expect.soft(rects.every(b => b.x >= 0 && b.x + b.width <= width + .1 && b.y === rects[0].y &&
        b.width >= 44 && b.height >= 44 && b.hit && b.overflow <= 1), JSON.stringify({ width, rects })).toBe(true);
      const bounds = await dates.evaluate(button => {
        const outer = button.getBoundingClientRect();
        const parts = [...button.querySelectorAll('.activity-short-date, .activity-full-date')];
        const visible = parts.filter(el => el.getClientRects().length > 0);
        return visible.length === 1 && [...visible[0].getClientRects()].every(r => r.left >= outer.left - 1
          && r.right <= outer.right + 1 && r.top >= outer.top - 1 && r.bottom <= outer.bottom + 1);
      });
      expect.soft(bounds, 'visible dates fit at ' + width).toBe(true);
      const shown = (await dates.innerText()).replace(/\s/g, '');
      expect.soft(shown, String(width)).toMatch(/2026[./-]12[./-]28.*2027[./-]0?1[./-]0?3/);
      if (width === 320 || width === 1440) {
        await diagnosticScreenshot(page, { path: test.info().outputPath(`report-${width}-${theme}.png`), animations: 'disabled' });
      }
    }
    const previous = group.getByRole('button', { name: '上一周', exact: true });
    const next = group.getByRole('button', { name: '下一周', exact: true });
    await previous.focus();
    await page.keyboard.press('Tab');
    await expect(dates).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('.activity-info-popover')).toContainText('Asia/Shanghai');
    await page.keyboard.press('Escape');
    await expect(dates).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(next).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(group.getByRole('button', { name: '返回当前周', exact: true })).toBeFocused();
  });
}

for (const moveFocus of [false, true]) {
  test('keyboard week navigation respects focus during a slow read, user moved ' + moveFocus, async ({ page, context }) => {
    const token = await fixtureToken(context, 'preview-guards@example.invalid');
    await context.addInitScript(t => localStorage.setItem('aicalendar_token', t), token);
    await page.setViewportSize({ width: 320, height: 640 });
    const seen: string[] = [];
    let release!: () => void;
    const ready = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/api/orbit/statistics?*', async route => {
      const date = new URL(route.request().url()).searchParams.get('date')!;
      seen.push(date);
      if (date === '2027-01-04') await ready;
      return route.continue();
    });
    await page.goto('http://127.0.0.1:4187/project?view=statistics&period=week&date=2026-12-28');
    const group = page.getByRole('group', { name: '切换周期' });
    const next = group.getByRole('button', { name: '下一周', exact: true });
    const previous = group.getByRole('button', { name: '上一周', exact: true });
    const reset = group.getByRole('button', { name: '返回当前周', exact: true });
    await expect(next).toBeEnabled();
    await next.focus();
    try {
      await page.keyboard.press('Enter');
      await expect.poll(() => seen.length).toBe(2);
      await expect(next).toBeDisabled();
      await page.keyboard.press('Enter');
      if (moveFocus) await reset.focus();
    } finally { release(); }
    await expect(group.getByRole('button', { name: /2027-01-04 至 2027-01-10/ })).toBeVisible();
    await expect(moveFocus ? reset : next).toBeFocused({ timeout: 2500 });
    await previous.focus();
    await page.keyboard.press('Space');
    await expect(group.getByRole('button', { name: /2026-12-28 至 2027-01-03/ })).toBeVisible();
    await expect(previous).toBeFocused({ timeout: 2500 });
    expect(seen).toEqual(['2026-12-28', '2027-01-04', '2026-12-28']);
  });
}

test('a previous refresh error cannot cancel focus on the newly requested week', async ({ page, context }) => {
  const token = await fixtureToken(context, 'preview-guards@example.invalid');
  await context.addInitScript(t => localStorage.setItem('aicalendar_token', t), token);
  const weeks: string[] = [];
  let release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/orbit/statistics?*', async route => {
    const date = new URL(route.request().url()).searchParams.get('date')!;
    weeks.push(date);
    if (weeks.length === 2) return route.fulfill({ status: 503, json: { error: '本周刷新失败' } });
    if (date === '2027-01-04') await ready;
    return route.continue();
  });
  await page.goto('http://127.0.0.1:4187/project?view=statistics&period=week&date=2026-12-28');
  const group = page.getByRole('group', { name: '切换周期' });
  const next = group.getByRole('button', { name: '下一周', exact: true });
  await expect(next).toBeEnabled();
  await page.evaluate(() => window.dispatchEvent(new Event('orbit:data-change')));
  const stale = page.getByRole('alert').filter({ hasText: '上次读取' });
  await expect(stale).toBeVisible();
  try {
    await next.press('Enter');
    await expect.poll(() => weeks.length).toBe(3);
    await expect(next).toBeDisabled();
    await expect(stale).toBeHidden();
  } finally { release(); }
  await expect(group.getByRole('button', { name: /2027-01-04 至 2027-01-10/ })).toBeVisible();
  await expect(next).toBeFocused({ timeout: 2500 });
  expect(weeks).toEqual(['2026-12-28', '2026-12-28', '2027-01-04']);
});

test('a failure reading the destination week leaves focus to the retry flow', async ({ page, context }) => {
  const token = await fixtureToken(context, 'preview-guards@example.invalid');
  await context.addInitScript(t => localStorage.setItem('aicalendar_token', t), token);
  const weeks: string[] = [];
  await page.route('**/api/orbit/statistics?*', route => {
    weeks.push(new URL(route.request().url()).searchParams.get('date')!);
    if (weeks.length === 2) return route.fulfill({ status: 503, json: { error: '暂时无法读取下一周' } });
    return route.continue();
  });
  await page.goto('http://127.0.0.1:4187/project?view=statistics&period=week&date=2026-12-28');
  const group = page.getByRole('group', { name: '切换周期' });
  const next = group.getByRole('button', { name: '下一周', exact: true });
  await expect(next).toBeEnabled();
  await next.press('Enter');
  const error = page.locator('.orbit-statistics').getByRole('alert');
  await expect(error).toBeVisible();
  await expect(next).toBeDisabled();
  await error.getByRole('button', { name: '重试读取', exact: true }).press('Enter');
  await expect(group.getByRole('button', { name: /2027-01-04 至 2027-01-10/ })).toBeVisible();
  await expect(page.getByRole('heading', { name: '个人活动报告', exact: true })).toBeFocused();
  expect(weeks).toEqual(['2026-12-28', '2027-01-04', '2027-01-04']);
});
