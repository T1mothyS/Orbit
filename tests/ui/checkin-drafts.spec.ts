import { expect, test, type Page } from '@playwright/test';
import { CHECKIN_DEFAULT } from '../../src/utils/checkin';
import { base, setup } from './home-schedule-fixture';
import { diagnosticScreenshot } from './visual-check';

const today = '2032-03-01', stamp = today + 'T04:00:00.000Z';
const config = { ...CHECKIN_DEFAULT, name: '阅读' };
const project = { id: 'rev', projectId: 'read', config, timezone: 'Asia/Shanghai', createdAt: stamp, effectiveAt: stamp };
const note = {
  id: 'n1', version: 1, day: today, projectId: null, revisionId: null, instanceId: null, plannedAt: null,
  submittedAt: stamp, actualAt: stamp, updatedAt: stamp, outcome: 'completed', note: '日历内容', choices: [], numberValue: null, photoIds: [],
};
const region = (page: Page) => page.getByRole('region', { name: '随手记' });
const input = (page: Page) => region(page).getByRole('textbox', { name: '随手记正文', exact: true });
const editor = (page: Page) => region(page).getByRole('textbox', { name: '编辑随手记正文', exact: true });
const tab = (page: Page, name: string) => page.getByRole('tab', { name, exact: true });
const confirm = (page: Page) => page.getByRole('dialog', { name: '放弃未保存的修改？' });
const nav = (page: Page, name: string) => page.getByRole('navigation', { name: '产品导航' }).getByRole('button', { name, exact: true });

async function prepare(page: Page, width = 390) {
  await setup(page.context(), page, width, width === 320 ? 'dark' : 'light');
  await page.clock.setFixedTime(new Date(stamp));
  const problems: string[] = [];
  page.on('pageerror', error => problems.push(error.name));
  let mode = 'normal';
  await page.route(base + '/api/checkin/**', async route => {
    const url = new URL(route.request().url());
    if (route.request().method() !== 'GET') {
      problems.push(route.request().method());
      return route.abort();
    }
    if (url.pathname.endsWith('/projects')) return route.fulfill({ json: { projects: mode === 'unlisted' ? [] : [project] } });
    if (!url.pathname.endsWith('/day')) return route.fallback();
    const day = url.searchParams.get('date') || today;
    const records = mode === 'removed' || day !== today ? [] : [
      { ...note, version: mode === 'updated' ? 2 : 1, note: mode === 'updated' ? '新版' : note.note },
      { ...note, id: 'n2', note: '另一个条目' },
    ];
    return route.fulfill({ json: {
      day, today, oldest: '2032-02-24', timezone: project.timezone, instances: [], adHoc: records.map(record => ({ config, record })),
    } });
  });
  const refresh = async (state: string) => {
    mode = state;
    await page.evaluate(() => window.dispatchEvent(new Event('orbit:data-change')));
  };
  return { problems, refresh };
}

async function decide(page: Page, leave = false) {
  const prompt = confirm(page);
  await expect(prompt).toBeVisible({ timeout: 2200 });
  await expect(prompt).toContainText('随手记');
  await expect(prompt.getByRole('button', { name: '取消', exact: true })).toBeFocused();
  await prompt.getByRole('button', { name: leave ? '放弃修改' : '取消', exact: true }).click();
  await expect(prompt).toHaveCount(0);
}

for (const action of ['tab', 'dock', 'back'] as const) {
  test('a draft in a check-in note stays until the original navigation is confirmed – ' + action, async ({ page }) => {
    const { problems } = await prepare(page, action === 'tab' ? 320 : 768);
    await page.goto(base + '/checkin?view=projects');
    await expect(tab(page, '项目')).toHaveAttribute('aria-selected', 'true');
    const start = await page.evaluate(() => window.history.state.idx);
    await tab(page, '今日').click();
    const field = input(page);
    await field.fill('写在打卡页');
    expect(await page.evaluate(() => window.history.state.idx)).toBe(start + 1);
    async function leave() {
      if (action === 'tab') await tab(page, '历史').click();
      else if (action === 'dock') await nav(page, '日程').click();
      else await page.evaluate(() => history.back());
    }
    await leave();
    await decide(page);
    await expect(tab(page, '今日')).toHaveAttribute('aria-selected', 'true');
    await expect(field).toHaveValue('写在打卡页');
    expect(await page.evaluate(() => window.history.state.idx)).toBe(start + 1);
    await leave();
    await decide(page, true);
    if (action === 'dock') await expect(page).toHaveURL(base + '/schedule');
    else await expect(tab(page, action === 'tab' ? '历史' : '项目')).toHaveAttribute('aria-selected', 'true');
    expect(await page.evaluate(() => window.history.state.idx)).toBe(start + (action === 'back' ? 0 : 2));
    await nav(page, '打卡').click();
    if (!await input(page).count()) await tab(page, '今日').click();
    await expect(input(page)).toHaveValue('');
    expect(problems).toEqual([]);
  });
}

