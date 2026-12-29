import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { base, day, entry, list, setup } from './calendar-fixture';
import { diagnosticScreenshot } from './visual-check';

test.use({ timezoneId: 'Asia/Shanghai' });
const schedules = [
  { ...entry, id: 'book', title: '交换藏书' },
  { ...entry, id: 'book-todo', title: '整理书桌', type: 'todo', start_time: day + 'T10:30:00', end_time: null },
  { ...entry, id: 'all-book', title: '读书日', all_day: true, start_time: day + 'T00:00:00', end_time: null, reminders: [] },
  { ...entry, id: 'all-todo', title: '今天还书', all_day: true, type: 'todo', start_time: day, end_time: null, reminders: [] },
];

async function open(context: BrowserContext, page: Page, view: string, width: number) {
  await setup(context, page, width);
  await page.clock.setFixedTime(new Date(day + 'T11:00:00+08:00'));
  await page.route(list, route => route.fulfill({ json: { schedules, timezone: 'Asia/Shanghai' } }));
  await page.goto(base + '/schedule?date=' + day);
  const selected = page.getByRole('radio', { name: `切换到${view}视图`, exact: true });
  await selected.click();
  await expect(selected).toBeChecked();
  return selected;
}

for (const view of ['日', '周', '月']) {
  for (const key of ['Enter', 'Space']) {
    test(`${view} opens each schedule with ${key} and returns to the same control`, async ({ context, page }) => {
      if (key === 'Space') await context.addInitScript(() => localStorage.setItem('theme', 'dark'));
      const selected = await open(context, page, view, key === 'Enter' ? 1440 : 390);
      await page.keyboard.press('Tab');
      for (const item of schedules) {
        const card = page.locator(`[data-schedule-id="${item.id}"]`);
        await expect(card).toHaveCount(1);
        await card.focus();
        await expect(card).toBeFocused();
        const time = item.all_day ? '全天' : item.type === 'todo' ? '10:30' : '12:00';
        const target = `${day} ${time} ${item.title}`;
        expect.soft(await card.getAttribute('aria-label')).toBe(`查看详情 ${target}`);
        expect.soft(await card.getAttribute('aria-keyshortcuts')).toBe('Enter Space');
        if (item.type === 'todo') {
          const action = view === '日' && !item.all_day ? '标记待办已完成' : '标记完成';
          expect.soft(await card.getByRole('button').first().getAttribute('aria-label')).toBe(`${action} ${target}`);
        }
        const style = await card.evaluate(node => {
          const css = getComputedStyle(node);
          return [css.outlineStyle, css.outlineWidth, css.outlineOffset];
        });
        expect.soft(style).toEqual(['solid', '2px', '2px']);
        if (item.id === 'all-todo') {
          await diagnosticScreenshot(page, { path: test.info().outputPath(`card-${view}-${key}.png`), animations: 'disabled' });
        }
        await page.keyboard.press(key);
        const detail = page.getByRole('dialog', { name: item.title, exact: true });
        await expect(detail).toBeVisible();
        await expect(card).toHaveAccessibleName(`查看详情 ${target}`);
        await page.keyboard.press('Escape');
        await expect(detail).toHaveCount(0);
        await expect(selected).toBeChecked();
        await expect(card).toBeFocused();
      }
    });
  }
}

test('opening a timed month item by pointer does not select its parent day', async ({ context, page }) => {
  const selected = await open(context, page, '月', 1440);
  const card = page.locator('[data-schedule-id="book"]');
  await card.click();
  const detail = page.getByRole('dialog', { name: entry.title, exact: true });
  await expect(detail).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(detail).toHaveCount(0);
  await expect(selected).toBeChecked();
  await expect(card).toBeFocused();
});

test('a month todo keeps the context menu and completion action independent', async ({ context, page }) => {
  const writes: unknown[] = [];
  await page.route(list + '/book-todo/toggle', route => {
    writes.push(route.request().postDataJSON());
    return route.fulfill({ json: { schedule: { ...schedules[1], is_completed: true } } });
  });
  const selected = await open(context, page, '月', 390);
  const card = page.locator('[data-schedule-id="book-todo"]');
  const complete = card.getByRole('button', { name: /标记完成/ });
  await complete.press('Shift+F10');
  const menu = page.getByRole('menu', { name: '整理书桌 的日程操作' });
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(complete).toBeFocused();
  await complete.press('Space');
  await expect(card).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(selected).toBeFocused();
  await expect(selected).toBeChecked();
  expect(writes).toEqual([{ completed: true }]);
});

test('day event actions identify their day, time and title without opening the card', async ({ context, page }) => {
  await open(context, page, '日', 1440);
  const event = page.locator('[data-schedule-id="book"]');
  await expect(event.getByRole('button', { name: `编辑日程 ${day} 12:00 交换藏书`, exact: true })).toHaveCount(1);
  await expect(event.getByRole('button', { name: `删除日程 ${day} 12:00 交换藏书`, exact: true })).toHaveCount(1);
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('repeating Enter on a card keeps details open until a new press', async ({ page, context }) => {
  await open(context, page, '日', 390);
  const card = page.locator('[data-schedule-id="book"]');
  const dialog = page.getByRole('dialog', { name: entry.title, exact: true });
  const close = dialog.getByRole('button', { name: '关闭事项详情' });
  await card.focus();
  try {
    await page.keyboard.down('Enter');
    await expect(close).toBeFocused();
    await page.keyboard.down('Enter');
    await expect(dialog).toBeVisible();
    await expect(close).toBeFocused();
  } finally {
    await page.keyboard.up('Enter');
  }
  await page.keyboard.press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(card).toBeFocused();
});

test('the outline stays inside the scrolling area at the edge of week view', async ({ page, context }) => {
  await open(context, page, '周', 390);
  const first = page.locator('[data-schedule-id="all-book"]');
  const next = page.locator('[data-schedule-id="all-todo"]');
  await page.keyboard.press('Tab');
  await first.focus();
  await page.keyboard.press('Tab');
  await expect(next).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(first).toBeFocused();
  for (const id of ['all-book', 'book-todo', 'book']) {
    const card = page.locator(`[data-schedule-id="${id}"]`);
    await card.focus();
    await expect(card).toHaveCSS('outline-offset', '2px');
    await diagnosticScreenshot(page, { path: test.info().outputPath(`week-edge-${id}.png`), animations: 'disabled' });
    const clips = await card.evaluate(node => {
      const box = node.getBoundingClientRect();
      const css = getComputedStyle(node);
      const ring = parseFloat(css.outlineWidth) + parseFloat(css.outlineOffset);
      const issues: string[] = [];
      for (let parent = node.parentElement; parent; parent = parent.parentElement) {
        const style = getComputedStyle(parent);
        const rect = parent.getBoundingClientRect();
        const x = rect.left + parent.clientLeft;
        const y = rect.top + parent.clientTop;
        const horizontal = Math.min(box.left - x, x + parent.clientWidth - box.right);
        const vertical = Math.min(box.top - y, y + parent.clientHeight - box.bottom);
        if (style.overflowX !== 'visible' && Math.round(horizontal) < ring) issues.push(parent.className + ' x ' + horizontal);
        if (style.overflowY !== 'visible' && Math.round(vertical) < ring) issues.push(parent.className + ' y ' + vertical);
      }
      return issues;
    });
    expect.soft(clips, id).toEqual([]);
  }
});
