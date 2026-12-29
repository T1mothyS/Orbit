import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { base, day, entry, list, setup } from './calendar-fixture';
import { diagnosticScreenshot } from './visual-check';

test.use({ timezoneId: 'Asia/Shanghai', hasTouch: true });
const timed = { ...entry, type: 'todo', id: 'bag', title: '整理书包', start_time: day + 'T10:30:00', end_time: null };
const all = { ...timed, all_day: true, id: 'return', title: '归还图书', start_time: day };
const long = { ...timed, id: 'other', title: '确认明天的材料和出发时间'.repeat(6), start_time: '2030-11-02T10:30:00' };

async function open(context: BrowserContext, page: Page, view: string, theme: string, conflict = false) {
  await setup(context, page, 390);
  await page.clock.setFixedTime(new Date(day + 'T08:00:00+08:00'));
  await context.addInitScript(value => localStorage.setItem('theme', value), theme);
  const schedules: (typeof entry | typeof timed | typeof all)[] = [timed, all, long];
  if (conflict) schedules.push({ ...entry, start_time: day + 'T10:15:00', end_time: day + 'T11:00:00' });
  await page.route(list, route => route.fulfill({ json: { schedules, timezone: 'Asia/Shanghai' } }));
  await page.goto(base + '/schedule?date=' + day);
  await page.getByRole('radio', { name: '切换到' + view + '视图', exact: true }).click();
  const frame = page.locator('.calendar-content-viewport');
  const card = (id: string) => frame.locator(`[data-schedule-id="${id}"]`);
  await expect(card(timed.id)).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  return { frame, card };
}

for (const view of ['周', '月']) {
  for (const theme of ['light', 'dark']) {
    test(view + ' todo details and completion have separate touch areas in ' + theme, async ({ context, page }) => {
      const { frame, card } = await open(context, page, view, theme);
      for (const [width, height] of [
        [390, 844], [320, 568], [430, 932], [641, 640], [768, 1024], [844, 390], [900, 768], [1440, 900],
      ]) {
        await page.setViewportSize({ width, height });
        await expect(page.locator('.schedule-left-rail')).toBeVisible({ visible: width >= 900 });
        for (const item of [timed, all, long]) {
          const target = card(item.id);
          const date = item === long ? '02' : '03';
          const dayButton = frame.getByRole('button', { name: new RegExp('^查看 2030/11/' + date + ' ') });
          await target.evaluate(node => node.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }));
          await expect(target).toBeInViewport({ ratio: 1 });
          const dateBox = await dayButton.boundingBox();
          if (!dateBox) throw new Error('Missing day');
          const metrics = await target.evaluate((node, box) => {
            const button = node.querySelector('button')!;
            const title = node.querySelector<HTMLElement>('.schedule-title-primary')!;
            const time = node.querySelector<HTMLElement>('.calendar-compact-time');
            const b = button.getBoundingClientRect();
            const c = node.getBoundingClientRect();
            const t = title.getBoundingClientRect();
            const x = t.left + t.width / 2;
            const y = c.bottom - 23;
            const separate = c.height >= 44 && t.width >= 44 && x - 22 >= c.left && x + 22 <= c.right
              && (x - 22 >= b.right || c.bottom - 44 >= b.bottom);
            const edges = (x: number, y: number, accepts: (target: Element | null) => boolean) =>
              [-20, 20].every(dx => [-20, 20].every(dy => accepts(document.elementFromPoint(x + dx, y + dy))));
            const complete = edges(b.left + b.width / 2, b.top + b.height / 2, el => button.contains(el));
            const details = edges(x, y, el => node.contains(el) && !button.contains(el));
            return {
              complete, details, separate, width: b.width, height: b.height,
              aligned: c.left >= box.x - 4.5 && c.right <= box.x + box.width + 4.5,
              fullTitle: title.scrollWidth <= title.clientWidth && t.width > 0,
              time: !time || time.scrollWidth <= time.clientWidth,
              inside: b.left >= c.left && b.right <= c.right && t.left >= c.left && t.right <= c.right,
            };
          }, dateBox);
          const label = [view, theme, width, item.id].join('-');
          console.log('todo fit', label, JSON.stringify(metrics));
          expect.soft(metrics, label).toMatchObject({ complete: true, details: true, separate: true, aligned: true, time: true, inside: true });
          expect.soft(metrics.width, label).toBeGreaterThanOrEqual(44);
          expect.soft(metrics.height, label).toBeGreaterThanOrEqual(44);
          if (item !== long) expect.soft(metrics.fullTitle, label).toBe(true);
          await expect(target).toHaveAccessibleName(new RegExp(item.title));
          if (width === 390 && item === timed) {
            await diagnosticScreenshot(page, { path: test.info().outputPath('todo-' + view + '-' + theme + '.png'), animations: 'disabled' });
          }
        }
      }
    });
  }

  for (const item of [timed, all]) {
    test(view + ' touch on details never toggles ' + item.id + ' and one tap on completion does', async ({ context, page }) => {
      const writes: unknown[] = [];
      await page.route(list + '/' + item.id + '/toggle', route => {
        writes.push(route.request().postDataJSON());
        return route.fulfill({ json: { schedule: { ...item, is_completed: true } } });
      });
      const { card } = await open(context, page, view, 'light');
      const target = card(item.id);
      await target.locator('.schedule-title-primary').tap({ timeout: 3000 });
      const detail = page.getByRole('dialog', { name: item.title, exact: true });
      await expect(detail).toBeVisible();
      expect(writes).toEqual([]);
      await page.keyboard.press('Escape');
      await expect(detail).toHaveCount(0);
      await target.getByRole('button', { name: /标记完成/ }).tap();
      await expect(target).toHaveCount(0);
      await expect(page.getByRole('dialog')).toHaveCount(0);
      expect(writes).toEqual([{ completed: true }]);
    });
  }
}

