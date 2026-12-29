import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { calendarContrast } from './calendar-contrast';
import { base, day, entry, list, setup } from './calendar-fixture';
import { diagnosticScreenshot } from './visual-check';

test.use({ timezoneId: 'Asia/Shanghai' });
const schedules = ['event', 'event', 'event', 'todo', 'todo'].map((type, i) => ({
  ...entry, id: 'label-' + i, type, title: ['看书', '散步', '练习', '买票', '还书'][i],
  start_time: day + 'T12:0' + i + ':00', end_time: type === 'event' ? day + 'T12:45:00' : null,
}));

async function open(context: BrowserContext, page: Page, width: number, view: string, theme: string) {
  await setup(context, page, width);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.clock.setFixedTime(new Date(day + 'T11:20:00+08:00'));
  await context.addInitScript(value => localStorage.setItem('theme', value), theme);
  await page.route(list, route => route.fulfill({ json: { schedules, timezone: 'Asia/Shanghai' } }));
  await page.goto(base + '/schedule?date=' + day);
  const active = page.getByRole('radio', { name: '切换到' + view + '视图', exact: true });
  await active.click();
  await expect(page.locator('.calendar-conflict-banner')).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  return active;
}

for (const theme of ['light', 'dark']) {
  for (const view of ['日', '周', '月']) {
    test(view + ' calendar labels use readable colours in ' + theme, async ({ context, page }) => {
      await open(context, page, 1440, view, theme);
      const panel = page.locator('.calendar-content-viewport');
      const labels: string[] = [];
      if (view === '月') {
        const date = '.calendar-month-cell[data-selected]';
        const moreTasks = date + ' [data-calendar-todo] + div';
        const moreEvents = date + ' > div:last-child > div:last-child';
        await expect(panel.locator(moreTasks)).toHaveText('+1个待办');
        await expect(panel.locator(moreEvents)).toHaveText('+1 项');
        labels.push(moreTasks, moreEvents);
        await panel.locator(moreTasks).scrollIntoViewIfNeeded();
      } else {
        const hours = Array.from({ length: 24 }, (_, hour) => String(hour).padStart(2, '0') + ':00');
        const row = '.calendar-time-grid > .relative > div';
        await expect(panel.locator(row + ' > div:first-child')).toHaveText(hours);
        for (const index of [1, 13, 24]) labels.push(row + ':nth-child(' + index + ') > div:first-child');
        if (view === '周') {
          const tasks = '.calendar-week-view > div:has(+ .calendar-time-grid) > div:first-child';
          await expect(panel.locator(tasks)).toHaveText('待办');
          labels.push(tasks);
        }
        await panel.locator(labels[1]).scrollIntoViewIfNeeded();
      }
      const samples = await calendarContrast(panel, labels);
      console.log('calendar labels', view, theme, JSON.stringify(samples));
      await diagnosticScreenshot(page, { path: test.info().outputPath('axis-' + view + '-' + theme + '.png'), animations: 'disabled' });
      expect(samples.filter(item => item.ratio < 4.5)).toEqual([]);
    });
  }
}

for (const [width, view] of [[320, '日'], [390, '周'], [1440, '月']] as const) {
  test('dismissing the conflict notice returns to the current view at ' + width, async ({ context, page }) => {
    const active = await open(context, page, width, view, width < 390 ? 'dark' : 'light');
    const dismiss = page.getByRole('button', { name: '关闭冲突提醒', exact: true });
    await expect(dismiss).toBeInViewport({ ratio: 1 });
    const target = await dismiss.evaluate(node => {
      const { left, top, height, width } = node.getBoundingClientRect();
      return {
        width, height,
        hit: [-20, 20].every(x => [-20, 20].every(y =>
          node.contains(document.elementFromPoint(left + width / 2 + x, top + height / 2 + y)))),
      };
    });
    console.log('dismiss target', width, target);
    expect.soft(target.width).toBeGreaterThanOrEqual(44);
    expect.soft(target.height).toBeGreaterThanOrEqual(44);
    expect.soft(target.hit).toBe(true);
    await dismiss.press('Enter');
    await expect(dismiss).toHaveCount(0);
    await expect(active).toBeChecked();
    await expect(active).toBeFocused({ timeout: 1200 });
  });
}

test.describe('touching the conflict notice', () => {
  test.use({ hasTouch: true });
  for (const [width, view, side] of [[320, '日', -1], [390, '周', 1]] as const) {
    test('the summary is inert and the close button responds near its edge at ' + width, async ({ context, page }) => {
      const active = await open(context, page, width, view, width === 320 ? 'dark' : 'light');
      const dismiss = page.getByRole('button', { name: '关闭冲突提醒', exact: true });
      await page.locator('.calendar-conflict-summary').tap();
      await expect(dismiss).toBeInViewport({ ratio: 1 });
      const box = await dismiss.boundingBox();
      if (!box) throw Error('Missing dismiss button');
      await page.touchscreen.tap(box.x + box.width / 2 + side * 20, box.y + box.height / 2 + side * 20);
      await expect(dismiss).toHaveCount(0);
      await expect(active).toBeChecked();
      await expect(active).toBeFocused();
      await expect(page.getByRole('dialog')).toHaveCount(0);
    });
  }
});

test('a previous-day overlap expires without resizing the current event or reloading', async ({ context, page }) => {
  await setup(context, page, 390);
  const instant = new Date(day + 'T00:01:30+08:00');
  await page.clock.install({ time: new Date(instant.getTime() - 30_000) });
  await page.clock.pauseAt(instant);
  const items = [
    { ...entry, id: 'late', start_time: '2030-11-02T23:50:00', end_time: day + 'T00:02:00' },
    { ...entry, id: 'early', start_time: day + 'T00:01:00', end_time: day + 'T00:35:00' },
  ];
  let reads = 0;
  await page.route(list, route => {
    reads++;
    return route.fulfill({ json: { schedules: items, timezone: 'Asia/Shanghai' } });
  });
  await page.goto(base + '/schedule?date=' + day);
  const active = page.getByRole('radio', { name: '切换到日视图', exact: true });
  await active.click();
  const banner = page.locator('.calendar-conflict-banner');
  const current = page.locator('.calendar-day-entry[data-schedule-id="early"]');
  const marker = current.getByRole('img', { name: '时间冲突' });
  await expect(banner).toContainText('2 个事项存在时间冲突');
  await expect(marker).toBeVisible();
  await expect(page.locator('.calendar-day-entry[data-schedule-id="late"]')).toHaveCount(0);
  const width = () => current.evaluate(node => node.getBoundingClientRect().width);
  const before = await width();
  expect(before).toBeGreaterThan(0);
  await page.clock.runFor(29_900);
  await expect(marker).toBeVisible();
  await page.clock.runFor(200);
  await expect(marker).toHaveCount(0);
  await expect(banner).toHaveCount(0);
  await expect(current).toBeVisible();
  expect(await width()).toBe(before);
  await expect(active).toBeFocused();
  expect(reads).toBe(1);
});
