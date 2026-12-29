import { expect, test, type Page } from '@playwright/test';
import { base, day, entry, list, setup } from './calendar-fixture';
import { calendarContrast } from './calendar-contrast';
import { diagnosticScreenshot } from './visual-check';

test.use({ timezoneId: 'Asia/Shanghai', hasTouch: true });
const later = { ...entry, id: 'return', title: '归还藏书', start_time: day + 'T12:30:00' };
const schedules = [entry, later];

async function open(page: Page, view: string, theme: string) {
  await setup(page.context(), page, 390);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.clock.setFixedTime(new Date(day + 'T11:30:00+08:00'));
  await page.context().addInitScript(value => localStorage.setItem('theme', value), theme);
  await page.route(list, route => route.fulfill({ json: { schedules, timezone: 'Asia/Shanghai' } }));
  await page.goto(base + '/schedule?date=' + day);
  const active = page.getByRole('radio', { name: '切换到' + view + '视图', exact: true });
  await active.click();
  await expect(page.locator('.calendar-conflict-banner')).toContainText('2 个事项存在时间冲突');
  await page.evaluate(() => document.fonts.ready);
  return active;
}

for (const view of ['周', '月']) {
  for (const theme of ['light', 'dark']) {
    test(view + ' timed events keep a full touch area and conflict mark in ' + theme, async ({ page }) => {
      await open(page, view, theme);
      const panel = page.locator('.calendar-content-viewport');
      await expect(panel.locator('.schedule-conflict-overlay')).toHaveCount(2);
      await expect.soft(panel.getByRole('img', { name: '时间冲突', exact: true })).toHaveCount(2, { timeout: 1800 });
      const contrast = await calendarContrast(panel, ['.schedule-conflict-overlay']);
      console.log('conflict contrast', view, theme, JSON.stringify(contrast));
      expect.soft(contrast[0].ratio).toBeGreaterThanOrEqual(4.5);
      for (const width of [320, 390, 641, 768, 900, 1280, 1440, 1556, 1557, 1920]) {
        await page.setViewportSize({ width, height: 810 });
        await expect(page.locator('.schedule-left-rail')).toBeVisible({ visible: width >= 900 });
        for (const item of schedules) {
          const card = page.locator('.calendar-content-viewport [data-schedule-id="' + item.id + '"]');
          await card.evaluate(node => node.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }));
          await expect(card).toBeInViewport({ ratio: 1 });
          const label = view + ' / ' + width + ' / ' + item.id;
          const measurements = await card.evaluate(node => {
            const box = node.getBoundingClientRect();
            const x = box.left + box.width / 2, y = box.top + box.height / 2;
            const hit = [-20, 20].every(dx => [-20, 20].every(dy => node.contains(document.elementFromPoint(x + dx, y + dy))));
            const parts = ['.calendar-compact-time', '.schedule-title-primary', '.calendar-category-marker', '.schedule-conflict-overlay']
              .map(selector => node.querySelector<HTMLElement>(selector));
            const fits = parts.every(part => {
              if (!part || part.clientWidth < part.scrollWidth) return false;
              const b = part.getBoundingClientRect();
              return b.width > 0 && b.height > 0 && b.left >= box.left && b.right <= box.right && b.top >= box.top && b.bottom <= box.bottom;
            });
            const mark = parts.at(-1)?.getBoundingClientRect();
            const separate = !!mark && parts.slice(0, -1).every(part => {
              const rect = part!.getBoundingClientRect();
              return rect.bottom <= mark.top || rect.top >= mark.bottom || rect.right <= mark.left || rect.left >= mark.right;
            });
            return { width: box.width, height: box.height, hit, fits, separate };
          });
          console.log('timed targets', label, theme, JSON.stringify(measurements));
          expect.soft(measurements.width, label).toBeGreaterThanOrEqual(44);
          expect.soft(measurements.height, label).toBeGreaterThanOrEqual(44);
          expect.soft(measurements, label).toMatchObject({ hit: true, fits: true, separate: true });
        }
        if (width === 390 || width === 1440 || width === 1557) {
          await diagnosticScreenshot(page, { path: test.info().outputPath('timed-' + view + '-' + width + '-' + theme + '.png'), animations: 'disabled' });
        }
      }
    });
  }

  test(view + ' edge taps open the right event even when another starts in the same hour', async ({ page }) => {
    const active = await open(page, view, 'dark');
    for (const item of schedules) {
      const card = page.locator('.calendar-content-viewport [data-schedule-id="' + item.id + '"]');
      await card.evaluate(node => node.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }));
      const box = await card.boundingBox();
      if (!box) throw Error('No timed card');
      const sign = item === entry ? 1 : -1;
      await page.touchscreen.tap(box.x + box.width / 2 + sign * 20, box.y + box.height / 2 + sign * 20);
      const detail = page.getByRole('dialog', { name: item.title, exact: true });
      await expect(detail).toBeVisible({ timeout: 2200 });
      await page.keyboard.press('Escape');
      await expect(detail).toHaveCount(0);
      await expect(active).toBeChecked();
      await expect(card).toBeFocused();
    }
  });
}
