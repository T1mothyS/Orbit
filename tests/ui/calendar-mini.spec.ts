import { calendarContrast } from './calendar-contrast';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { base, day, list, setup } from './calendar-fixture';
import { diagnosticScreenshot, waitForLayoutMotion } from './visual-check';

test.use({ timezoneId: 'Asia/Shanghai' });
async function openMini(page: Page, context: BrowserContext, width: number, theme: string, height?: number) {
  await setup(context, page, width);
  if (height) await page.setViewportSize({ width, height });
  await context.addInitScript(value => localStorage.setItem('theme', value), theme);
  await page.clock.setFixedTime(new Date('2030-11-03T01:00:00Z'));
  await page.route(list, route => route.fulfill({ json: { schedules: [] } }));
  await page.goto(base + '/schedule?date=2030-11-02');
  const mini = page.getByRole('region', { name: '迷你月历' });
  const rail = page.getByRole('button', { name: '打开日历侧栏' });
  if (width < 900) await rail.click();
  await expect(mini).toBeInViewport();
  await page.evaluate(() => document.fonts.ready);
  return mini;
}

for (const theme of ['light', 'dark']) {
  test('mini calendar contrast keeps adjacent, selected, today and lunar dates legible in ' + theme, async ({ context, page }) => {
    const mini = await openMini(page, context, 1440, theme);
    const selectors = ['.mini-month-weekdays span', ...['.outside', '.selected', '.today', ':not(.outside):not(.today):not(.selected)']
      .flatMap(state => ['span', 'small'].map(tag => '.mini-month-grid button' + state + ' ' + tag))];
    const colors = () => calendarContrast(mini, selectors);
    const cases = await colors();
    for (const state of ['.outside', '.selected']) {
      const button = '.mini-month-grid button' + state;
      await mini.locator(button).first().hover();
      cases.push(...await calendarContrast(mini, [button + ' span', button + ' small']));
    }
    await diagnosticScreenshot(page, { path: test.info().outputPath(`mini-1440-${theme}.png`), animations: 'disabled' });
    console.log('mini contrast', theme, JSON.stringify(cases));
    expect(cases.filter(item => item.ratio < 4.5)).toEqual([]);
  });
}

