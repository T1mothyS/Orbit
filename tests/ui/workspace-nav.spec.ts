import { expect, test, type Page } from '@playwright/test';
import { CHECKIN_DEFAULT } from '../../src/utils/checkin';
import { base, setup } from './home-schedule-fixture';
import { diagnosticScreenshot } from './visual-check';

const today = '2032-03-01', prior = '2032-02-29', stamp = today + 'T04:00:00Z';
const project = { id: 'rev', projectId: 'reading', config: { ...CHECKIN_DEFAULT, name: '阅读' },
  timezone: 'Asia/Shanghai', createdAt: stamp, effectiveAt: stamp };
const nav = (page: Page, name: string) => page.getByRole('navigation', { name: '产品导航' }).getByRole('button', { name, exact: true });
const tab = (page: Page, name: string) => page.getByRole('tab', { name, exact: true });
const area = (page: Page) => page.locator('.checkin-page');

async function prepare(page: Page, width: number) {
  await setup(page.context(), page, width, width < 768 ? 'dark' : 'light');
  await page.clock.setFixedTime(new Date(stamp));
  const problems: string[] = [], days: string[] = [];
  page.on('pageerror', error => problems.push(error.name));
  await page.route(base + '/api/checkin/**', async route => {
    const url = new URL(route.request().url());
    if (route.request().method() !== 'GET') {
      problems.push(route.request().method());
      return route.abort();
    }
    if (url.pathname.endsWith('/projects')) return route.fulfill({ json: { projects: [project] } });
    if (url.pathname.endsWith('/month')) {
      const month = url.searchParams.get('month') ?? today.slice(0, 7);
      const rows = Array.from({ length: month === '2032-02' ? 29 : 31 }, (_, index) => ({
        day: month + '-' + String(index + 1).padStart(2, '0'), scheduled: 0, planned: 0, completed: 0, missed: 0, offTarget: 0, incomplete: 0, adHoc: 0,
      }));
      const summary = { days: rows, planned: 0, completed: 0, longestStreak: 0, currentStreak: 0 };
      return route.fulfill({ json: { ...summary, month, currentMonth: '2032-03', perfectDays: 0, adHoc: 0, totalRecords: 0,
        tracks: [{ ...summary, projectId: 'reading', name: '阅读' }] } });
    }
    if (!url.pathname.endsWith('/day')) return route.fallback();
    const day = url.searchParams.get('date') || today;
    days.push(day);
    const at = day + 'T04:00:00Z';
    const adHoc = Array.from({ length: 32 }, (_, i) => ({ config: project.config, record: {
      id: 'entry-' + i, version: 1, day, projectId: null, revisionId: null, instanceId: null, plannedAt: null,
      submittedAt: at, actualAt: at, updatedAt: at, outcome: 'completed', note: day + ' 记录 ' + (i + 1), choices: [], numberValue: null, photoIds: [],
    } }));
    await route.fulfill({ json: { day, today, oldest: '2032-02-24', timezone: project.timezone, instances: [], adHoc } });
  });
  return { problems, days };
}

for (const width of [320, 390, 767, 768, 1440]) {
  test('workspace switching restores history and its scroll, reselecting check-in resets to today – ' + width, async ({ page }) => {
    const { problems, days } = await prepare(page, width);
    await page.goto(base + '/checkin?view=history&unrelated=extra');
    const dock = page.getByRole('navigation', { name: '产品导航' });
    await expect(dock.getByRole('button')).toHaveCount(width < 768 ? 4 : 8);
    const focus = nav(page, '打卡');
    await expect(focus).toHaveAttribute('aria-current', 'page');
    await page.getByRole('button', { name: '前一天' }).click();
    const first = page.getByText(prior + ' 记录 1', { exact: true });
    await expect(first).toBeVisible();
    const scroll = () => area(page).evaluate(node => node.scrollTop);
    await area(page).evaluate(node => { node.scrollTop = 347; });
    await expect.poll(scroll).toBe(347);
    const left = (await focus.boundingBox())!.x;
    await nav(page, '日程').click();
    await expect(page).toHaveURL(base + '/schedule');
    await expect(nav(page, '日程')).toHaveAttribute('aria-current', 'page');
    expect((await focus.boundingBox())!.x).toBeCloseTo(left, 0);
    await focus.click();
    await expect(page).toHaveURL(base + '/checkin?view=history', { timeout: 2400 });
    await expect(first).toBeVisible();
    await expect.poll(scroll).toBe(347);
    expect(days.at(-1)).toBe(prior);
    if (width === 320 || width === 768) {
      await diagnosticScreenshot(page, { path: test.info().outputPath('workspace-history-' + width + '.png'), animations: 'disabled' });
    }
    await focus.click();
    await expect(page).toHaveURL(base + '/checkin');
    await expect(tab(page, '今日')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByText(today + ' 记录 1', { exact: true })).toBeVisible();
    await expect.poll(scroll).toBe(0);
    // An outgoing panel may remain mounted for part of a frame. It must not
    // shift the incoming list after its saved position has been restored.
    await area(page).evaluate(node => {
      const observer = new MutationObserver(() => {
        const empty = node.querySelectorAll('.oui-tab-panel:empty');
        for (const panel of empty) {
          const height = panel.getBoundingClientRect().height;
          if (height) node.dataset.extraHeight = String(height);
        }
        if (empty.length) observer.disconnect();
      });
      observer.observe(node, { childList: true, subtree: true });
    });
    await page.goBack();
    await expect(tab(page, '历史')).toHaveAttribute('aria-selected', 'true');
    await expect(first).toBeVisible();
    await expect(area(page).locator('.oui-tab-panel:empty')).toHaveCount(0);
    expect.soft(await area(page).getAttribute('data-extra-height')).toBeNull();
    await expect.poll(scroll).toBe(347);
    await page.goForward();
    await expect(tab(page, '今日')).toHaveAttribute('aria-selected', 'true');
    await expect.poll(scroll).toBe(0);
    expect(problems).toEqual([]);
  });
}

