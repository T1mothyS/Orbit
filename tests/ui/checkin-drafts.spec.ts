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

for (const scenario of ['accepted', 'partial', 'offline', 'different-id', 'other-project', 'wrong-version', 'rejected'] as const) {
  test('an unconfirmed quick note retains its input – ' + scenario, async ({ page }) => {
    const { problems } = await prepare(page, scenario === 'accepted' ? 320 : 768);
    const editing = scenario === 'different-id' || scenario === 'wrong-version';
    const path = base + '/api/checkin/records' + (editing ? '/n1' : '');
    const draft = '  保留这条随手记  ';
    const writes: unknown[] = [];
    await page.route(path, route => {
      writes.push([route.request().method(), route.request().postDataJSON()]);
      if (scenario === 'offline') return route.abort();
      if (scenario === 'rejected') return route.fulfill({ status: 409, json: { error: '记录已更新，请刷新' } });
      const record = {
        ...note, id: editing && scenario !== 'different-id' ? 'n1' : 'new',
        projectId: scenario === 'other-project' ? project.projectId : null,
        version: editing && scenario !== 'wrong-version' ? 2 : 1,
        note: draft.trim(),
      };
      return route.fulfill({ status: scenario === 'accepted' ? 202 : scenario === 'partial' ? 206 : 200,
        json: { record, created: !editing } });
    });
    await page.goto(base + '/checkin');
    if (editing) await region(page).getByRole('button', { name: '编辑' }).first().click();
    const field = editing ? editor(page) : input(page);
    const save = region(page).getByRole('button', { name: editing ? '保存' : '保存随手记', exact: true });
    await page.evaluate(() => {
      window.addEventListener('orbit:data-change', e => {
        const mode = (e as CustomEvent).detail?.readOnly ? 'read' : 'write';
        document.body.dataset.refreshType = mode;
      });
    });
    await field.fill(draft);
    await save.click();
    await expect.poll(() => writes.length).toBe(1);
    await expect(region(page)).toContainText(scenario === 'rejected' ? '记录已更新，请刷新' : '随手记保存结果待核对', { timeout: 2400 });
    await expect(field).toHaveValue(draft);
    await expect(region(page)).not.toContainText('已保存随手记');
    await expect(region(page).getByRole('button', { name: '撤销' })).toHaveCount(0);
    if (scenario !== 'rejected') {
      await expect(page.locator('body')).toHaveAttribute('data-refresh-type', 'read');
      await expect(save).toBeDisabled();
      await field.press('Enter');
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      const checked = region(page).getByRole('button', { name: '我已核对' });
      if (scenario === 'accepted' || scenario === 'different-id') {
        await checked.scrollIntoViewIfNeeded();
        await diagnosticScreenshot(page, { path: test.info().outputPath(`review-${scenario}.png`), animations: 'disabled' });
      }
      await checked.click();
      await expect(field).toBeFocused();
    }
    await expect(save).toBeEnabled();
    await expect(field).toHaveValue(draft);
    expect(writes).toEqual([editing ? ['PATCH', { note: draft, version: 1 }]
      : ['POST', { quickNote: true, projectId: null, note: draft }]]);
    expect(problems).toEqual([]);
  });
}

test('an edited quick note can be compared with the latest row before deciding about a retry', async ({ page }) => {
  const { problems, refresh } = await prepare(page, 320);
  let writes = 0;
  await page.route(base + '/api/checkin/records/n1', route => {
    writes++;
    return route.abort();
  });
  await page.goto(base + '/checkin?view=history');
  const section = region(page);
  await section.getByRole('button', { name: '编辑' }).first().click();
  const field = editor(page);
  await field.fill('待核对的笔记');
  const save = section.getByRole('button', { name: '保存', exact: true });
  await save.click();
  await expect(section).toContainText('随手记保存结果待核对', { timeout: 2400 });
  await expect(section.getByText('当前记录为「日历内容」', { exact: true })).toBeVisible();
  await refresh('updated');
  await expect(section.getByText('当前记录为「新版」', { exact: true })).toBeVisible();
  await expect(field).toHaveValue('待核对的笔记');
  await expect(save).toBeDisabled();
  await section.getByRole('button', { name: '我已核对' }).click();
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('待核对的笔记');
  await expect(save).toBeDisabled();
  await field.press('Enter');
  expect(writes).toBe(1);
  expect(problems).toEqual([]);
});

test('a reused note id cannot offer undo, and a failed comparison can only retry the list', async ({ page }) => {
  const { problems } = await prepare(page);
  let writes = 0, failedReads = 0;
  let unavailable = true;
  await page.route(base + '/api/checkin/day*', route => {
    if (!writes || !unavailable) return route.fallback();
    failedReads++;
    return route.fulfill({ status: 503, json: { error: '随手记暂时无法读取' } });
  });
  await page.route(base + '/api/checkin/records', route => {
    writes++;
    return route.fulfill({ json: { record: note, created: true } });
  });
  await page.goto(base + '/checkin');
  const field = input(page);
  const save = region(page).getByRole('button', { name: '保存随手记' });
  const checked = region(page).getByRole('button', { name: '我已核对' });
  await expect(region(page).getByText(note.note, { exact: true })).toBeVisible();
  await field.fill(note.note);
  await field.press('Enter');
  await expect(region(page)).toContainText('随手记保存结果待核对', { timeout: 2400 });
  await expect(page.getByText('随手记暂时无法读取')).toBeVisible();
  await expect(checked).toBeDisabled();
  await expect(save).toBeDisabled();
  await expect(field).toHaveValue(note.note);
  await expect(region(page).getByRole('button', { name: '撤销' })).toHaveCount(0);
  unavailable = false;
  await page.getByRole('button', { name: '重试', exact: true }).click();
  await expect(checked).toBeEnabled();
  await expect(save).toBeDisabled();
  await expect(field).toHaveValue(note.note);
  await checked.click();
  await expect(field).toBeFocused();
  await expect(save).toBeEnabled();
  expect({ writes, failedReads, problems }).toEqual({ writes: 1, failedReads: 1, problems: [] });
});

test('an uncertain edit stays on its own row until discarded and never blocks a different note', async ({ page }) => {
  const { problems } = await prepare(page, 390);
  let saves = 0;
  await page.route(base + '/api/checkin/records/n1', route => {
    saves++;
    return route.abort();
  });
  await page.goto(base + '/checkin?view=history');
  const section = region(page);
  const review = section.getByRole('button', { name: '我已核对' });
  const next = section.getByRole('listitem').filter({ hasText: '另一个条目' }).getByRole('button', { name: '编辑' });
  const save = section.getByRole('button', { name: '保存', exact: true });
  await section.getByRole('button', { name: '编辑' }).first().click();
  await editor(page).fill('一条待核对的输入');
  await save.click();
  await expect(review).toBeEnabled();
  await next.click();
  await decide(page);
  await expect(editor(page)).toHaveValue('一条待核对的输入');
  await expect(review).toBeVisible();
  await expect(save).toBeDisabled();
  await next.click();
  await decide(page, true);
  await expect(editor(page)).toHaveValue('另一个条目');
  await expect.soft(review).toHaveCount(0, { timeout: 1400 });
  await editor(page).fill('只修改新的一行');
  await expect(save).toBeEnabled({ timeout: 1400 });
  expect({ saves, problems }).toEqual({ saves: 1, problems: [] });
});