for (const width of [320, 390, 430, 768, 900, 1000, 1024, 1440]) {
  test('mini calendar has distinct date and month targets at ' + width, async ({ context, page }) => {
    const mini = await openMini(page, context, width, width === 390 || width >= 1000 ? 'dark' : 'light');
    const controls = mini.locator('button');
    await expect(controls).toHaveCount(44);
    await waitForLayoutMotion(page);
    const size = await controls.evaluateAll(buttons => buttons.map(node => {
      const { width, height } = node.getBoundingClientRect();
      return { width, height };
    }));
    const short = size.filter(box => box.width < 44 || box.height < 44);
    console.log('mini calendar dimensions', width, size[0], size[2], short.length);
    if (width === 320 || width === 900) {
      await diagnosticScreenshot(page, { path: test.info().outputPath(`mini-${width}.png`), animations: 'disabled' });
    }
    expect(short).toEqual([]);
    expect(await mini.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    for (const index of [0, 1, 2, 8, 37, 43]) {
      const button = controls.nth(index);
      await button.scrollIntoViewIfNeeded();
      await expect(button).toBeInViewport({ ratio: 1 });
      expect(await button.evaluate(node => {
        const box = node.getBoundingClientRect();
        const centerX = box.left + box.width / 2;
        const centerY = box.top + box.height / 2;
        return [[box.left + 2, centerY], [box.right - 2, centerY], [centerX, box.top + 2],
          [centerX, box.bottom - 2]].every(([x, y]) => node.contains(document.elementFromPoint(x, y)));
      })).toBe(true);
    }
  });
}

test('the mini calendar keeps focus and selection separate when crossing a year', async ({ context, page }) => {
  const mini = await openMini(page, context, 1440, 'dark');
  await mini.getByRole('button', { name: '下个月' }).press('Enter');
  const grid = mini.getByRole('grid', { name: '2030年12月' });
  await expect(grid).toBeVisible();
  await expect(grid.locator('button[tabindex="0"]')).toHaveCount(1);
  await page.keyboard.press('Tab');
  const focused = grid.getByRole('button', { name: /^2030\/12\/2 / });
  await expect(focused).toBeFocused();
  await page.keyboard.press('Home');
  await expect(focused).toBeFocused();
  await page.keyboard.press('End');
  await expect(grid.getByRole('button', { name: /^2030\/12\/8 / })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowLeft');
  await expect(grid.getByRole('button', { name: /^2030\/12\/7 / })).toBeFocused();
  await grid.getByRole('button', { name: /^2030\/12\/31 / }).press('ArrowRight');
  const next = mini.getByRole('button', { name: /^2031\/1\/1 / });
  await expect(next).toBeFocused();
  await expect(page.locator('.agenda-day.selected')).toHaveAttribute('data-agenda-date', '2030-11-02');
  await page.keyboard.press('Space');
  await expect(page.locator('.agenda-day.selected')).toHaveAttribute('data-agenda-date', '2031-01-01');
  await expect(mini.getByRole('gridcell', { selected: true }).getByRole('button')).toBeFocused();
});

for (const width of [900, 960, 961, 1024]) {
  test('the side calendar leaves room for the agenda date at ' + width, async ({ context, page }) => {
    await openMini(page, context, width, 'light');
    const column = page.locator('.agenda-day.selected .agenda-date-column');
    await expect(column.locator('.agenda-date-weekday')).toHaveText('周六');
    const sizes = await column.evaluate(node => {
      const weekday = node.querySelector('.agenda-date-weekday')!;
      const lunar = node.querySelector('.agenda-date-lunar')!;
      const range = document.createRange();
      range.selectNodeContents(weekday);
      return {
        lines: range.getClientRects().length,
        width: lunar.clientWidth,
        font: parseFloat(getComputedStyle(lunar).fontSize),
      };
    });
    console.log('agenda date column', width, sizes);
    expect.soft(sizes.lines).toBe(1);
    expect.soft(sizes.width).toBeGreaterThanOrEqual(sizes.font * 3);
  });
}

test('scrolling the agenda updates selection without moving the focused mini calendar date', async ({ context, page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const mini = await openMini(page, context, 1440, 'dark');
  const agenda = page.locator('.agenda-view');
  const row = agenda.locator('[data-agenda-date="2030-11-03"]');
  const focused = mini.getByRole('button', { name: /^2030\/11\/2 / });
  const next = mini.getByRole('button', { name: /^2030\/11\/3 / });
  await mini.getByRole('button', { name: '下个月' }).focus();
  await page.keyboard.press('Tab');
  await expect(focused).toBeFocused();
  const box = (await agenda.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 24);
  const delta = (await row.boundingBox())!.y - box.y;
  expect(delta).toBeGreaterThan(20);
  await page.mouse.wheel(0, Math.ceil(delta));
  await expect(agenda.locator('.agenda-day.selected')).toHaveAttribute('data-agenda-date', day);
  await expect(next.locator('..')).toHaveAttribute('aria-selected', 'true');
  await expect(focused).toBeFocused();
  expect.soft(await focused.getAttribute('tabindex')).toBe('0');
  await page.keyboard.press('ArrowRight');
  await expect(next).toBeFocused();
  await expect(next).toHaveAttribute('tabindex', '0');
});

test('a short calendar sidebar scrolls its dates without displacing the main agenda', async ({ context, page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const mini = await openMini(page, context, 390, 'light', 320);
  const last = mini.getByRole('button', { name: /^2030\/11\/30 / });
  await expect(last).not.toBeInViewport();
  const positions = () => page.evaluate(() => ({
    body: window.scrollY,
    agenda: document.querySelector('.agenda-view')!.scrollTop,
    rail: Array.from(document.querySelectorAll('.schedule-left-rail, .schedule-left-rail *'))
      .reduce((sum, node) => sum + node.scrollTop, 0),
  }));
  const start = await positions();
  const first = mini.getByRole('button', { name: /^2030\/11\/2 / });
  await first.focus();
  for (let week = 0; week < 4; week++) await page.keyboard.press('ArrowDown');
  await expect(last).toBeFocused();
  await expect(last).toBeInViewport({ ratio: 1 });
  const end = await positions();
  console.log('calendar scroll', start, end);
  expect(end.rail).toBeGreaterThan(start.rail);
  expect(end.body).toBe(start.body);
  expect(end.agenda).toBe(start.agenda);
  await expect(page.locator('.agenda-day.selected')).toHaveAttribute('data-agenda-date', '2030-11-02');
});
