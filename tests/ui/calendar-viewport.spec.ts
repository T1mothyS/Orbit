import { test, expect, type Page, type Locator } from '@playwright/test';
import { base, day, entry, list, setup } from './calendar-fixture';
import { diagnosticScreenshot } from './visual-check';

test.use({ timezoneId: 'Asia/Shanghai' });

function item(page: Page, id: string) {
  return page.locator(`[data-schedule-id="${id}"]`);
}
async function measure(card: Locator) {
  return card.evaluate(node => {
    const box = node.getBoundingClientRect();
    const x = (box.left + box.right) / 2;
    const y = (box.top + box.bottom) / 2;
    const hit = document.elementFromPoint(x, y);
    const vertical: [string, number, number, number][] = [];
    for (let parent = node.parentElement; parent; parent = parent.parentElement) {
      const style = getComputedStyle(parent);
      if (style.overflowY !== 'visible' && parent.scrollHeight > parent.clientHeight) {
        vertical.push([style.overflowY, parent.clientHeight, parent.scrollHeight, parent.scrollTop]);
      }
    }
    const panel = document.querySelector('.calendar-content-viewport')!;
    return {
      height: box.height, width: box.width, frame: panel.clientHeight,
      hit: !!hit && node.contains(hit), vertical,
      clipped: vertical.some(([style, , , top]) => (style === 'hidden' || style === 'clip') && top > 1),
    };
  });
}