test('workspace navigation only restores recognized statistics filters and honors a new direct entry', async ({ page }) => {
  const { problems } = await prepare(page, 430);
  const path = base + '/checkin?view=statistics&month=2032-02&project=reading';
  await page.goto(path + '&unrelated=extra');
  await expect(page.getByRole('region', { name: '月度总览' })).toBeVisible();
  await nav(page, '日程').click();
  await expect(page).toHaveURL(base + '/schedule');
  await nav(page, '打卡').click();
  await expect(page).toHaveURL(path, { timeout: 2400 });
  await expect(page.getByRole('region', { name: '月度总览' })).toBeVisible();
  await page.goto(base + '/checkin?view=projects');
  await expect(tab(page, '项目')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('button', { name: '编辑项目：阅读' })).toBeVisible();
  expect(problems).toEqual([]);
});

test('a Home command link opens today despite a remembered history entry in the same app', async ({ page }) => {
  const { problems } = await prepare(page, 390);
  await page.goto(base + '/checkin?view=history');
  await page.getByRole('button', { name: '前一天' }).click();
  await expect(page.getByText(prior + ' 记录 1', { exact: true })).toBeVisible();
  await nav(page, '首页').click();
  const composer = page.locator('.home-composer input');
  await composer.fill('/checkin 阅读');
  await composer.press('Enter');
  const link = page.getByRole('article', { name: '今日可打卡' }).getByRole('link', { name: '打卡', exact: true });
  await expect(link).toHaveAttribute('href', '/checkin');
  await link.click();
  await expect(page).toHaveURL(base + '/checkin');
  await expect(tab(page, '今日')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText(today + ' 记录 1', { exact: true })).toBeVisible();
  expect(problems).toEqual([]);
});

test('secondary page uses its menu origin across the mobile breakpoint', async ({ page }) => {
  const { problems } = await prepare(page, 767);
  await page.goto(base + '/schedule');
  const menu = page.getByRole('button', { name: '个人菜单', exact: true });
  await menu.click();
  await page.getByRole('dialog', { name: '个人菜单' }).getByRole('button', { name: '知识库' }).click();
  await expect(page).toHaveURL(base + '/library');
  await expect(page.getByRole('dialog', { name: '个人菜单' })).toHaveCount(0);
  await page.setViewportSize({ width: 768, height: 860 });
  await expect(nav(page, '知识库')).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('.dock-current')).toHaveText('知识库');
  await page.setViewportSize({ width: 767, height: 860 });
  await page.getByRole('link', { name: '返回来源页', exact: true }).click();
  await expect(page).toHaveURL(base + '/schedule');
  await expect(page.getByRole('dialog', { name: '个人菜单' })).toHaveCount(0);
  expect(problems).toEqual([]);
});

test('a new quick note protects forward history and never enters the saved workspace position', async ({ page }) => {
  const { problems } = await prepare(page, 390);
  await page.goto(base + '/checkin');
  const input = page.getByRole('textbox', { name: '随手记正文', exact: true });
  const position = () => page.evaluate(() => ({ key: history.state.key, index: history.state.idx }));
  await expect(input).toBeVisible();
  const source = await position();
  await tab(page, '历史').click();
  await expect(tab(page, '历史')).toHaveAttribute('aria-selected', 'true');
  const target = await position();
  expect(target.index).toBe(source.index + 1);
  await page.goBack();
  await expect(input).toBeVisible();
  await input.fill('本次未保存的文字');
  const prompt = page.getByRole('dialog', { name: '放弃未保存的修改？' });
  for (const choice of ['取消', '放弃修改']) {
    await page.evaluate(() => history.forward());
    await expect(prompt).toContainText('随手记');
    expect(await position()).toEqual(source);
    await prompt.getByRole('button', { name: choice, exact: true }).click();
    await expect(prompt).toHaveCount(0);
    if (choice === '取消') {
      await expect(input).toHaveValue('本次未保存的文字');
      expect(await position()).toEqual(source);
    }
  }
  await expect(tab(page, '历史')).toHaveAttribute('aria-selected', 'true');
  expect(await position()).toEqual(target);
  await page.goBack();
  await expect(input).toHaveValue('');
  expect(await position()).toEqual(source);
  expect(problems).toEqual([]);
});

