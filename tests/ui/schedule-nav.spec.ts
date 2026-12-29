import { expect, test, type Page } from '@playwright/test';
import { base, day, entry, list, setup } from './calendar-fixture';
import { diagnosticScreenshot } from './visual-check';

test.use({ timezoneId: 'Asia/Shanghai' });
const nav = (page: Page, name: string) => page.getByRole('navigation', { name: '产品导航' })
  .getByRole('button', { name, exact: true });
const view = (page: Page, label: string) => page.getByRole('radio', { name: '切换到' + label + '视图', exact: true });
const heading = (page: Page) => page.locator('.calendar-toolbar-date:visible');

async function start(page: Page, width: number, schedules: unknown[] = [entry]) {
  await setup(page.context(), page, width);
  await page.context().addInitScript(value => localStorage.setItem('theme', value), width < 768 ? 'dark' : 'light');
  await page.clock.setFixedTime(new Date('2030-12-28T04:00:00Z'));
  const problems: string[] = [];
  page.on('pageerror', error => problems.push(error.name));
  page.on('request', request => {
    if (request.url().startsWith(list) && request.method() !== 'GET') problems.push(request.method());
  });
  await page.route(list, route => route.fulfill({ json: { schedules } }));
  await page.route(base + '/api/checkin/day', route => route.fulfill({ json: {
    day: '2030-12-28', today: '2030-12-28', oldest: '2030-12-22', timezone: 'Asia/Shanghai', instances: [], adHoc: [],
  } }));
  await page.route(base + '/api/checkin/projects', route => route.fulfill({ json: { projects: [] } }));
  await page.goto(base + '/schedule?date=' + day);
  await expect(page.locator('.agenda-day.selected')).toHaveAttribute('data-agenda-date', day);
  return problems;
}

for (const width of [320, 767, 768, 1440]) {
  test('schedule restores the last day, view and vertical time grid without replaying the source link – ' + width, async ({ page }) => {
    const problems = await start(page, width);
    await view(page, '日').click();
    await page.getByRole('button', { name: '下一天', exact: true }).click();
    await expect(heading(page)).toContainText(/周一|星期一/);
    const grid = page.locator('.calendar-day-view .overflow-y-auto');
    await grid.evaluate(node => { node.scrollTop = 234; });
    await expect.poll(() => grid.evaluate(node => node.scrollTop)).toBe(234);
    await nav(page, '打卡').click();
    await expect(page.getByRole('tab', { name: '今日', exact: true })).toHaveAttribute('aria-selected', 'true');
    await nav(page, '日程').click();
    await expect(page).toHaveURL(base + '/schedule');
    await expect(view(page, '日')).toHaveAttribute('aria-checked', 'true', { timeout: 2400 });
    await expect(heading(page)).toContainText(/周一|星期一/);
    await expect.poll(() => grid.evaluate(node => node.scrollTop)).toBe(234);
    if (width === 320 || width === 1440) await diagnosticScreenshot(page, {
      path: test.info().outputPath('calendar-restore-' + width + '.png'), animations: 'disabled',
    });
    await nav(page, '日程').click();
    await expect(view(page, '日程')).toHaveAttribute('aria-checked', 'true');
    await expect(page.locator('.agenda-day.selected')).toHaveAttribute('data-agenda-date', '2030-12-28');
    await page.goBack();
    await expect(view(page, '日')).toHaveAttribute('aria-checked', 'true');
    await expect(heading(page)).toContainText(/周一|星期一/);
    await page.goForward();
    await expect(page.locator('.agenda-day.selected')).toHaveAttribute('data-agenda-date', '2030-12-28');
    expect(problems).toEqual([]);
  });
}

test('category choices survive a workspace switch but a direct calendar link keeps its own date', async ({ page }) => {
  const problems = await start(page, 1440);
  const rail = page.locator('.schedule-left-rail');
  const button = (name: string) => rail.getByRole('button', { name, exact: true });
  await button('生活').click();
  await expect(button('生活')).toHaveAttribute('aria-pressed', 'false');
  await view(page, '月').click();
  await nav(page, '打卡').click();
  await expect(page).toHaveURL(base + '/checkin');
  await nav(page, '日程').click();
  await expect(button('生活')).toHaveAttribute('aria-pressed', 'false', { timeout: 2400 });
  await expect(view(page, '月')).toHaveAttribute('aria-checked', 'true');
  await nav(page, '日程').click();
  await expect(button('全部分类')).toHaveAttribute('aria-pressed', 'true');
  await page.goto(base + '/schedule?date=2031-01-01');
  await expect(page.locator('.agenda-day.selected')).toHaveAttribute('data-agenda-date', '2031-01-01');
  expect(problems).toEqual([]);
});

