import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { fixtureToken } from './auth-fixture';
import { diagnosticScreenshot } from './visual-check';

const base = 'http://127.0.0.1:4187';
const preferences = base + '/api/orbit/preferences';
const reports = base + '/api/orbit/activity-reports';
const initial = { taskType: 'all', reportSource: 'cloud' };

async function open(context: BrowserContext, page: Page, width = 390, path = '/settings/statistics') {
  const token = await fixtureToken(context, 'preview-guards@example.invalid');
  await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  await page.setViewportSize({ width, height: width <= 390 ? 600 : 900 });
  await page.goto(base + path);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  return {
    button,
    task: page.getByRole('button', { name: /^事项类型/ }),
    source: page.getByRole('button', { name: /^日报来源/ }),
    filters: page.getByRole('tab', { name: '默认筛选', exact: true }),
    history: page.getByRole('tab', { name: '已保存报告', exact: true }),
  };
}

test('statistics preferences distinguish an incomplete response from the all filter and retry reads only', async ({ page, context }) => {
  const calls: string[] = [];
  await page.route(preferences, route => {
    calls.push(route.request().method());
    return route.fulfill({ json: calls.length === 1 ? {} : { statisticsFilters: initial } });
  });
  const { task, source } = await open(context, page);
  await expect(page.getByRole('alert').filter({ hasText: '统计' })).toBeVisible();
  await expect(page.getByText('正在读取统计偏好…')).toHaveCount(0);
  await expect(task).toHaveCount(0);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(source).toContainText('Cloud');
  await expect(task).toContainText('全部事项');
  expect(calls).toEqual(['GET', 'GET']);
});

