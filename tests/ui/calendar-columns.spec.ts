import { expect, test } from '@playwright/test';
import { base, day, entry, list, setup } from './calendar-fixture';
import { diagnosticScreenshot } from './visual-check';

test.use({ timezoneId: 'Asia/Shanghai', hasTouch: true });

for (const [name, time, size] of [['active', '08', 6], ['earlier', '08', 0], ['past', '18', 6]] as const) {
  test('day event keeps its own column when the conflict is ' + name, async ({ page, context }) => {
    await setup(context, page, 390);
    await context.addInitScript(value => localStorage.setItem('theme', value), name === 'active' ? 'dark' : 'light');
    await page.clock.setFixedTime(new Date(day + 'T' + time + ':00:00+08:00'));
    const event = { ...entry, start_time: day + 'T12:00:00' };
    const other = size ? Array.from({ length: size }, (_, index) => ({
      ...event, id: 'todo-' + index, title: '核对' + index, type: 'todo', end_time: null,
    })) : [{ ...entry, id: 'earlier', title: '到站接人', start_time: day + 'T11:30:00', end_time: day + 'T12:30:00' }];
    const writes: string[] = [];
    await page.route(list + '**', route => {
      if (route.request().method() !== 'GET') writes.push(route.request().method());
      return route.fulfill({ json: { schedules: [event, ...other], timezone: 'Asia/Shanghai' } });
    });
    await page.goto(base + '/schedule?date=' + day);
    await page.getByRole('radio', { name: '切换到日视图', exact: true }).click();
    const card = page.locator('.calendar-day-entry[data-schedule-id="book"]');
    await expect(card).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const banner = page.locator('.calendar-conflict-banner');
    if (name === 'past') await expect(banner).toHaveCount(0);
    else await expect(banner).toContainText((1 + other.length) + ' 个事项存在时间冲突');
    await expect(card.locator('[data-conflict-marker]')).toHaveCount(name === 'past' ? 0 : 1);
    await expect(card.getByRole('img', { name: '时间冲突' })).toHaveCount(name === 'past' ? 0 : 1);
    for (const width of [320, 374, 390, 444, 450, 768, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      await expect(page.locator('.schedule-left-rail')).toBeVisible({ visible: width >= 900 });
      await card.evaluate(node => node.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }));
      const result = await card.evaluate(node => {
        const title = node.querySelector<HTMLElement>('.schedule-title-primary')!;
        const clock = node.querySelector<HTMLElement>('.calendar-day-time');
        const marker = node.querySelector<HTMLElement>('[data-conflict-marker]');
        const box = node.getBoundingClientRect();
        const column = node.parentElement!;
        const style = getComputedStyle(column);
        const room = column.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
        const rendered = (text: HTMLElement | null) => {
          if (!text || !text.clientWidth || text.scrollWidth > text.clientWidth) return false;
          const r = text.getBoundingClientRect();
          return r.left >= box.left && r.right <= box.right && r.top >= box.top && r.bottom <= box.bottom
            && text.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
        };
        const mark = marker?.getBoundingClientRect();
        const markerFits = !mark || (mark.left >= box.left + parseFloat(getComputedStyle(node).borderLeftWidth)
          && mark.top >= box.top + parseFloat(getComputedStyle(node).borderTopWidth)
          && !!clock && mark.right <= clock.getBoundingClientRect().left && rendered(marker));
        return { width: box.width, room, title: rendered(title), time: rendered(clock), stamp: clock?.textContent, markerFits };
      });
      console.log('day column', name, width, JSON.stringify(result));
      const label = name + '-' + width;
      expect.soft(result.width, label).toBeGreaterThanOrEqual(result.room - 1);
      expect.soft(result, label).toMatchObject({ title: true, time: true, stamp: '12:00' });
      expect.soft(result.markerFits, label).toBe(true);
      if (size) {
        const toggle = page.locator('[data-schedule-id="todo-0"] .calendar-todo-toggle');
        const box = await toggle.boundingBox();
        expect.soft(box?.width, label).toBeGreaterThanOrEqual(44);
        expect.soft(box?.height, label).toBeGreaterThanOrEqual(44);
      }
      if (width === 390 || width === 1440) {
        await diagnosticScreenshot(page, { path: test.info().outputPath('column-' + name + '-' + width + '.png'), animations: 'disabled' });
      }
      if (width === 1440) await expect.soft(card.getByRole('button', { name: /^编辑日程/ })).toBeVisible({ timeout: 1000 });
    }
    await card.press('Enter');
    await expect(page.getByRole('dialog', { name: event.title, exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(card).toBeFocused();
    expect(writes).toEqual([]);
  });
}

test.describe('day todo pointer and keyboard', () => {
  test.use({ hasTouch: false });
  test('completion has a local hover response and visible keyboard focus', async ({ page, context }) => {
    await setup(context, page, 1440);
    await page.clock.setFixedTime(new Date(day + 'T08:00:00+08:00'));
    const task = { ...entry, id: 'pack', type: 'todo', title: '整理书包', end_time: null };
    await page.route(list, route => route.fulfill({ json: { schedules: [task, entry], timezone: 'Asia/Shanghai' } }));
    await page.goto(base + '/schedule?date=' + day);
    await page.getByRole('radio', { name: '切换到日视图', exact: true }).click();
    const card = page.locator('[data-schedule-id="pack"]');
    const toggle = card.getByRole('button', { name: /标记待办已完成/ });
    await card.locator('.schedule-title-primary').hover();
    const rest = await toggle.evaluate(el => getComputedStyle(el).backgroundColor);
    await toggle.hover();
    await expect.soft(toggle).not.toHaveCSS('background-color', rest, { timeout: 1200 });
    await card.focus();
    await page.keyboard.press('Tab');
    await expect(toggle).toBeFocused();
    await expect(toggle).toHaveCSS('outline-style', 'solid');
  });
});
