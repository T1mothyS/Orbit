import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { fixtureToken } from './auth-fixture';
import { diagnosticScreenshot } from './visual-check';

const base = 'http://127.0.0.1:4187';
const list = '**/api/schedules/unscheduled';
const task = (id: string, title: string) => ({ id, title, calendar_id: 'personal', type: 'todo', priority: 'medium',
  category: 'other', is_unscheduled: true, is_completed: false, all_day: false, is_repeated: false,
  start_time: '2020-02-29T08:12:00', notes: '', reminders: [], updated_at: '2032-12-30T13:01:00Z' });

async function open(context: BrowserContext, page: Page, width: number, height: number) {
  const token = await fixtureToken(context, 'preview-guards@example.invalid');
  await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  await page.setViewportSize({ width, height });
  await page.goto(base + '/today');
  await page.getByRole('button', { name: '查看全部挂起待办', exact: true }).click();
  const drawer = page.getByRole('dialog', { name: '无固定期限待办', exact: true });
  await expect(drawer).toBeVisible();
  return drawer;
}

async function capture(page: Page, name: string) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity)
      .map(a => a.finished.catch(() => {})));
  });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await diagnosticScreenshot(page, { path: test.info().outputPath(name + '.png'), animations: 'disabled' });
}

test('suspended tasks never report zero or a filtered empty list before the first confirmed read', async ({ context, page }) => {
  let reads = 0;
  const errors: string[] = [];
  page.on('pageerror', problem => errors.push(problem.message));
  await page.route(list, route => {
    if (++reads === 1) return route.fulfill({ status: 503, json: { error: '待办暂不可用' } });
    if (reads === 2) return route.fulfill({ json: { schedules: [{ ...task('first', '旧数据'), is_unscheduled: false }] } });
    if (reads === 3) return route.fulfill({ json: { schedules: [{ ...task('first', '空行'), notes: {} }] } });
    return route.fulfill({ json: { schedules: [] } });
  });
  const drawer = await open(context, page, 320, 520);
  const retry = drawer.getByRole('button', { name: '重新加载', exact: true });
  await expect(drawer.getByRole('alert')).toContainText('待办暂不可用');
  await expect(drawer).not.toContainText(/没有符合条件|共 0 项|未完成 0 项|全部（0）/);
  await capture(page, 'drawer-unavailable');
  await expect(retry).toBeInViewport({ ratio: 1 });
  for (const total of [2, 3]) {
    await retry.click();
    await expect.poll(() => reads).toBe(total);
    await expect(drawer.getByRole('alert')).toBeVisible();
    await expect(drawer.getByRole('article')).toHaveCount(0);
  }
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(drawer.getByRole('alert')).toHaveCount(0);
  await expect(drawer).toContainText('共 0 项');
  expect(reads).toBe(4);
  expect(errors).toEqual([]);
});

test('suspended tasks verify a disconnected status change without reversing it on reconnect', async ({ context, page }) => {
  const current = task('saved', '交接书单');
  const other = task('keep', '准备晚餐');
  let reads = 0;
  const writes: unknown[] = [];
  await page.route(list, route => {
    if (++reads === 2) return route.fulfill({ status: 503, json: { error: '合成读回失败' } });
    return route.fulfill({ json: { schedules: [current, other] } });
  });
  await page.route('**/api/schedules/saved/toggle', route => {
    writes.push(route.request().postDataJSON());
    current.is_completed = true;
    return route.abort();
  });
  const drawer = await open(context, page, 390, 620);
  const input = drawer.getByPlaceholder('标题、描述或备注');
  await input.fill('书单');
  const complete = drawer.getByRole('button', { name: '标记完成：交接书单' });
  await complete.click();
  await expect.poll(() => reads).toBe(2);
  await expect(drawer).toContainText('上次更新');
  await expect(drawer).toContainText(/尚未确认|待核对/);
  await expect(complete).toBeDisabled();
  await expect(drawer.getByRole('article')).toHaveCount(1);
  await capture(page, 'drawer-stale');
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(drawer.getByRole('button', { name: '设为未完成：交接书单' })).toBeEnabled();
  await expect(input).toHaveValue('书单');
  await expect(drawer.getByRole('article')).toHaveCount(1);
  expect(writes).toEqual([{ completed: true }]);
  expect(reads).toBe(3);
});