for (const scale of [2, 3]) {
  test.describe('selected month cell at device scale ' + scale, () => {
    test.use({ deviceScaleFactor: scale });
    test('keeps the short all-day and timed titles visible', async ({ context, page }) => {
      const { card } = await open(context, page, '月', scale === 2 ? 'light' : 'dark');
      expect(await page.evaluate(() => devicePixelRatio)).toBe(scale);
      for (const width of [320, 390]) {
        await page.setViewportSize({ width, height: 844 });
        for (const item of [all, timed]) {
          const title = card(item.id).locator('.schedule-title-primary');
          await expect(title).toHaveText(item.title);
          await title.scrollIntoViewIfNeeded();
          const box = await title.evaluate(node => {
            const range = document.createRange();
            range.selectNodeContents(node);
            return { text: range.getBoundingClientRect().width, room: node.getBoundingClientRect().width };
          });
          console.log('todo text', scale, width, item.id, box);
          expect.soft(box.text, item.title).toBeLessThanOrEqual(box.room);
        }
      }
    });
  });
}

test.describe('completion affordance', () => {
  test.use({ hasTouch: false });
  for (const view of ['周', '月']) {
    test(view + ' completion has independent hover and focus with the conflict visible', async ({ context, page }) => {
      const { card } = await open(context, page, view, view === '周' ? 'light' : 'dark', true);
      await page.setViewportSize({ width: 1440, height: 900 });
      await expect(card(timed.id).locator('.schedule-conflict-dot')).toBeVisible();
      for (const item of [timed, all]) {
        const target = card(item.id);
        const toggle = target.getByRole('button', { name: /标记完成/ });
        await target.locator('.schedule-title-primary').hover();
        const rest = await toggle.evaluate(el => getComputedStyle(el).backgroundColor);
        await toggle.hover();
        await expect.soft(toggle).not.toHaveCSS('background-color', rest, { timeout: 1200 });
        await target.focus();
        await page.keyboard.press('Tab');
        await expect(toggle).toBeFocused();
        await expect(toggle).toHaveCSS('outline-style', 'solid');
      }
    });
  }
});