test('a clean check-in note does not block switching tabs', async ({ page }) => {
  const { problems } = await prepare(page);
  await page.goto(base + '/checkin');
  await input(page).fill('还没决定');
  await input(page).fill('  ');
  await tab(page, '历史').click();
  await expect(tab(page, '历史')).toHaveAttribute('aria-selected', 'true');
  await expect(confirm(page)).toHaveCount(0);
  expect(problems).toEqual([]);
});

test('history checks for a changed quick note before choosing a date or a different row', async ({ page }) => {
  const { problems } = await prepare(page, 320);
  await page.goto(base + '/checkin?view=history');
  const row = (note: string) => region(page).getByRole('listitem').filter({ hasText: note });
  await row('日历内容').getByRole('button', { name: '编辑' }).click();
  await editor(page).fill('保留文字');
  await row('另一个条目').getByRole('button', { name: '编辑' }).click();
  await decide(page);
  await expect(editor(page)).toHaveValue('保留文字');
  await page.getByRole('button', { name: '前一天' }).click();
  await decide(page);
  await expect(editor(page)).toHaveValue('保留文字');
  await page.getByRole('button', { name: '前一天' }).click();
  await decide(page, true);
  await expect(page.getByText('这天没有计划打卡')).toBeVisible();
  await expect(editor(page)).toHaveCount(0);
  expect(problems).toEqual([]);
});

for (const state of ['updated', 'removed'] as const) {
  test('a refreshed quick note cannot submit the old version or hide the draft – ' + state, async ({ page }) => {
    const { problems, refresh } = await prepare(page, 320);
    await page.goto(base + '/checkin?view=history');
    await region(page).getByRole('button', { name: '编辑' }).first().click();
    await editor(page).fill('保留这一段');
    await refresh(state);
    await expect(region(page).getByText(/原记录已变更|原记录已不在/)).toBeVisible({ timeout: 2400 });
    await expect(editor(page)).toHaveValue('保留这一段');
    await expect(region(page).getByRole('button', { name: '保存', exact: true })).not.toBeEnabled();
    await editor(page).press('Enter');
    if (state === 'removed') await diagnosticScreenshot(page, { path: test.info().outputPath('checkin-draft-320.png'), animations: 'disabled' });
    await region(page).getByRole('button', { name: '取消', exact: true }).click();
    await decide(page);
    await expect(editor(page)).toHaveValue('保留这一段');
    expect(problems).toEqual([]);
  });
}

test('an unavailable project must not turn an associated note into a free note', async ({ page }) => {
  const { problems, refresh } = await prepare(page);
  await page.goto(base + '/checkin');
  await input(page).fill('已选过项目');
  const select = region(page).getByRole('combobox', { name: '关联项目' });
  await select.click();
  await page.getByRole('option', { name: project.config.name, exact: true }).click();
  await refresh('unlisted');
  await expect(region(page).getByText(/原项目已不可选/)).toBeVisible({ timeout: 2200 });
  await expect(region(page).getByRole('button', { name: '保存随手记' })).toBeDisabled();
  await input(page).press('Enter');
  await expect(input(page)).toHaveValue('已选过项目');
  await select.click();
  await page.getByRole('option', { name: '自由记', exact: true }).click();
  await expect(region(page).getByRole('button', { name: '保存随手记' })).toBeEnabled();
  expect(problems).toEqual([]);
});

test('keeping a draft restores keyboard focus and discarding a row preserves a new note', async ({ page }) => {
  const { problems } = await prepare(page, 1440);
  await page.goto(base + '/checkin');
  await input(page).fill('新的一笔');
  await region(page).getByRole('button', { name: '编辑', exact: true }).first().click();
  await editor(page).fill('行内文字');
  const todayTab = tab(page, '今日');
  await todayTab.press('ArrowRight');
  await decide(page);
  await expect(todayTab).toBeFocused();
  await expect(todayTab).toHaveAttribute('aria-selected', 'true');
  await expect(editor(page)).toHaveValue('行内文字');
  await region(page).getByRole('button', { name: '取消', exact: true }).click();
  await decide(page, true);
  await expect(editor(page)).toHaveCount(0);
  await expect(input(page)).toHaveValue('新的一笔');
  await nav(page, '日程').click();
  await decide(page);
  await expect(input(page)).toHaveValue('新的一笔');
  expect(problems).toEqual([]);
});
