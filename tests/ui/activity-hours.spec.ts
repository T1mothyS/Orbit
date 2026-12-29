import { test, expect, type Page } from '@playwright/test';
import { fixtureToken } from './auth-fixture';
import { diagnosticScreenshot } from './visual-check';

const base = 'http://127.0.0.1:4187';
const days = ['一', '二', '三', '四', '五', '六', '日'];
const values = days.map((_, day) => Array.from({ length: 24 }, (_, hour) => day * 24 + hour));

async function checkTable(page: Page, hours: number[]) {
  const table = page.getByRole('table', { name: '星期与小时活动次数（次）' });
  await expect(table.getByRole('columnheader')).toHaveText(['星期', ...hours.map(hour =>
    hours.length === 24 ? hour + ':00' : String(hour).padStart(2, '0'))]);
  await expect(table.getByRole('rowheader')).toHaveText(days.map(day => '周' + day));
  await expect(table.getByRole('cell')).toHaveText(values.flatMap(row => hours.map(hour => String(row[hour]))));
  expect(await page.evaluate(() => Math.max(document.documentElement.scrollWidth - innerWidth,
    ...Array.from(document.querySelectorAll('.module-rhythm, .activity-heat-details'), el => el.scrollWidth - el.clientWidth)))).toBeLessThanOrEqual(1);
}

for (const theme of ['light', 'dark']) {
  test(`hourly activity follows the actual report column and retains the keyboard segment ${theme}`, async ({ context, page }) => {
    const token = await fixtureToken(context, 'preview-guards@example.invalid');
    await context.addInitScript(({ token, theme }) => {
      localStorage.setItem('aicalendar_token', token);
      localStorage.setItem('theme', theme);
    }, { token, theme });
    await page.route(base + '/api/orbit/statistics?*', async route => {
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      const stats = await response.json();
      stats.activity.heatmap = values;
      await route.fulfill({ response, json: stats });
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(base + '/project?view=statistics&period=week&date=2026-12-28');
    const grid = page.getByRole('img', { name: '星期与小时活动热图' });
    await expect(grid).toBeVisible();
    await expect(grid.locator('.activity-heat-cell')).toHaveCount(168);
    await expect(grid.locator('button, [tabindex]')).toHaveCount(0);
    const details = page.locator('.activity-heat-details');
    const summary = details.locator('summary');
    await summary.press('Enter');
    const region = page.getByRole('region', { name: '每小时活动详细数据' });
    const controls = page.getByRole('group', { name: '小时范围' });
    const all = Array.from({ length: 24 }, (_, i) => i);
    await expect(region).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const desktopWidth = (await details.boundingBox())!.width;
    expect(desktopWidth).toBeLessThan(610);
    await expect(controls).toBeVisible();
    await checkTable(page, all.slice(0, 6));
    const afternoon = controls.getByRole('button', { name: '12–17' });
    await afternoon.press('Space');
    await expect(afternoon).toBeFocused();
    await checkTable(page, all.slice(12, 18));

    // Change only the space available to this card, not the device width.
    const columns = page.locator('.activity-detail-grid');
    await columns.evaluate(el => { el.style.gridTemplateColumns = 'minmax(0, 1fr)'; });
    await expect.poll(async () => (await details.boundingBox())!.width).toBeGreaterThan(610);
    await expect(controls).toHaveCount(0);
    await expect(region).toBeFocused();
    await checkTable(page, all);
    await columns.evaluate(el => { el.style.removeProperty('grid-template-columns'); });
    await expect(afternoon).toHaveAttribute('aria-pressed', 'true');
    await checkTable(page, all.slice(12, 18));
    for (const width of [899, 900, 768, 767, 430, 390, 320]) {
      await page.setViewportSize({ width, height: width === 767 ? 320 : 820 });
      const box = (await details.boundingBox())!;
      if (box.width > 610) {
        await expect(controls).toHaveCount(0);
        await checkTable(page, all);
      } else {
        await expect(afternoon).toHaveAttribute('aria-pressed', 'true');
        await checkTable(page, all.slice(12, 18));
      }
    }
    for (const button of await controls.getByRole('button').all()) {
      const area = (await button.boundingBox())!;
      expect(Math.min(area.height, area.width)).toBeGreaterThanOrEqual(44);
    }
    const tops = await controls.getByRole('button').evaluateAll(rows =>
      rows.map(row => Math.round(row.getBoundingClientRect().top)));
    expect(tops).toHaveLength(5);
    expect(new Set(tops).size).toBe(1);
    expect(await details.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    expect((await summary.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await details.scrollIntoViewIfNeeded();
    await diagnosticScreenshot(page, { path: test.info().outputPath(`hours-${theme}-320.png`), animations: 'disabled' });
    const complete = controls.getByRole('button', { name: '全天' });
    await complete.press('Enter');
    await checkTable(page, all);
    await page.keyboard.press('Tab');
    await expect(region).toBeFocused();
    const first = region.getByRole('rowheader').first();
    const left = (await first.boundingBox())!.x;
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => region.evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
    await region.evaluate(el => { el.scrollLeft = el.scrollWidth; });
    expect(Math.abs((await first.boundingBox())!.x - left)).toBeLessThanOrEqual(1);
    await expect(region.getByRole('columnheader', { name: '23:00' })).toBeInViewport();
    await diagnosticScreenshot(page, { path: test.info().outputPath(`full-hours-${theme}-320.png`), animations: 'disabled' });
    await page.keyboard.press('Tab');
    await expect(region).not.toBeFocused();
  });
}