test('suspended task history verifies the selected task and retries without an extra list read', async ({ context, page }) => {
  let reads = 0, histories = 0;
  const rows = [task('a', '取资料'), task('b', '还书')];
  await page.route(list, route => { reads++; return route.fulfill({ json: { schedules: rows } }); });
  await page.route('**/api/history?*', route => {
    if (new URL(route.request().url()).searchParams.get('sourceId') !== 'b') return route.continue();
    histories++;
    const history = { id: 'past', completedAt: '2030-10-10', reopenedAt: null, sourceType: 'schedule',
      sourceId: histories === 1 ? 'a' : 'b', note: histories === 1 ? '其他待办的记录' : '本次已还书' };
    return route.fulfill({ json: { completions: [history] } });
  });
  const drawer = await open(context, page, 768, 900);
  await drawer.getByRole('button', { name: '详情：还书', exact: true }).click();
  const detail = drawer.locator('.unscheduled-details');
  await expect(detail.getByRole('alert')).toBeVisible();
  await expect(detail).not.toContainText(/其他待办的记录|无完成记录/);
  await detail.getByRole('button', { name: '重新读取' }).click();
  await expect(detail).toContainText('本次已还书');
  expect([reads, histories]).toEqual([1, 2]);
});

test('suspended task editing rechecks the list version and retains other changes and the filter', async ({ context, page }) => {
  const original = task('shared', '归还书单');
  let current = { ...original, location: '南门' };
  const writes: Record<string, unknown>[] = [];
  let reads = 0;
  await page.route(list, route => route.fulfill({ json: { schedules: [current, task('skip', '买鲜花')] } }));
  await page.route('**/api/schedules/shared', route => {
    if (route.request().method() === 'PUT') {
      const fields = route.request().postDataJSON();
      writes.push(fields);
      current = { ...current, ...fields };
    } else reads++;
    return route.fulfill({ json: { schedule: current, expectedState: 'version-2' } });
  });
  const drawer = await open(context, page, 430, 520);
  const input = drawer.getByPlaceholder('标题、描述或备注');
  await input.fill('书单');
  await drawer.getByRole('button', { name: '更多操作：归还书单' }).click();
  await page.getByRole('menuitem', { name: '编辑', exact: true }).click();
  const editor = page.getByRole('dialog', { name: '编辑待办', exact: true });
  await editor.getByLabel('日程标题').fill('核对书单');
  current = { ...current, location: '北门', title: '图书馆书单' };
  const save = editor.getByRole('button', { name: '保存修改' });
  await save.click();
  const mine = editor.getByRole('button', { name: '保留我的标题' });
  await expect(mine).toBeVisible();
  expect(writes).toHaveLength(0);
  await mine.click();
  await editor.getByRole('button', { name: '更新草稿' }).click();
  await expect(editor.getByPlaceholder('添加地点')).toHaveValue('北门');
  await save.click();
  await expect(editor).toHaveCount(0);
  await expect(drawer.getByRole('button', { name: '详情：核对书单' })).toBeVisible();
  await expect(drawer.getByRole('article')).toHaveCount(1);
  await expect(input).toHaveValue('书单');
  expect([reads, writes.length]).toEqual([1, 1]);
  expect(writes[0]).toMatchObject({ expectedState: 'version-2', title: '核对书单', location: '北门', is_unscheduled: true });
});

test('suspended task actions remain reachable at low height with a long list', async ({ context, page }) => {
  const rows = Array.from({ length: 22 }, (_, index) => task('row-' + index, '第 ' + index + ' 本要归还的书'));
  await page.route(list, route => route.fulfill({ json: { schedules: rows } }));
  const drawer = await open(context, page, 667, 320);
  const last = drawer.getByRole('article').last().getByRole('button', { name: /^更多操作/ });
  await last.scrollIntoViewIfNeeded();
  await capture(page, 'drawer-landscape');
  await expect(last).toBeInViewport({ ratio: 1 });
  await last.press('Enter');
  const edit = page.getByRole('menuitem', { name: '编辑', exact: true });
  await expect(edit).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Escape');
  await expect(last).toBeFocused();
  await expect(drawer.getByRole('button', { name: '关闭', exact: true })).toBeInViewport({ ratio: 1 });
});

test('suspended task conflict cancellation cannot report an unknown write after a read-only comparison', async ({ context, page }) => {
  const row = task('returned', '另一个窗口的修改');
  let reads = 0, writes = 0;
  await page.route(list, route => ++reads === 1 ? route.fulfill({ json: { schedules: [row] } })
    : route.fulfill({ status: 503, json: { error: '未能刷新列表' } }));
  await page.route('**/api/schedules/returned', route => {
    if (route.request().method() !== 'GET') writes++;
    return route.fulfill({ json: { schedule: { ...row, title: '已经改过' }, expectedState: 'latest' } });
  });
  const drawer = await open(context, page, 320, 520);
  await drawer.getByRole('button', { name: /^更多操作/ }).click();
  await page.getByRole('menuitem', { name: '编辑', exact: true }).click();
  const edit = page.getByRole('dialog', { name: '编辑待办', exact: true });
  await edit.getByLabel('日程标题').fill('本窗口草稿');
  await edit.getByRole('button', { name: '保存修改' }).click();
  await expect(edit.getByRole('button', { name: '保留我的标题' })).toBeVisible();
  await edit.getByRole('button', { name: '取消', exact: true }).click();
  await page.getByRole('dialog', { name: '放弃未保存的修改？' }).getByRole('button', { name: '放弃修改' }).click();
  await expect(edit).toHaveCount(0);
  await expect(drawer.getByRole('alert')).toContainText('未能刷新列表');
  await expect(drawer.getByRole('alert')).not.toContainText('操作结果尚未确认');
  expect([reads, writes]).toEqual([2, 0]);
});