for (const mode of ['日', '周']) {
  for (const crowded of [false, true]) {
    test(`${mode} calendar keeps a usable timeline with ${crowded ? 'many' : 'two'} all-day items`, async ({ context, page }) => {
      await setup(context, page, 390);
      if (crowded) await context.addInitScript(() => localStorage.setItem('theme', 'dark'));
      await page.clock.setFixedTime(new Date(day + 'T11:00:00+08:00'));
      const banners = Array.from({ length: crowded ? 24 : 2 }, (_, i) => ({
        ...entry, id: 'all-' + i, title: '日程表里的全天活动 ' + (i + 1), all_day: true,
        start_time: day + 'T00:00:00', end_time: null, reminders: [],
      }));
      const timed = { ...entry, title: '下午交换藏书', start_time: day + 'T15:00:00', end_time: day + 'T16:00:00' };
      const todo = { ...entry, id: 'pencil', type: 'todo', title: '带上笔记本', start_time: day + 'T10:30:00', end_time: null };
      await page.route(list, route => route.fulfill({ json: { schedules: [...banners, todo, timed], timezone: 'Asia/Shanghai' } }));
      await page.goto(base + '/schedule?date=' + day);
      const selected = page.getByRole('radio', { name: `切换到${mode}视图`, exact: true });
      await selected.click();
      await expect(item(page, timed.id)).toHaveCount(1);
      await page.evaluate(() => document.fonts.ready);
      for (const [width, height] of [[390, 844], [568, 320], [667, 320], [844, 390], [320, 568], [768, 600], [1440, 900]]) {
        await page.setViewportSize({ width, height });
        if (height === 320) {
          const toolbar = page.locator('.calendar-toolbar');
          const missed = await toolbar.locator('button:visible').evaluateAll(buttons => buttons.filter(node => {
            const rect = node.getBoundingClientRect();
            return rect.width < 44 || rect.height < 44 || [rect.left + 2, rect.right - 2].some(x =>
              !node.contains(document.elementFromPoint(x, rect.top + rect.height / 2)));
          }).map(node => node.getAttribute('aria-label')));
          expect.soft(missed, 'toolbar ' + width).toEqual([]);
        }
        for (const id of ['all-0', banners.at(-1)!.id, todo.id, timed.id]) {
          const card = item(page, id);
          await card.evaluate(node => node.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' }));
          const result = await measure(card);
          const label = [mode, crowded, width, height, id].join('-');
          console.log('calendar reachable', label, JSON.stringify(result));
          expect.soft(result.frame, label).toBeGreaterThanOrEqual(44);
          if (id === timed.id) {
            const height = await card.evaluate(node => node.closest('.calendar-time-grid')!.clientHeight);
            expect.soft(height, label).toBeGreaterThanOrEqual(44);
          }
          expect.soft(result.hit, label).toBeTruthy();
          expect.soft(result.clipped, label).toBeFalsy();
          expect.soft(await selected.evaluate(node => node.getBoundingClientRect().top), label).toBeGreaterThanOrEqual(0);
          expect.soft(await page.evaluate(() => document.documentElement.scrollWidth), label).toBeLessThanOrEqual(width);
          if (id === timed.id && (width === 667 || width === 390 || width === 844)) {
            await diagnosticScreenshot(page, { path: test.info().outputPath(`grid-${label}.png`), animations: 'disabled' });
          }
        }
      }

      await page.setViewportSize({ width: 844, height: 390 });
      const card = item(page, timed.id);
      await card.click({ timeout: 4_000 });
      const detail = page.getByRole('dialog', { name: timed.title, exact: true });
      await expect(detail).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(detail).toHaveCount(0);
      await expect(card).toBeFocused();
      await expect.poll(async () => (await measure(card)).hit).toBe(true);
      await expect(selected).toBeChecked();
    });
  }
}

test('a short week accepts wheel input from the header to a timed event and back', async ({ context, page }) => {
  await setup(context, page, 667);
  await page.setViewportSize({ width: 667, height: 320 });
  await page.clock.setFixedTime(new Date(day + 'T11:00:00+08:00'));
  const banners = ['活动', '阅读'].map((title, i) => ({
    ...entry, id: 'all-' + i, title, all_day: true, start_time: day, end_time: null, reminders: [],
  }));
  await page.route(list, route => route.fulfill({ json: { schedules: [...banners, entry], timezone: 'Asia/Shanghai' } }));
  await page.goto(base + '/schedule?date=' + day);
  const selected = page.getByRole('radio', { name: '切换到周视图', exact: true });
  await selected.click();
  const frame = page.locator('.calendar-content-week');
  const grid = frame.locator('.calendar-time-grid');
  const card = item(page, entry.id);
  await expect(grid).toBeAttached();
  const bounds = await frame.boundingBox();
  if (!bounds) throw new Error('Missing calendar viewport');
  await page.mouse.move(bounds.x + 16, bounds.y + 12);
  const nearTop = (node: Element) => node.scrollTop;
  const atEnd = (node: Element) => node.scrollHeight - node.clientHeight - node.scrollTop;
  expect(await frame.evaluate(nearTop)).toBe(0);
  expect(await frame.evaluate(atEnd)).toBeGreaterThan(44);
  await page.mouse.wheel(0, 400);
  await expect.poll(() => frame.evaluate(atEnd)).toBeLessThanOrEqual(1);
  await page.mouse.move(bounds.x + 80, bounds.y + bounds.height / 2);
  const delta = await card.evaluate(node => {
    const r = node.getBoundingClientRect();
    const hours = node.closest('.calendar-time-grid')!.getBoundingClientRect();
    return r.top + r.height / 2 - hours.top - hours.height / 2;
  });
  await page.mouse.wheel(0, Math.round(delta));
  await expect.poll(async () => (await measure(card)).hit).toBe(true);
  expect(await grid.evaluate(nearTop)).toBeGreaterThan(0);
  await page.mouse.wheel(0, -2000);
  await expect.poll(() => grid.evaluate(nearTop)).toBe(0);
  await page.mouse.wheel(0, -500);
  await expect.poll(() => frame.evaluate(nearTop)).toBe(0);
  await expect(selected).toBeChecked();
  await expect(frame.getByRole('button', { name: /查看 .*周日/ })).toBeInViewport({ ratio: 1 });
});
