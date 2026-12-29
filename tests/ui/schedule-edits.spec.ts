import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { fixtureToken } from './auth-fixture';
import { diagnosticScreenshot } from './visual-check';

const base = 'http://127.0.0.1:4187';
async function setup(context: BrowserContext, page: Page, title: string, width: number) {
  const token = await fixtureToken(context, 'preview-guards@example.invalid');
  const headers = { Authorization: `Bearer ${token}` };
  await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  await page.setViewportSize({ width, height: width <= 390 ? 650 : 810 });
  const created = await context.request.post(base + '/api/schedules', { headers, data: {
    title, type: 'todo', is_unscheduled: true, calendar_id: 'personal', start_time: '2030-01-01T08:00:00',
    category: 'other', priority: 'medium', notes: '借阅清单', location: '南门',
  } });
  expect(created.ok()).toBe(true);
  const { schedule } = await created.json();
  const url = base + '/api/schedules/' + schedule.id;
  return {
    url,
    async current() {
      const res = await context.request.get(url, { headers });
      expect(res.ok()).toBe(true);
      return res.json();
    },
    async other(data: Record<string, unknown>) {
      const res = await context.request.put(url, { headers, data });
      expect(res.ok()).toBe(true);
    },
    async dispose() { expect((await context.request.delete(url, { headers })).ok()).toBe(true); },
  };
}

async function openTask(page: Page, title: string) {
  await page.goto(base + '/today');
  await page.getByRole('button', { name: '编辑待办：' + title, exact: true }).click();
  const editor = page.getByRole('dialog', { name: '编辑待办', exact: true });
  await expect(editor.getByLabel('日程标题', { exact: true })).toHaveValue(title);
  return editor;
}