test('a short week restores the time grid and both outside scroll axes', async ({ page }) => {
  const problems = await start(page, 390);
  await page.setViewportSize({ width: 390, height: 520 });
  await view(page, '周').click();
  const frame = page.locator('.calendar-content-week');
  const grid = frame.locator('.calendar-time-grid');
  const position = () => frame.evaluate(node => {
    const hours = node.querySelector('.calendar-time-grid')!;
    return [node.scrollLeft, node.scrollTop, hours.scrollTop];
  });
  await grid.evaluate(node => { node.scrollTop = 212; });
  await frame.evaluate(node => { node.scrollLeft = 120; node.scrollTop = 52; });
  await expect.poll(position).toEqual([120, 52, 212]);
  await nav(page, '打卡').click();
  await expect(page.getByRole('tab', { name: '今日', exact: true })).toHaveAttribute('aria-selected', 'true');
  await nav(page, '日程').click();
  await expect(view(page, '周')).toBeChecked();
  await expect(grid).toBeVisible();
  await expect.poll(position).toEqual([120, 52, 212]);
  expect(problems).toEqual([]);
});

test('a restored month retains the first two all-day items, reports the rest and opens the whole day', async ({ page }) => {
  const event = { ...entry, all_day: true, start_time: day, end_time: null, reminders: [] as string[] };
  const task = { ...event, type: 'todo', id: 'task', title: '登记书目' };
  const hidden = { ...task, id: 'extra', title: '归档书单' };
  const finished = { ...task, id: 'finished', title: '清点份数', is_completed: true };
  const problems = await start(page, 390, [task, finished, event, hidden]);
  const titles = (type: 'month' | 'day') => page.locator('.calendar-' + type + '-view .calendar-all-band .schedule-title-primary');
  await view(page, '月').click();
  await expect(titles('month')).toHaveText([event.title, task.title]);
  const more = page.getByText('+1个全天日程', { exact: true });
  await expect(more).toBeVisible();
  await nav(page, '打卡').click();
  await expect(page).toHaveURL(base + '/checkin');
  await nav(page, '日程').click();
  await expect(view(page, '月')).toBeChecked();
  await expect(titles('month')).toHaveText([event.title, task.title]);
  await expect(more).toBeVisible();
  const date = page.locator('.calendar-month-view').getByRole('button', { name: /^查看 2030\/11\/03 周日/ });
  await date.press('Enter');
  await expect(view(page, '日')).toBeChecked();
  await expect(titles('day')).toHaveText([event.title, task.title, finished.title, hidden.title]);
  const extra = page.locator('.calendar-day-view').getByRole('group', { name: '查看详情 ' + day + ' 全天 ' + hidden.title });
  await extra.press('Enter');
  const dialog = page.getByRole('dialog', { name: hidden.title, exact: true });
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(extra).toBeFocused();
  expect(problems).toEqual([]);
});

test('a same-page history jump restores the overflow of the intended week before saving offsets', async ({ page }) => {
  const events = Array.from({ length: 24 }, (_, i) => ({
    ...entry, id: 'all-' + i, title: '全天活动 ' + (i + 1), all_day: true,
    start_time: day, end_time: null, reminders: [] as string[],
  }));
  const problems = await start(page, 390, [...events, entry]);
  await page.setViewportSize({ width: 390, height: 520 });
  await view(page, '周').click();
  await nav(page, '打卡').click();
  await expect(page).toHaveURL(base + '/checkin');
  await nav(page, '日程').click();
  await expect(page).toHaveURL(base + '/schedule');
  await expect(view(page, '周')).toBeChecked();
  const frame = page.locator('.calendar-content-week');
  const last = frame.locator('[data-schedule-id="all-23"]');
  const position = () => frame.evaluate(node => [node.scrollLeft, node.scrollTop, node.querySelector('.calendar-time-grid')!.scrollTop]);
  await expect(last).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await frame.evaluate(node => {
    node.scrollTop = 620;
    node.scrollLeft = 120;
    node.querySelector('.calendar-time-grid')!.scrollTop = 168;
  });
  const saved = [120, 620, 168];
  await expect.poll(position).toEqual(saved);
  const key = await page.evaluate(() => history.state.key);
  await nav(page, '日程').click();
  await expect(page.locator('.agenda-day.selected')).toHaveAttribute('data-agenda-date', '2030-12-28');
  await expect(view(page, '日程')).toBeChecked();
  await page.goBack();
  await expect(view(page, '周')).toBeChecked();
  await expect(last).toBeVisible();
  expect(await page.evaluate(() => history.state.key)).toBe(key);
  await expect.poll(position, { timeout: 2500 }).toEqual(saved);
  await page.goForward();
  await expect(page.locator('.agenda-day.selected')).toHaveAttribute('data-agenda-date', '2030-12-28');
  expect(problems).toEqual([]);
});