test('an uncertain statistics filter update keeps the draft and adopts only untouched remote fields', async ({ page, context }) => {
  const calls: string[] = [], writes: unknown[] = [];
  await page.route(preferences, route => {
    calls.push(route.request().method());
    if (route.request().method() === 'PATCH') {
      writes.push(route.request().postDataJSON());
      return route.fulfill({ json: writes.length === 1 ? {} : { success: true } });
    }
    return route.fulfill({ json: { statisticsFilters: calls.length === 1 ? initial : { ...initial, reportSource: 'local' } } });
  });
  const { task, source, button } = await open(context, page, 320);
  await task.press('Enter');
  await button('待办').click();
  await expect.poll(() => calls).toEqual(['GET', 'PATCH', 'GET']);
  await expect(page.getByText('默认筛选已保存', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('alert')).toContainText('草稿');
  await expect(page.getByRole('alert')).toHaveText('当前设置与草稿不同，请核对后再保存。');
  await expect(task).toContainText('待办');
  await expect(source).toContainText('Local');
  const save = button('保存默认筛选');
  await save.scrollIntoViewIfNeeded();
  await page.evaluate(() => document.fonts.ready);
  await diagnosticScreenshot(page, { path: test.info().outputPath('statistics-filters-320.png'), animations: 'disabled' });
  await save.click();
  await expect(page.getByText('默认筛选已保存', { exact: true })).toBeVisible();
  await expect(page.getByText('默认筛选已保存', { exact: true })).toHaveRole('status');
  await expect(save).toHaveCount(0);
  expect(writes).toEqual([
    { statisticsFilters: { taskType: 'todo', reportSource: 'cloud' } },
    { statisticsFilters: { taskType: 'todo', reportSource: 'local' } },
  ]);
});

test('statistics filter confirmation can recover from an interruption without repeating a write', async ({ page, context }) => {
  let reads = 0, writes = 0;
  await page.route(preferences, route => {
    if (route.request().method() === 'PATCH') { writes++; return route.abort(); }
    if (++reads === 2) return route.fulfill({ status: 503, json: { error: '合成核对中断' } });
    return route.fulfill({ json: { statisticsFilters: reads === 1 ? initial : { ...initial, taskType: 'todo' } } });
  });
  const { button, task } = await open(context, page, 1440);
  await task.click();
  await button('待办').click();
  const alert = page.getByRole('alert').filter({ hasText: '合成核对中断' });
  await expect(alert).toBeVisible();
  await expect(button('保存默认筛选')).not.toBeEnabled();
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(alert).toHaveCount(0);
  await expect(task).toContainText('待办');
  await expect(button('保存默认筛选')).toHaveCount(0);
  expect([reads, writes]).toEqual([3, 1]);
});

test('statistics tabs do not interpret a failed history as empty or clear the filter draft on return', async ({ page, context }) => {
  let reads = 0, writes = 0, lists = 0;
  await page.route(preferences, route => {
    if (route.request().method() === 'PATCH') {
      writes++;
      return route.fulfill({ status: 400, json: { error: '合成偏好暂不可用' } });
    }
    reads++;
    return route.fulfill({ json: { statisticsFilters: initial } });
  });
  await page.route(reports, route => route.fulfill({ json: ++lists === 1 ? {} : { reports: [] } }));
  const { button, task, history, filters } = await open(context, page, 768);
  await task.click();
  await button('日程').click();
  await expect(page.getByRole('alert')).toContainText('合成偏好暂不可用');
  await history.click();
  await expect(page.getByText('合成偏好暂不可用')).toHaveCount(0);
  await expect(page.getByRole('alert')).toContainText('报告');
  await expect(page.getByText('还没有已保存的报告。')).toHaveCount(0);
  await button('重新读取').press('Enter');
  await expect(page.getByText('还没有已保存的报告。')).toBeVisible();
  await expect(page.getByRole('region', { name: '已保存报告' })).toBeFocused();
  await filters.click();
  await expect.poll(() => reads).toBe(2);
  await expect(task).toContainText('日程');
  await button('取消').click();
  await expect(task).toContainText('全部事项');
  expect([writes, lists]).toEqual([1, 2]);
});

test('return to statistics ignores old filter selections until the new read completes', async ({ page, context }) => {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let reads = 0, writes = 0;
  await page.route(preferences, async route => {
    if (route.request().method() === 'PATCH') {
      writes++;
      return route.fulfill({ json: { success: true } });
    }
    if (++reads > 1) await held;
    return route.fulfill({ json: { statisticsFilters: reads === 1 ? initial : { ...initial, taskType: 'todo' } } });
  });
  await page.route(reports, route => route.fulfill({ json: { reports: [] } }));
  const { button, task, history, filters } = await open(context, page, 1440);
  await expect(task).toContainText('全部事项');
  await history.click();
  await expect(page.getByText('还没有已保存的报告。')).toBeVisible();
  await filters.click();
  try {
    await expect.poll(() => reads).toBe(2);
    await task.press('Enter');
    await expect(button('日程')).toBeDisabled();
  } finally { release(); }
  await expect(task).toContainText('待办');
  await expect(button('日程')).toBeEnabled();
  expect(writes).toBe(0);
});

test('confirm the changed filter separately and recheck once more before explicit save', async ({ context, page }) => {
  let current = initial;
  const writes: unknown[] = [];
  await page.route(preferences, route => {
    if (route.request().method() === 'PATCH') {
      writes.push(route.request().postDataJSON());
      if (writes.length === 1) {
        current = { ...initial, taskType: 'event' };
        return route.fulfill({ status: 503, json: { error: '暂时无法写入' } });
      }
      return route.fulfill({ json: { success: true } });
    }
    return route.fulfill({ json: { statisticsFilters: current } });
  });
  const { button, task, source } = await open(context, page);
  await task.press('Enter');
  await button('待办').press('Enter');
  await expect(task).toBeFocused();
  await expect(task).toContainText('最新值为“日程”');
  await expect(task).toContainText('待办');
  const save = button('保存默认筛选');
  await expect(save).toBeDisabled();
  await task.press('Enter');
  await button('待办').press('Enter');
  await expect(save).toBeEnabled();
  current = { ...current, reportSource: 'local' };
  await save.press('Enter');
  await expect(source).toContainText('Local');
  await expect(task).toContainText('待办');
  expect(writes).toHaveLength(1);
  await save.press('Enter');
  await expect(page.getByText('默认筛选已保存', { exact: true })).toBeVisible();
  await expect(page.getByText('默认筛选已保存', { exact: true })).toHaveRole('status');
  await expect(task).toBeFocused();
  expect(writes).toEqual([
    { statisticsFilters: { taskType: 'todo', reportSource: 'cloud' } },
    { statisticsFilters: { taskType: 'todo', reportSource: 'local' } },
  ]);
});

test('statistics recheck an interrupted save on return without accepting a late receipt', async ({ context, page }) => {
  let release!: () => void, done!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const settled = new Promise<void>(resolve => { done = resolve; });
  let reads = 0, writes = 0;
  await page.route(preferences, async route => {
    if (route.request().method() === 'PATCH') {
      writes++;
      await held;
      try { await route.fulfill({ json: { success: true } }); }
      finally { done(); }
      return;
    }
    reads++;
    return route.fulfill({ json: { statisticsFilters: reads === 1 ? initial : { ...initial, reportSource: 'local' } } });
  });
  await page.route(reports, route => route.fulfill({ json: { reports: [] } }));
  const { button, task, source, history, filters } = await open(context, page, 430);
  await task.click();
  await button('待办').click();
  try {
    await expect.poll(() => writes).toBe(1);
    await history.click();
    await expect(page.getByText('还没有已保存的报告。')).toBeVisible();
    await filters.click();
    await expect(source).toContainText('Local');
    await expect(task).toContainText('待办');
    await expect(button('保存默认筛选')).toBeEnabled();
  } finally { release(); }
  await settled;
  await button('取消').click();
  await expect(task).toContainText('全部事项');
  await expect(source).toContainText('Local');
  await expect(page.getByText('默认筛选已保存', { exact: true })).toHaveCount(0);
  expect([reads, writes]).toEqual([2, 1]);
});

for (const width of [320, 1440]) test('statistics can discard a local draft when offline at ' + width, async ({ context, page }) => {
  const calls: string[] = [];
  const interrupted = width === 1440;
  await page.addInitScript(() => localStorage.setItem('theme', 'dark'));
  await page.route(reports, route => route.fulfill({ json: { reports: [] } }));
  await page.route(preferences, route => {
    calls.push(route.request().method());
    if (route.request().method() === 'PATCH') {
      return interrupted ? route.abort() : route.fulfill({ status: 400, json: { error: '请选择其他值' } });
    }
    if (calls.length === 3) return route.fulfill({ status: 503, json: { error: '合成离线' } });
    return route.fulfill({ json: { statisticsFilters: calls.length === 1 ? initial : { ...initial, taskType: 'event' } } });
  });
  const { button, task, history, filters } = await open(context, page, width);
  await task.press('Enter');
  await button('待办').press('Enter');
  if (!interrupted) {
    await expect(page.getByRole('alert')).toContainText('请选择其他值');
    await history.click();
    await expect(page.getByText('还没有已保存的报告。')).toBeVisible();
    await filters.click();
  }
  const alert = page.getByRole('alert').filter({ hasText: '合成离线' });
  await expect(alert).toContainText('上次确认于');
  if (interrupted) await expect(alert).toContainText('已保留草稿');
  await expect(task).toContainText('待办');
  await expect(button('保存默认筛选')).toBeDisabled();
  const cancel = button('取消');
  await expect(cancel).toBeEnabled();
  await cancel.scrollIntoViewIfNeeded();
  await page.evaluate(() => document.fonts.ready);
  await diagnosticScreenshot(page, { path: test.info().outputPath('statistics-offline-dark-' + width + '.png'), animations: 'disabled' });
  await cancel.press('Enter');
  await expect(task).toBeFocused();
  await expect(task).toContainText('全部事项');
  await expect(button('保存默认筛选')).toHaveCount(0);
  await expect(alert).toBeVisible();
  await expect(alert).not.toContainText('已保留草稿');
  if (interrupted) await expect(alert).toContainText('保存结果尚未确认');
  else await expect(alert).not.toContainText('保存结果尚未确认');
  await task.press('Enter');
  await expect(button('日程')).toBeDisabled();
  await task.press('Enter');
  expect(calls).toEqual(['GET', 'PATCH', 'GET']);
  if (interrupted) await page.evaluate(() => window.dispatchEvent(new Event('online')));
  else await button('重新读取').press('Enter');
  await expect(task).toContainText('日程');
  if (!interrupted) await expect(page.getByRole('region', { name: '默认筛选条件' })).toBeFocused();
  await expect(alert).toHaveCount(0);
  await expect(page.getByText('默认筛选已保存', { exact: true })).toHaveCount(0);
  expect(calls).toEqual(['GET', 'PATCH', 'GET', 'GET']);
});
