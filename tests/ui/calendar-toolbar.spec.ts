import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { base, list, setup } from './calendar-fixture';
import { checkAlert as checkContrast } from './contrast';
import { diagnosticScreenshot } from './visual-check';

test.use({ timezoneId: 'Asia/Shanghai' });

async function openCalendar(context: BrowserContext, page: Page, width: number, theme: string) {
  await setup(context, page, width);
  await context.addInitScript(value => localStorage.setItem('theme', value), theme);
  await page.clock.setFixedTime(new Date('2030-12-28T04:00:00Z'));
  await page.route(list, route => route.fulfill({ json: { schedules: [] } }));
  await page.goto(base + '/schedule?date=2030-12-28');
  await expect(page.locator('.agenda-day.selected')).toHaveAttribute('data-agenda-date', '2030-12-28');
  await page.evaluate(() => document.fonts.ready);
}

for (const forced of [false, true]) {
  test('calendar views have one Tab stop with cyclic keyboard selection' + (forced ? ' in forced colors' : ''), async ({ page, context }) => {
    if (forced) await page.emulateMedia({ forcedColors: 'active' });
    await openCalendar(context, page, forced ? 390 : 1440, forced ? 'dark' : 'light');
    const group = page.getByRole('radiogroup', { name: '日历视图', exact: true });
    await expect(group.getByRole('radio')).toHaveCount(4);
    const next = page.getByRole('button', { name: '下一天', exact: true });
    await next.focus();
    const views = ['日程', '日', '周', '月'];
    for (const [key, index] of [
      ['Tab', 0], ['ArrowLeft', 3], ['ArrowRight', 0], ['ArrowDown', 1], ['ArrowDown', 2],
      ['ArrowUp', 1], ['End', 3], ['Home', 0],
    ] as const) {
      await page.keyboard.press(key);
      const selected = group.getByRole('radio', { name: '切换到' + views[index] + '视图', exact: true });
      await expect(selected).toBeFocused();
      await expect(selected).toBeChecked();
      await expect(selected.locator('.calendar-view-label')).toHaveCSS('text-decoration-line', 'underline');
      await expect(group.getByRole('radio', { checked: false }).first().locator('.calendar-view-label')).toHaveCSS('text-decoration-line', 'none');
      await expect(group.getByRole('radio', { checked: true })).toHaveCount(1);
      await expect(group.locator('[tabindex="0"]')).toHaveCount(1);
      await expect(selected).toHaveAttribute('tabindex', '0');
      await expect(selected).toBeInViewport({ ratio: 1 });
      await expect(selected).toHaveCSS('outline-style', 'solid');
      await expect(selected).toHaveCSS('outline-width', '2px');
      await expect(selected).toHaveCSS('outline-offset', '2px');
      await expect(page.locator('.calendar-content-' + ['agenda', 'day', 'week', 'month'][index])).toBeVisible();
    }
    await expect(page.locator('.agenda-day.selected')).toHaveAttribute('data-agenda-date', '2030-12-28');
    if (forced) await diagnosticScreenshot(page, { path: test.info().outputPath('toolbar-forced.png'), animations: 'disabled' });
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: '添加日程', exact: true })).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(group.getByRole('radio', { checked: true })).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(next).toBeFocused();
  });
}

for (const theme of ['light', 'dark']) {
  test('the calendar toolbar keeps the weekday and controls reachable in ' + theme, async ({ page, context }) => {
    await openCalendar(context, page, 320, theme);
    const toolbar = page.locator('.calendar-toolbar');
    await checkContrast(toolbar.getByRole('radio', { checked: true }), 'calendar selected ' + theme);
    for (const width of [320, 360, 390, 430, 667, 767, 768, 844, 1024, 1440]) {
      await page.setViewportSize({ width, height: width === 667 ? 320 : width === 844 ? 390 : 844 });
      const title = toolbar.locator('.calendar-toolbar-date:visible');
      await expect(title).toContainText(/周六|星期六/);
      const metrics = await toolbar.evaluate(node => {
        const date = Array.from(node.querySelectorAll<HTMLElement>('.calendar-toolbar-date')).find(item => item.offsetWidth)!;
        const buttons = Array.from(node.querySelectorAll('button')).filter(button => button.offsetWidth);
        const controls = buttons.map(button => {
          const { width, height, left, right, top, bottom } = button.getBoundingClientRect();
          const hits = [left + 2, right - 2].every(x => button.contains(document.elementFromPoint(x, (top + bottom) / 2)));
          return { name: button.getAttribute('aria-label'), width, height, hits };
        });
        return { date: date.scrollWidth - date.clientWidth, toolbar: node.scrollWidth - node.clientWidth,
          page: document.documentElement.scrollWidth - innerWidth,
          issues: controls.filter(item => !item.hits || item.width < 44 || item.height < 44) };
      });
      console.log('calendar toolbar', width, theme, JSON.stringify(metrics));
      if ([320, 667, 844, 1440].includes(width)) {
        await diagnosticScreenshot(page, { path: test.info().outputPath(`toolbar-${width}-${theme}.png`), animations: 'disabled' });
      }
      expect.soft(metrics.date, 'date ' + width).toBeLessThanOrEqual(0);
      expect.soft(metrics.toolbar, 'toolbar ' + width).toBeLessThanOrEqual(0);
      expect.soft(metrics.page, 'page ' + width).toBeLessThanOrEqual(0);
      expect.soft(metrics.issues, 'controls ' + width).toEqual([]);
    }
  });
}

test('a week across two years keeps both years visible on a phone and desktop', async ({ context, page }) => {
  await openCalendar(context, page, 320, 'light');
  await page.getByRole('radio', { name: '切换到周视图', exact: true }).click();
  await page.getByRole('button', { name: '下一周', exact: true }).click();
  await page.keyboard.press('Tab');
  const week = page.getByRole('radio', { name: '切换到周视图', exact: true });
  for (const width of [320, 390, 767, 768, 844, 1440]) {
    await page.setViewportSize({ width, height: width === 844 ? 390 : 800 });
    await expect(week).toBeChecked();
    await expect(week).toBeFocused();
    await expect(week).toBeInViewport({ ratio: 1 });
    const title = page.locator('.calendar-toolbar-date:visible');
    await expect(title).toHaveText('2030/12/30 – 2031/01/05');
    expect(await title.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0);
    await expect(title).toBeInViewport({ ratio: 1 });
    if ([320, 768, 844].includes(width)) {
      await diagnosticScreenshot(page, { path: test.info().outputPath(`calendar-year-${width}.png`), animations: 'disabled' });
    }
    expect(await page.locator('.calendar-toolbar').evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0);
  }
  await page.setViewportSize({ width: 320, height: 568 });
  const title = page.locator('.calendar-toolbar-date:visible');
  await title.evaluate(node => {
    const size = parseFloat(getComputedStyle(node).fontSize);
    (node as HTMLElement).style.setProperty('font-size', size * 1.25 + 'px', 'important');
  });
  await expect(week).toBeFocused();
  await expect(week).toBeChecked();
  await expect(title).toBeInViewport({ ratio: 1 });
  await diagnosticScreenshot(page, { path: test.info().outputPath('calendar-year-320-enlarged.png'), animations: 'disabled' });
  expect(await title.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0);
});