test('Today keeps both drafts after a concurrent edit and compares against a fresh version on each save', async ({ context, page }) => {
  const title = '合成跨窗口待办';
  const task = await setup(context, page, title, 320);
  try {
    const initial = await task.current();
    const versions: string[] = [];
    page.on('request', request => {
      if (request.url() === task.url && request.method() === 'PUT') versions.push(request.postDataJSON().expectedState);
    });
    const editor = await openTask(page, title);
    const heading = editor.getByLabel('日程标题', { exact: true });
    const note = editor.getByPlaceholder('添加补充说明');
    const location = editor.getByPlaceholder('添加地点');
    const save = editor.getByRole('button', { name: '保存修改', exact: true });
    await heading.fill('借两本书');
    await note.fill('记得带卡');
    await task.other({ title: '归还旧书', location: '北门' });
    const v2 = await task.current();
    await save.click();
    await expect.poll(() => versions.length).toBe(1);
    expect(versions).toEqual([initial.expectedState]);
    const compare = editor.getByRole('button', { name: '对照最新内容', exact: true });
    await compare.click();
    const apply = editor.getByRole('button', { name: '更新草稿', exact: true });
    await expect(apply).toBeDisabled();
    expect((await task.current()).schedule).toMatchObject({ title: '归还旧书', location: '北门', notes: '借阅清单' });
    await expect(editor).toContainText('归还旧书');
    await expect(editor).toContainText('北门');
    await expect(editor).toContainText('记得带卡');
    await editor.getByRole('button', { name: '保留我的标题', exact: true }).click();
    await page.evaluate(() => document.fonts.ready);
    await diagnosticScreenshot(page, { path: test.info().outputPath('compare-320.png'), animations: 'disabled' });
    expect(await editor.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await apply.click();
    await expect(heading).toHaveValue('借两本书');
    await expect(note).toHaveValue('记得带卡');
    await expect(location).toHaveValue('北门');
    expect((await task.current()).schedule.title).toBe('归还旧书');
    expect(versions).toHaveLength(1);

    await task.other({ notes: '带两张读者证' });
    const v3 = await task.current();
    await save.click();
    await compare.click();
    expect((await task.current()).schedule).toMatchObject({ title: '归还旧书', location: '北门', notes: '带两张读者证' });
    await editor.getByRole('button', { name: '采用最新备注', exact: true }).click();
    await apply.click();
    await expect(note).toHaveValue('带两张读者证');
    await expect(heading).toHaveValue('借两本书');
    expect(versions).toEqual([initial.expectedState, v2.expectedState]);
    await save.click();
    await expect(editor).toHaveCount(0);
    expect(versions).toEqual([initial.expectedState, v2.expectedState, v3.expectedState]);
    expect((await task.current()).schedule).toMatchObject({
      title: '借两本书', notes: '带两张读者证', location: '北门', is_unscheduled: true,
    });
  } finally { await task.dispose(); }
});

test('an interrupted receipt is checked against the saved task with no second PUT', async ({ page, context }) => {
  const title = '合成写入核对';
  const task = await setup(context, page, title, 430);
  try {
    const editor = await openTask(page, title);
    let puts = 0, reads = 0;
    await page.route(task.url, async route => {
      if (route.request().method() === 'PUT') {
        puts++;
        const result = await route.fetch();
        expect(result.ok()).toBeTruthy();
        return route.abort();
      }
      if (++reads === 1) return route.fulfill({ status: 503, json: { error: '稍后再读' } });
      return route.continue();
    });
    await editor.getByLabel('日程标题', { exact: true }).fill('明早去借书');
    await editor.getByRole('button', { name: '保存修改', exact: true }).click();
    const check = editor.getByRole('button', { name: '核对日程', exact: true });
    await check.click();
    await expect.poll(() => reads).toBe(1);
    await expect(editor.getByRole('alert')).toContainText(/暂时无法核对|稍后再读/);
    await expect(editor.getByRole('button', { name: '保存修改' })).toHaveCount(0);
    await check.click();
    await expect(editor).toContainText('明早去借书');
    await editor.getByRole('button', { name: '已保存，关闭', exact: true }).click();
    await expect(editor).toHaveCount(0);
    await expect(page.getByRole('button', { name: '编辑待办：明早去借书' })).toBeVisible();
    expect([puts, reads]).toEqual([1, 2]);
  } finally { await task.dispose(); }
});

test('a list without a revision is checked before saving and an adopted remote title leaves no unsaved draft', async ({ page, context }) => {
  const title = '未带版本的列表';
  const task = await setup(context, page, title, 768);
  try {
    let reads = 0, puts = 0;
    await page.route(task.url, async route => {
      if (route.request().method() === 'PUT') { puts++; return route.continue(); }
      if (++reads === 2) return route.fulfill({ status: 503, json: { error: '未能读取' } });
      if (reads > 2) return route.continue();
      const { schedule } = await task.current();
      return route.fulfill({ json: { schedule } });
    });
    const editor = await openTask(page, title);
    const field = editor.getByLabel('日程标题', { exact: true });
    const save = editor.getByRole('button', { name: '保存修改', exact: true });
    await field.fill('我在修改标题');
    await task.other({ title: '另一窗口先改好的标题' });
    await save.click();
    await expect(editor.getByRole('alert')).toContainText('尚未提交');
    await expect(field).toHaveValue('我在修改标题');
    await save.click();
    const latest = editor.getByRole('button', { name: '采用最新标题', exact: true });
    await expect(latest).toBeVisible();
    expect([puts, reads]).toEqual([0, 3]);
    await latest.click();
    await expect(editor).toContainText('更新草稿后无需再次提交');
    await editor.getByRole('button', { name: '更新草稿' }).click();
    await expect(field).toHaveValue('另一窗口先改好的标题');
    await field.fill('临时输入又改回去');
    await field.fill('另一窗口先改好的标题');
    await page.keyboard.press('Escape');
    await expect(editor).toHaveCount(0);
    await expect(page.getByRole('dialog', { name: '放弃未保存的修改？' })).toHaveCount(0);
    expect(puts).toBe(0);
  } finally { await task.dispose(); }
});

test('a wrong edit receipt needs a versioned read and the unsaved merged draft remains protected', async ({ page, context }) => {
  const title = '版本不能消失';
  const task = await setup(context, page, title, 1440);
  try {
    const editor = await openTask(page, title);
    const initial = await task.current();
    let puts = 0, reads = 0;
    await page.route(task.url, async route => {
      if (route.request().method() === 'PUT') {
        puts++;
        return route.fulfill({ json: { schedule: initial.schedule } });
      }
      if (++reads === 1) return route.fulfill({ json: { schedule: initial.schedule } });
      return route.continue();
    });
    await editor.getByLabel('日程标题', { exact: true }).fill('不能直接重提');
    await editor.getByRole('button', { name: '保存修改', exact: true }).click();
    const check = editor.getByRole('button', { name: '核对日程', exact: true });
    await check.click();
    await expect(editor.getByRole('alert')).toContainText('缺少日程版本');
    await check.click();
    await editor.getByRole('button', { name: '更新草稿' }).click();
    await expect(editor.getByLabel('日程标题', { exact: true })).toHaveValue('不能直接重提');
    await page.keyboard.press('Escape');
    const discard = page.getByRole('dialog', { name: '放弃未保存的修改？' });
    await expect(discard.getByRole('button', { name: '取消' })).toBeFocused();
    await discard.getByRole('button', { name: '放弃修改' }).click();
    await expect(editor).toHaveCount(0);
    expect([puts, reads]).toEqual([1, 2]);
    expect((await task.current()).schedule.title).toBe(title);
  } finally { await task.dispose(); }
});

test('reconnecting retries only the failed comparison and a matching draft closes without discarding', async ({ page, context }) => {
  const title = '两个窗口改成同名';
  const task = await setup(context, page, title, 390);
  try {
    const editor = await openTask(page, title);
    let reads = 0, puts = 0;
    await page.route(task.url, route => {
      if (route.request().method() === 'PUT') { puts++; return route.continue(); }
      if (++reads === 1) return route.abort();
      return route.continue();
    });
    await editor.getByLabel('日程标题', { exact: true }).fill('同一标题');
    await task.other({ title: '同一标题' });
    await editor.getByRole('button', { name: '保存修改' }).click();
    await editor.getByRole('button', { name: '对照最新内容' }).click();
    await expect(editor.getByRole('alert')).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(editor.getByRole('heading', { name: '最新内容与草稿一致' })).toBeFocused();
    await expect(editor.getByRole('button', { name: '确认并关闭' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(editor).toHaveCount(0);
    await expect(page.getByRole('dialog', { name: '放弃未保存的修改？' })).toHaveCount(0);
    expect([puts, reads]).toEqual([1, 2]);
  } finally { await task.dispose(); }
});

test('checking a saved title after a later independent change does not suggest another save', async ({ page, context }) => {
  const title = '异步编辑同一待办';
  const task = await setup(context, page, title, 430);
  try {
    const editor = await openTask(page, title);
    let puts = 0;
    await page.route(task.url, async route => {
      if (route.request().method() !== 'PUT') return route.continue();
      puts++;
      expect((await route.fetch()).ok()).toBeTruthy();
      await task.other({ location: '东门', is_completed: true });
      return route.abort();
    });
    await editor.getByLabel('日程标题', { exact: true }).fill('同一修改已经落地');
    await editor.getByRole('button', { name: '保存修改' }).click();
    await editor.getByRole('button', { name: '核对日程' }).click();
    await expect(editor).toContainText('东门');
    await expect(editor).toContainText('已完成');
    await expect(editor).toContainText('无需再次提交');
    await expect(editor.getByRole('button', { name: '更新草稿' })).toHaveCount(0);
    await editor.getByRole('button', { name: '已保存，关闭' }).click();
    await expect(editor).toHaveCount(0);
    expect(puts).toBe(1);
    expect((await task.current()).schedule).toMatchObject({ title: '同一修改已经落地', location: '东门', is_completed: true });
  } finally { await task.dispose(); }
});
