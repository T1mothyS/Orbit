import { test, expect, type Page, type BrowserContext } from '@playwright/test';
import { calendarContrast } from './calendar-contrast';
import { base, day, entry, list, setup } from './calendar-fixture';
import { diagnosticScreenshot } from './visual-check';
import { checkAlert as checkContrast } from './contrast';

test.use({ timezoneId: 'Asia/Shanghai' });

async function show(context: BrowserContext, page: Page, width: number, theme: string, view: string, count = false) {
  await setup(context, page, width);
  await context.addInitScript(value => localStorage.setItem('theme', value), theme);
  await page.clock.setFixedTime(new Date(day + 'T11:00:00+08:00'));
  const schedules = count ? [{ ...entry, id: 'pencil', type: 'todo', title: '整理书桌', end_time: null }] : [];
  await page.route(list, route => route.fulfill({ json: { schedules } }));
  await page.goto(base + '/schedule?date=' + day);
  await page.getByRole('radio', { name: '切换到' + view + '视图', exact: true }).click();
  await page.evaluate(() => document.fonts.ready);
  return page.locator(view === '月' ? '.calendar-month-view' : '.calendar-week-view');
}

for (const view of ['周', '月']) {
  for (const [key, width] of [['Space', 320], ['Enter', 1440]] as const) {
    test(`${view}视图 uses ${key} to select a day without losing keyboard focus`, async ({ context, page }) => {
      const grid = await show(context, page, width, width === 320 ? 'dark' : 'light', view);
      const start = grid.getByRole('button', { name: /^查看 2030\/10\/28 周一/ });
      const target = grid.getByRole('button', { name: /^查看 2030\/11\/02 周六/ });
      const today = grid.getByRole('button', { name: /^查看 2030\/11\/03 周日/ });
      await expect(today).toHaveAttribute('aria-current', 'date');
      await page.keyboard.press('Tab');
      await start.focus();
      await expect(start).toBeFocused();
      for (let i = 0; i < 5; i++) await page.keyboard.press('Tab');
      await expect(target).toBeFocused();
      await expect(target).toBeInViewport({ ratio: 1 });
      await expect(target).toHaveCSS('outline-width', '2px');
      await expect(target).toHaveCSS('outline-offset', '2px');
      await page.keyboard.press('Tab');
      await expect(today).toBeFocused();
      await expect(today).toBeInViewport({ ratio: 1 });
      await diagnosticScreenshot(page, { path: test.info().outputPath(`last-date-${view}-${key}.png`), animations: 'disabled' });
      await page.keyboard.press('Shift+Tab');
      await expect(target).toBeFocused();
      await expect(target).toBeInViewport({ ratio: 1 });
      await page.keyboard.press('Shift+Tab');
      await expect(grid.getByRole('button', { name: /^查看 2030\/11\/01 周五/ })).toBeFocused();
      await page.keyboard.press('Tab');
      await page.keyboard.press(key);
      const selected = page.getByRole('radio', { name: '切换到日视图', exact: true });
      await expect(selected).toBeChecked();
      await expect(selected).toBeFocused();
      await expect(page.locator('.calendar-content-day')).toBeVisible();
      await page.getByRole('radio', { name: '切换到日程视图', exact: true }).click();
      await expect(page.locator('.agenda-day.selected')).toHaveAttribute('data-agenda-date', '2030-11-02');
    });
  }

  for (const theme of ['light', 'dark']) {
    test(`${view}视图 shows readable lunar dates and counts in ${theme}`, async ({ context, page }) => {
      const grid = await show(context, page, 1440, theme, view, true);
      const lunar = grid.locator('.calendar-cell-meta');
      await expect(lunar).toHaveCount(view === '周' ? 7 : 35);
      const common = await calendarContrast(grid, ['.calendar-cell-meta']);
      console.log('first lunar', view, theme, JSON.stringify(common));
      expect.soft(common.filter(item => item.ratio < 4.5)).toEqual([]);
      const current = '.calendar-open-day[aria-current="date"]';
      const other = '.calendar-open-day:not([aria-current])';
      const samples = [current + ' .calendar-cell-meta', other + ' .calendar-day-number',
        view === '周' ? current + ' .calendar-count-dot' : '.calendar-day-number[data-adjacent]'];
      const cases = await calendarContrast(grid, samples);
      await grid.getByRole('button', { name: /^查看 2030\/10\/28 周一/ }).hover();
      cases.push(...await calendarContrast(grid, [other + ' .calendar-day-number', other + ' .calendar-cell-meta']));
      console.log('calendar text', view, theme, JSON.stringify(cases));
      expect(cases.filter(item => item.ratio < 4.5)).toEqual([]);
    });
    test(`${view}视图 keeps today legible and date buttons reachable in ${theme}`, async ({ context, page }) => {
      const grid = await show(context, page, 390, theme, view);
      const today = grid.getByRole('button', { name: /^查看 2030\/11\/03 周日/ });
      const date = today.locator('.calendar-day-number');
      const days = grid.getByRole('button', { name: /^查看 2030\// });
      await expect(days).toHaveCount(view === '周' ? 7 : 35);
      for (const [width, height] of [[320, 568], [390, 844], [430, 841], [767, 864], [768, 930], [844, 390], [1440, 900]]) {
        await page.setViewportSize({ width, height });
        await today.focus();
        await expect(today).toBeInViewport({ ratio: 1 });
        expect(await today.evaluate(node => {
          const box = node.getBoundingClientRect();
          return [box.left + 2, box.right - 2].every(x =>
            node.contains(document.elementFromPoint(x, (box.top + box.bottom) / 2)));
        })).toBeTruthy();
        expect(await days.evaluateAll(buttons => buttons.filter(button => {
          const rect = button.getBoundingClientRect();
          return rect.width < 44 || rect.height < 44 || button.scrollWidth > button.clientWidth;
        }).map(button => button.getAttribute('aria-label')))).toEqual([]);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
        if (width === 320 || width === 844 || width === 1440) {
          await diagnosticScreenshot(page, { path: test.info().outputPath(`grid-${view}-${width}-${theme}.png`), animations: 'disabled' });
        }
      }
      await checkContrast(date, view + ' today ' + theme);
      await grid.getByRole('button', { name: /^查看 2030\/10\/28 周一/ }).click();
      await expect(page.getByRole('radio', { name: '切换到日视图', exact: true })).toBeChecked();
      await page.getByRole('radio', { name: '切换到日程视图', exact: true }).click();
      await expect(page.locator('.agenda-day.selected')).toHaveAttribute('data-agenda-date', '2030-10-28');
    });
  }
}

for (const [width, theme] of [[568, 'dark'], [667, 'light'], [844, 'dark']] as const) {
  test('month keyboard focus clears the sticky weekdays on a short screen at ' + width, async ({ page, context }) => {
    const grid = await show(context, page, width, theme, '月');
    await page.setViewportSize({ width, height: width === 844 ? 390 : 320 });
    const toolbar = page.locator('.calendar-toolbar');
    expect(await toolbar.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0);
    expect(await toolbar.locator('button:visible').evaluateAll(items => items.filter(item => {
      const box = item.getBoundingClientRect();
      return box.width < 44 || box.height < 44 || !item.contains(document.elementFromPoint(box.right - 2, box.top + box.height / 2));
    }).map(item => item.getAttribute('aria-label')))).toEqual([]);
    await page.keyboard.press('Tab');
    const days = grid.getByRole('button', { name: /^查看 2030\// });
    await days.nth(6).focus();
    for (const [key, i] of [['Tab', 7], ['Shift+Tab', 6], ['Tab', 7]] as const) {
      await page.keyboard.press(key);
      const current = days.nth(i);
      await expect(current).toBeFocused();
      const visible = await current.evaluate(node => {
        const b = node.getBoundingClientRect();
        const y = [b.top + 2, b.top + b.height / 2, b.bottom - 2];
        const x = [b.left + 2, b.right - 2];
        return { top: b.top, height: b.height,
          edges: y.flatMap(v => x.map(u => node.contains(document.elementFromPoint(u, v)))) };
      });
      console.log('weekday clearance', width, i, JSON.stringify(visible));
      expect.soft(visible.edges).toEqual([true, true, true, true, true, true]);
    }
    await diagnosticScreenshot(page, { path: test.info().outputPath(`short-${width}.png`), animations: 'disabled' });
  });
}
