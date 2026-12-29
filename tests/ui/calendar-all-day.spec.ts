import { expect, test, type Page } from '@playwright/test';
import { calendarContrast } from './calendar-contrast';
import { base, day, entry, list, setup } from './calendar-fixture';
import { diagnosticScreenshot } from './visual-check';

test.use({ timezoneId: 'Asia/Shanghai', hasTouch: true });
const event = { ...entry, all_day: true, start_time: day, end_time: null, reminders: [] as string[], location: '市民图书馆南门' };
const todo = { ...event, type: 'todo', id: 'paper', title: '交回材料', location: '二楼服务台'.repeat(16) };
const find = (page: Page, id: string) => page.locator('.calendar-content-viewport [data-schedule-id="' + id + '"]');

async function open(page: Page, view: string, theme: string) {
  await setup(page.context(), page, 390);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.clock.setFixedTime(new Date(day + 'T10:00:00+08:00'));
  await page.context().addInitScript(value => localStorage.setItem('theme', value), theme);
  await page.route(list, route => route.fulfill({ json: { schedules: [event, todo], timezone: 'Asia/Shanghai' } }));
  await page.goto(base + '/schedule?date=' + day);
  const active = page.getByRole('radio', { name: '切换到' + view + '视图', exact: true });
  await active.click();
  await expect(find(page, event.id)).toHaveCount(1);
  await expect(find(page, todo.id)).toHaveCount(1);
  await page.evaluate(() => document.fonts.ready);
  return active;
}

for (const view of ['日', '周', '月']) {
  for (const theme of ['light', 'dark']) {
    test(view + ' all-day entries preserve distinct touch targets and short titles in ' + theme, async ({ page }) => {
      await open(page, view, theme);
      for (const width of [320, 390, 641, 768, 848, 899, 900, 1280, 1440]) {
        await page.setViewportSize({ width, height: 810 });
        await expect(page.locator('.schedule-left-rail')).toBeVisible({ visible: width >= 900 });
        for (const item of [event, todo]) {
          const card = find(page, item.id);
          await card.evaluate(node => node.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }));
          await expect(card).toBeInViewport({ ratio: 1 });
          await expect(card).toHaveAccessibleName('查看详情 ' + day + ' 全天 ' + item.title);
          const measure = await card.evaluate(node => {
            const box = node.getBoundingClientRect();
            const title = node.querySelector<HTMLElement>('.schedule-title-primary')!;
            const r = title.getBoundingClientRect();
            const btn = node.querySelector('button');
            const complete = btn?.getBoundingClientRect();
            const edges = (x: number, y: number, accepts: (hit: Element | null) => boolean) =>
              [-20, 20].every(dx => [-20, 20].every(dy => accepts(document.elementFromPoint(x + dx, y + dy))));
            const x = Math.max(box.left + 22, Math.min(box.right - 22, r.left + r.width / 2));
            const y = Math.max(box.top + 22, Math.min(box.bottom - 22, r.top + r.height / 2));
            const details = box.height >= 44 && box.width >= 44 && edges(x, y, el => node.contains(el) && !btn?.contains(el));
            const separate = !complete || x - 22 >= complete.right || y - 22 >= complete.bottom;
            const toggle = !!complete && complete.width >= 44 && complete.height >= 44 &&
              edges(complete.left + complete.width / 2, complete.top + complete.height / 2, el => !!btn?.contains(el));
            return { details, toggle, separate, title: title.scrollWidth <= title.clientWidth && r.width > 0,
              clipped: r.left < box.left || r.right > box.right, height: box.height, button: complete?.width };
          });
          const label = view + ' ' + width + ' ' + item.id;
          console.log('all day', label, theme, JSON.stringify(measure));
          expect.soft(measure, label).toMatchObject({ details: true, toggle: item === todo, separate: true, title: true, clipped: false });
          if ((width === 390 || width === 1440) && item === todo) {
            await diagnosticScreenshot(page, { path: test.info().outputPath('all-' + view + '-' + width + '-' + theme + '.png'), animations: 'disabled' });
          }
        }
      }
      const labels = [event, todo].map(item => '[data-schedule-id="' + item.id + '"] .schedule-title-primary');
      if (view === '日') {
        await expect(find(page, event.id)).toContainText(event.location);
        await expect(find(page, todo.id)).toContainText(todo.location);
        labels.push('[data-schedule-id="book"] .calendar-all-location');
      }
      const samples = await calendarContrast(page.locator('.calendar-content-viewport'), labels);
      console.log('all day contrast', view, theme, JSON.stringify(samples));
      expect(samples.filter(s => s.ratio < 4.5)).toEqual([]);
    });
  }
}

test('touching a day note and a completion edge acts on separate controls', async ({ page }) => {
  const writes: unknown[] = [];
  await page.route(list + '/' + todo.id + '/toggle', async route => {
    writes.push(route.request().postDataJSON());
    await route.fulfill({ json: { schedule: { ...todo, is_completed: writes.length === 1 } } });
  });
  const active = await open(page, '日', 'dark');
  const row = find(page, todo.id);
  await row.locator('.schedule-title-primary').tap();
  const dialog = page.getByRole('dialog', { name: todo.title, exact: true });
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(row).toBeFocused();
  expect(writes).toEqual([]);
  const button = row.getByRole('button', { name: '标记完成 ' + day + ' 全天 ' + todo.title, exact: true });
  await expect(button).toBeInViewport({ ratio: 1 });
  const box = await button.boundingBox();
  if (!box) throw Error('Missing all-day completion');
  await page.touchscreen.tap(box.x + box.width / 2 + 20, box.y + box.height / 2 - 20);
  // The day retains completed items so the user can undo directly on the same row.
  await expect(button).toHaveCount(0);
  await expect(row).toHaveAttribute('data-completed', 'true');
  const undo = row.getByRole('button', { name: '取消完成 ' + day + ' 全天 ' + todo.title, exact: true });
  await expect(undo).toBeVisible();
  await expect(row.locator('.schedule-title-primary')).toHaveCSS('text-decoration-line', 'line-through');
  await expect(active).toBeChecked();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(writes).toEqual([{ completed: true }]);
  await undo.tap();
  await expect(undo).toHaveCount(0);
  await expect(button).toBeVisible();
  await expect(row.locator('.schedule-title-primary')).toHaveCSS('text-decoration-line', 'none');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(writes).toEqual([{ completed: true }, { completed: false }]);
});