for (const compare of [false, true]) {
  test(`suspended task discards only real changes after ${compare ? 'accepting the latest title' : 'reverting'}`,
    async ({ context, page }) => {
      const row = task('unchanged', '送去图书馆');
      let reads = 0, writes = 0;
      await page.route(list, route => {
        reads++;
        return route.fulfill({ json: { schedules: [row] } });
      });
      await page.route('**/api/schedules/unchanged', route => {
        if (route.request().method() !== 'GET') writes++;
        row.title = '送到前台';
        return route.fulfill({ json: { schedule: row, expectedState: 'latest' } });
      });
      const drawer = await open(context, page, 390, 620);
      const edit = page.getByRole('dialog', { name: '编辑待办', exact: true });
      const enter = async () => {
        await drawer.getByRole('button', { name: /^更多操作/ }).click();
        await page.getByRole('menuitem', { name: '编辑', exact: true }).click();
        await expect(edit).toBeVisible();
      };
      const title = edit.getByLabel('日程标题');
      const cancel = edit.getByRole('button', { name: '取消', exact: true });
      await enter();
      if (!compare) {
        await cancel.click();
        await expect(edit).toHaveCount(0);
        await enter();
      }
      await title.fill('临时改动');
      if (compare) {
        await edit.getByRole('button', { name: '保存修改' }).click();
        await edit.getByRole('button', { name: '采用最新标题' }).click();
        await edit.getByRole('button', { name: '更新草稿' }).click();
        await expect(title).toHaveValue('送到前台');
      } else await title.fill(row.title);
      await cancel.click();
      await expect(edit).toHaveCount(0);
      await expect(page.getByRole('dialog', { name: '放弃未保存的修改？' })).toHaveCount(0);
      await expect(drawer.getByRole('button', { name: '详情：' + row.title })).toBeVisible();
      expect([reads, writes]).toEqual([compare ? 2 : 1, 0]);
    });
}

test('suspended task brings read failure and retry into view after a last-row action', async ({ context, page }) => {
  const rows = Array.from({ length: 22 }, (_, index) => task('book-' + String(index).padStart(2, '0'), '归还第 ' + index + ' 本书'));
  let reads = 0, writes = 0;
  await page.route(list, route => ++reads === 2 ? route.fulfill({ status: 503, json: { error: '未能读回' } })
    : route.fulfill({ json: { schedules: rows } }));
  await page.route('**/api/schedules/book-21/toggle', route => {
    writes++;
    rows[21].is_completed = true;
    return route.abort();
  });
  const drawer = await open(context, page, 667, 320);
  const last = drawer.getByRole('article').last().getByRole('button', { name: '标记完成：归还第 21 本书' });
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport({ ratio: 1 });
  await last.click();
  const alert = drawer.getByRole('alert');
  await expect(alert).toContainText('未能读回');
  await expect(last).toBeDisabled();
  const retry = alert.getByRole('button', { name: '重新加载' });
  await capture(page, 'drawer-landscape-warning');
  await expect(retry).toBeInViewport({ ratio: 1 });
  await retry.click();
  await expect(drawer.getByRole('button', { name: '设为未完成：归还第 21 本书' })).toBeEnabled();
  expect([reads, writes]).toEqual([3, 1]);
});

test('suspended task does not carry uncertainty into a later explicit rejection', async ({ context, page }) => {
  const row = task('next', '喝茶');
  let reads = 0;
  const writes: unknown[] = [];
  await page.route(list, route => ++reads === 3 ? route.fulfill({ status: 503, json: { error: '列表不可用' } })
    : route.fulfill({ json: { schedules: [row] } }));
  await page.route('**/api/schedules/next/toggle', route => {
    writes.push(route.request().postDataJSON());
    row.is_completed = true;
    return writes.length === 1 ? route.abort() : route.fulfill({ status: 409, json: { error: '不能重新打开' } });
  });
  const drawer = await open(context, page, 430, 640);
  await drawer.getByRole('button', { name: '标记完成：喝茶' }).click();
  await drawer.getByRole('button', { name: '设为未完成：喝茶' }).click();
  const alert = drawer.getByRole('alert');
  await expect(alert).toContainText('不能重新打开');
  await alert.getByRole('button', { name: '重新加载' }).click();
  await expect(alert).toContainText('列表不可用');
  await expect(alert).not.toContainText('操作结果尚未确认');
  expect(reads).toBe(3);
  expect(writes).toEqual([{ completed: true }, { completed: false }]);
});