test('scrolling before a delayed day arrives takes priority over restoring an old offset', async ({ page }) => {
  const { problems } = await prepare(page, 390);
  await page.goto(base + '/checkin?view=history');
  const record = page.getByText(today + ' 记录 1', { exact: true });
  await expect(record).toBeVisible();
  const scroll = () => area(page).evaluate(node => node.scrollTop);
  await area(page).evaluate(node => { node.scrollTop = 347; });
  await expect.poll(scroll).toBe(347);
  await nav(page, '日程').click();
  await expect(page).toHaveURL(base + '/schedule');
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  let pending = false;
  await page.route(url => url.pathname === '/api/checkin/day', async route => {
    pending = true;
    await wait;
    await route.fallback();
  }, { times: 1 });
  try {
    await nav(page, '打卡').click();
    await expect.poll(() => pending).toBe(true);
    await expect(tab(page, '历史')).toHaveAttribute('aria-selected', 'true');
    await area(page).hover();
    await area(page).evaluate(node => {
      node.addEventListener('wheel', () => { node.dataset.observedWheel = 'yes'; }, { once: true });
    });
    await page.mouse.wheel(0, -200);
    await expect(area(page)).toHaveAttribute('data-observed-wheel', 'yes');
  } finally {
    release();
  }
  await expect(record).toBeVisible();
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  expect(await scroll()).toBe(0);
  await nav(page, '日程').click();
  await expect(page).toHaveURL(base + '/schedule');
  await nav(page, '打卡').click();
  await expect(record).toBeVisible();
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  expect(await scroll()).toBe(0);
  expect(problems).toEqual([]);
});

for (const jump of [-2, 2, 'same date'] as const) {
  test('a draft survives a jump between distinct history entries with the same check-in URL – ' + jump, async ({ page }) => {
    const { problems, days } = await prepare(page, 390);
    await page.goto(base + '/checkin?view=history');
    const position = () => page.evaluate(() => ({ key: history.state.key, index: history.state.idx }));
    const row = (date: string) => page.getByText(date + ' 记录 1', { exact: true });
    const earlier = '2032-02-28';
    await page.getByRole('button', { name: '前一天' }).click();
    await expect(row(prior)).toBeVisible();
    const first = await position();
    await nav(page, '日程').click();
    await expect(page).toHaveURL(base + '/schedule');
    await nav(page, '打卡').click();
    await expect(row(prior)).toBeVisible();
    if (jump !== 'same date') {
      await page.getByRole('button', { name: '前一天' }).click();
      await expect(row(earlier)).toBeVisible();
    }
    const second = await position();
    expect(second.index).toBe(first.index + 2);
    if (jump === 2) {
      await page.evaluate(() => history.go(-2));
      await expect.poll(position).toEqual(first);
      await expect(row(prior)).toBeVisible();
    }
    const source = jump === 2 ? first : second, target = jump === 2 ? second : first;
    const editor = page.getByRole('textbox', { name: '编辑随手记正文' });
    await page.getByRole('region', { name: '随手记' }).getByRole('button', { name: '编辑' }).first().click();
    await editor.fill('保留不同日期的文字');
    const prompt = page.getByRole('dialog', { name: '放弃未保存的修改？' });
    const move = () => page.evaluate(delta => history.go(delta), jump === 'same date' ? -2 : jump);
    const baseline = days.slice();
    await move();
    if (jump !== 'same date') {
      await expect(prompt).toBeVisible({ timeout: 2300 });
      await expect.poll(position).toEqual(source);
      await prompt.getByRole('button', { name: '取消', exact: true }).click();
      await expect(editor).toHaveValue('保留不同日期的文字');
      expect(days).toEqual(baseline);
      await move();
      await expect(prompt).toBeVisible();
      await expect.poll(position).toEqual(source);
      await prompt.getByRole('button', { name: '放弃修改', exact: true }).click();
    }
    await expect.poll(position).toEqual(target);
    await expect(prompt).toHaveCount(0);
    if (jump !== 'same date') {
      await expect(row(jump === 2 ? earlier : prior)).toBeVisible();
      await expect(editor).toHaveCount(0);
    } else {
      await expect(editor).toHaveValue('保留不同日期的文字');
      expect(days).toEqual(baseline);
    }
    expect(problems).toEqual([]);
  });
}
