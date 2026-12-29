import { test, expect } from '@playwright/test';
import { base, day, entry, list, setup } from './calendar-fixture';
import { calendarContrast } from './calendar-contrast';
import { diagnosticScreenshot } from './visual-check';

test.use({ timezoneId: 'Asia/Shanghai' });
const rows = ['high', 'medium', 'low'].flatMap((priority, i) => {
  const item = { ...entry, priority };
  const date = '2030-11-0' + (i + 1);
  return [
    { ...item, id: 'todo-' + i, title: '带笔', type: 'todo', start_time: date + 'T09:30:00', end_time: null },
    { ...item, id: 'event-' + i, title: '借书', start_time: date + 'T11:15:00', end_time: date + 'T11:45:00' },
    { ...item, id: 'done-' + i, title: '寄信', is_completed: true, start_time: date + 'T13:05:00', end_time: date + 'T13:30:00' },
  ];
});

for (const mode of ['周', '月']) {
  for (const theme of ['light', 'dark']) {
    test(mode + ' calendar times and titles keep contrast at every priority in ' + theme, async ({ context, page }) => {
      await setup(context, page, 1440);
      await context.addInitScript(value => localStorage.setItem('theme', value), theme);
      await page.clock.setFixedTime(new Date(day + 'T17:00:00+08:00'));
      await page.route(list, route => route.fulfill({ json: { schedules: rows, timezone: 'Asia/Shanghai' } }));
      await page.goto(base + '/schedule?date=' + day);
      await page.getByRole('radio', { name: `切换到${mode}视图`, exact: true }).click();
      const panel = page.locator('.calendar-content-viewport');
      await expect(panel.locator('[data-schedule-id]')).toHaveCount(rows.length);
      await page.evaluate(() => document.fonts.ready);
      const checks: string[] = [];
      for (const row of rows) {
        const card = `[data-schedule-id="${row.id}"]`;
        const stamp = card + ' > span:has(+ .schedule-title-primary)';
        const title = card + ' > .schedule-title-primary';
        await expect(panel.locator(stamp)).toHaveText(row.start_time.slice(11, 16));
        await expect(panel.locator(title)).toHaveText(row.title);
        checks.push(stamp, title);
      }
      const samples = await calendarContrast(panel, checks);
      console.log('card contrast', mode, theme, JSON.stringify(samples));
      const center = panel.locator('[data-schedule-id="event-1"]');
      await center.evaluate(node => node.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }));
      await diagnosticScreenshot(page, { path: test.info().outputPath(`card-${mode}-${theme}.png`), animations: 'disabled' });
      expect.soft(samples.filter(sample => sample.ratio < 4.5)).toEqual([]);
      for (const row of rows) {
        const mark = await panel.locator(`[data-schedule-id="${row.id}"]`).evaluate(node => getComputedStyle(node).textDecorationLine);
        expect.soft(mark, row.id).toBe(row.is_completed ? 'line-through' : 'none');
      }
    });
  }
}

for (const mode of ['周', '月']) {
  test(mode + ' keeps the time and a short title readable inside narrow calendar cells', async ({ context, page }) => {
    await setup(context, page, 390);
    await page.clock.setFixedTime(new Date(day + 'T10:00:00+08:00'));
    await page.route(list, route => route.fulfill({ json: { schedules: [entry], timezone: 'Asia/Shanghai' } }));
    await page.goto(base + '/schedule?date=' + day);
    await page.getByRole('radio', { name: '切换到' + mode + '视图', exact: true }).click();
    const card = page.locator('.calendar-content-viewport [data-schedule-id="book"]');
    await expect(card.locator('.schedule-title-primary')).toHaveText(entry.title);
    await page.evaluate(() => document.fonts.ready);
    for (const width of [390, 320, 641, 900, 1280, 1440]) {
      await page.setViewportSize({ width, height: 810 });
      await expect(page.locator('.schedule-left-rail')).toBeVisible({ visible: width >= 900 });
      await card.evaluate(node => node.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }));
      await expect(card).toBeInViewport({ ratio: 1 });
      const dateBox = await page.locator('.calendar-content-viewport .calendar-open-day[aria-current="date"]').boundingBox();
      const cardBox = await card.boundingBox();
      expect(dateBox).not.toBeNull();
      expect(cardBox).not.toBeNull();
      // Week headings have a 4px margin on each side of their column.
      expect.soft(cardBox!.x, String(width)).toBeGreaterThanOrEqual(dateBox!.x - 4.5);
      expect.soft(cardBox!.x + cardBox!.width, String(width)).toBeLessThanOrEqual(dateBox!.x + dateBox!.width + 4.5);
      const parts = await card.evaluate(node => {
        const box = node.getBoundingClientRect();
        return ['.calendar-compact-time', '.schedule-title-primary', '.calendar-color-dot'].map(selector => {
          const item = node.querySelector<HTMLElement>(selector)!;
          const { left, right, top, bottom, width, height } = item.getBoundingClientRect();
          return { selector, width, height, fits: item.scrollWidth <= item.clientWidth && left >= box.left
            && right <= box.right && top >= box.top && bottom <= box.bottom };
        });
      });
      console.log('title fit', mode, width, JSON.stringify(parts));
      if (width === 390) {
        await diagnosticScreenshot(page, { path: test.info().outputPath('title-' + mode + '.png'), animations: 'disabled' });
      }
      expect.soft(parts.filter(part => !part.fits || !part.width || !part.height), String(width)).toEqual([]);
    }
  });
}
