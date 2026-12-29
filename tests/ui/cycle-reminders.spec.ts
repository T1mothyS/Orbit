import { checkAlert } from './contrast';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { fixtureToken } from './auth-fixture';
import { diagnosticScreenshot } from './visual-check';

const base = 'http://127.0.0.1:4187';
const endpoint = '/api/cycle-reminders';
const revision = 'a'.repeat(64);
const sample = {
  id: 'cycle-ui', type: 'generic', name: '每月读书', enabled: true, timezone: 'Asia/Shanghai', revision,
  currentCycle: { id: 'reading', taskId: 'cycle-ui', status: 'pending', dueDate: '2032-12-01' },
  config: {
    templateKey: 'custom', reminderOffsets: [1], reminderTime: '10:00', actionGuide: '读完第一章', priority: 'medium',
    rule: { frequency: 'monthly', anchorDate: '2032-10-01', dayOfMonth: 1, interval: 1, advancePolicy: 'calendar' },
  },
};

async function setup(context: BrowserContext, page: Page, width = 390, theme = 'light') {
  const token = await fixtureToken(context, 'preview-guards@example.invalid');
  await context.addInitScript(([t, mode]) => {
    localStorage.setItem('aicalendar_token', t);
    localStorage.setItem('theme', mode);
  }, [token, theme]);
  await page.setViewportSize({ width, height: width < 768 ? 844 : 900 });
  return { Authorization: 'Bearer ' + token };
}

async function capture(page: Page, name: string) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity)
      .map(a => a.finished.catch(() => {})));
  });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
  await diagnosticScreenshot(page, { path: test.info().outputPath(name + '.png'), animations: 'disabled' });
}

test('failed or malformed reminder reads do not advertise an empty list or missing deep link', async ({ page, context }) => {
  await setup(context, page, 320, 'dark');
  let reads = 0;
  await page.route('**' + endpoint, route => {
    if (++reads === 1) return route.fulfill({ status: 503, json: { error: '周期列表读取暂时中断' } });
    return route.fulfill({ json: reads === 2 ? { tasks: null } : { tasks: [] } });
  });
  await page.goto(base + '/reminders?task=absent');
  const area = page.locator('.reminder-content');
  const retry = area.getByRole('button', { name: '重新读取', exact: true });
  await expect(area.getByRole('alert')).toContainText('周期列表读取暂时中断');
  await expect(area).not.toContainText('不存在');
  await expect(area).not.toContainText('还没有周期提醒');
  await capture(page, 'read-failed-narrow');
  await retry.click();
  await expect(area.getByRole('alert')).toContainText('格式');
  await expect(area).not.toContainText('还没有周期提醒');
  await retry.click();
  await expect(area).toContainText('不存在');
  await expect(area).toContainText('还没有周期提醒');
  await expect(retry).toHaveCount(0);
  expect(reads).toBe(3);
});

test('reminder edit keeps a real stale draft separate from newer data until explicit save', async ({ context, page }) => {
  const headers = await setup(context, page);
  const created = await context.request.post(base + endpoint, { headers,
    data: { type: sample.type, name: '周期编辑冲突', config: sample.config } });
  expect(created.ok()).toBeTruthy();
  const { task } = await created.json();
  const url = base + endpoint + '/' + task.id;
  const writes: Array<Record<string, unknown>> = [];
  page.on('request', r => { if (r.url() === url && r.method() === 'PATCH') writes.push(r.postDataJSON()); });
  try {
    await page.goto(base + '/reminders?edit=' + task.id);
    const editor = page.getByRole('dialog', { name: '编辑周期提醒' });
    const name = editor.getByLabel('任务名称', { exact: true });
    const save = editor.getByRole('button', { name: '保存修改' });
    await name.fill('我刚编辑的名称');
    const remote = await context.request.patch(url, { headers, data: {
      name: '另一处修订的名称', config: { reminderTime: '17:35' }, expectedRevision: task.revision,
    } });
    expect(remote.ok()).toBeTruthy();
    const latest = (await remote.json()).task;
    const pending = page.waitForResponse(r => r.url() === url && r.request().method() === 'PATCH');
    await save.click();
    expect((await pending).status()).toBe(409);
    expect(writes).toEqual([expect.objectContaining({ expectedRevision: task.revision })]);
    await expect(name).toHaveValue('我刚编辑的名称');
    await expect(editor.getByRole('alert')).toContainText('已变化');
    await checkAlert(editor.getByRole('alert'), 'reminder');
    const compare = editor.getByRole('button', { name: '对照最新内容' });
    await compare.click();
    await expect(editor.getByRole('heading', { name: '对照最新内容' })).toBeFocused();
    await editor.getByRole('button', { name: '返回编辑' }).click();
    await expect(compare).toBeFocused();
    await expect(name).toHaveValue('我刚编辑的名称');
    await compare.click();
    await expect(editor).toContainText('另一处修订的名称');
    await expect(editor).toContainText('17:35');
    await capture(page, 'compare-edits');
    await editor.getByRole('button', { name: '保留我的任务名称' }).click();
    await editor.getByRole('button', { name: '更新草稿' }).click();
    await expect(editor.getByRole('status')).toBeFocused();
    await expect(name).toHaveValue('我刚编辑的名称');
    await expect(editor.getByLabel('提醒时间', { exact: true })).toHaveValue('17:35');
    expect(writes).toHaveLength(1);
    const final = page.waitForResponse(r => r.url() === url && r.request().method() === 'PATCH');
    await save.click();
    const response = await final;
    expect(response.ok()).toBeTruthy();
    expect(writes[1].expectedRevision).toBe(latest.revision);
    expect((await response.json()).task).toMatchObject({ name: '我刚编辑的名称', config: { reminderTime: '17:35' } });
    await expect(editor).toHaveCount(0);
    await expect(page.locator('#reminder-task-' + task.id)).toContainText('我刚编辑的名称');
  } finally {
    expect((await context.request.delete(url, { headers })).ok()).toBeTruthy();
  }
});

test('an explicit due-date change, pause and confirmed delete each use the displayed revision', async ({ context, page }) => {
  await setup(context, page, 1440, 'dark');
  let current = sample;
  let deleted = false, failedRead = false;
  const writes: Array<Record<string, unknown>> = [];
  await page.route('**' + endpoint, route => {
    if (failedRead) return route.fulfill({ status: 503, json: { error: '刷新暂不可用' } });
    return route.fulfill({ json: { tasks: deleted ? [] : [current] } });
  });
  await page.route('**' + endpoint + '/' + sample.id, route => {
    writes.push(route.request().postData() ? route.request().postDataJSON() : {});
    if (route.request().method() === 'DELETE') {
      deleted = true;
      return route.fulfill({ json: { success: true } });
    }
    if (writes.length === 1) {
      current = { ...current, revision: 'b'.repeat(64), currentCycle: { ...sample.currentCycle, dueDate: '2032-10-01' },
        config: { ...sample.config, reminderOffsets: [] } };
      failedRead = true;
    } else current = { ...current, revision: 'c'.repeat(64), enabled: false };
    return route.fulfill({ json: { task: current } });
  });
  await page.goto(base + '/reminders?edit=' + sample.id);
  const dialog = page.getByRole('dialog', { name: '编辑周期提醒' });
  await dialog.getByLabel('本期到期日', { exact: true }).fill('2032-10-01');
  await dialog.locator('.reminder-setup-more summary').click();
  await dialog.getByLabel('提前提醒天数', { exact: true }).fill('');
  await dialog.getByRole('button', { name: '保存修改' }).click();
  await expect(dialog).toHaveCount(0);
  expect(writes[0]).toMatchObject({ expectedRevision: revision, currentDueDate: '2032-10-01', config: { reminderOffsets: [] } });
  const card = page.locator('#reminder-task-' + sample.id);
  await expect(card).toContainText('2032.10.01');
  await expect(page.getByRole('alert')).toContainText('刷新暂不可用');
  await capture(page, 'read-after-write');
  failedRead = false;
  await page.getByRole('button', { name: '重新读取' }).click();
  await expect(page.getByText('刷新暂不可用', { exact: false })).toHaveCount(0);
  await card.getByRole('button', { name: '暂停周期提醒' }).click();
  await expect(card.getByRole('button', { name: '启用周期提醒' })).toBeEnabled();
  expect(writes[1]).toEqual({ enabled: false, expectedRevision: 'b'.repeat(64) });
  await card.getByRole('button', { name: '删除周期提醒' }).click();
  const confirmation = page.getByRole('dialog', { name: '删除周期事务及历史？' });
  expect(writes).toHaveLength(2);
  await confirmation.getByRole('button', { name: '删除周期事务', exact: true }).click();
  await expect(card).toHaveCount(0);
  expect(writes[2]).toEqual({ expectedRevision: 'c'.repeat(64) });
});

test('uncertain reminder creation requires an explicit read and recognition, never a reconnect write', async ({ page, context }) => {
  await setup(context, page, 430, 'dark');
  let posts = 0, reads = 0;
  await page.route('**' + endpoint, route => {
    if (route.request().method() === 'POST') {
      posts++;
      return route.fulfill({ json: { task: { ...sample, revision: 'broken' } } });
    }
    reads++;
    return route.fulfill({ json: { tasks: posts ? [sample] : [] } });
  });
  await page.goto(base + '/reminders');
  await page.getByRole('button', { name: '新建第一条提醒' }).click();
  const dialog = page.getByRole('dialog', { name: '新建周期提醒' });
  await dialog.getByRole('button', { name: '生活事务' }).click();
  await dialog.getByLabel('任务名称', { exact: true }).fill(sample.name);
  const submit = dialog.getByRole('button', { name: '创建提醒', exact: true });
  await submit.click();
  await expect(dialog.getByRole('alert')).toContainText('尚未确认');
  await expect(submit).toBeDisabled();
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(dialog.getByLabel('任务名称', { exact: true })).toHaveValue(sample.name);
  await dialog.getByRole('button', { name: '核对提醒' }).click();
  await expect(dialog).toContainText(sample.currentCycle.dueDate);
  await expect(submit).toBeDisabled();
  await checkAlert(dialog.getByRole('alert'), 'reminder');
  await capture(page, 'uncertain-create');
  await dialog.getByRole('button', { name: '已找到这条提醒' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('#reminder-task-' + sample.id)).toContainText(sample.name);
  expect({ reads, posts }).toEqual({ reads: 2, posts: 1 });
});

test('reminder history rejects a mismatched period, reconnect reads only once and never invents a missing task', async ({ page, context }) => {
  await setup(context, page, 768);
  let lists = 0, history = 0;
  await page.route('**' + endpoint, route => {
    lists++;
    return route.fulfill({ json: { tasks: [sample] } });
  });
  await page.route('**' + endpoint + '/' + sample.id + '/history', route => {
    history++;
    return route.fulfill({ json: { history: [{
      ...sample.currentCycle, taskId: history === 1 ? 'other' : sample.id, periodStart: '2032-11-01',
    }] } });
  });
  await page.goto(base + '/reminders?task=' + sample.id + '&cycle=' + sample.currentCycle.id);
  await expect(page.getByRole('alert')).toContainText('格式');
  await expect(page.locator('.reminder-content')).not.toContainText('已定位周期');
  await page.evaluate(() => {
    window.dispatchEvent(new Event('online'));
    window.dispatchEvent(new Event('online'));
  });
  await expect(page.locator('.reminder-content')).toContainText('已定位周期：2032-11-01 — 2032-12-01');
  await expect(page.locator('.reminder-content').getByRole('alert')).toHaveCount(0);
  expect({ lists, history }).toEqual({ lists: 2, history: 2 });
});

test('legacy reminder edit preserves the rule anchor and validates offsets before writing', async ({ page, context }) => {
  await setup(context, page, 390);
  const { revision: _omitted, ...legacy } = sample;
  let body: Record<string, unknown> | undefined;
  await page.route('**' + endpoint, route => route.fulfill({ json: { tasks: [legacy] } }));
  await page.route('**' + endpoint + '/' + sample.id, route => {
    body = route.request().postDataJSON();
    return route.fulfill({ json: { task: { ...legacy, ...body } } });
  });
  await page.goto(base + '/reminders?edit=' + sample.id);
  const dialog = page.getByRole('dialog', { name: '编辑周期提醒' });
  await expect(dialog.getByRole('button', { name: 'SIM 卡' })).toBeDisabled();
  await expect(dialog.getByLabel('本期到期日', { exact: true })).toHaveValue(sample.currentCycle.dueDate);
  await dialog.locator('.reminder-setup-more summary').click();
  const offsets = dialog.getByLabel('提前提醒天数', { exact: true });
  const save = dialog.getByRole('button', { name: '保存修改' });
  for (const value of ['30, -1', '3,0.5', '7,期', '366']) {
    await offsets.fill(value);
    await save.click();
    await expect(offsets).toBeFocused();
    await expect(offsets).toHaveAttribute('aria-invalid', 'true');
    expect(body).toBeUndefined();
  }
  await offsets.fill('，7, 1 7，');
  await save.click();
  await expect(dialog).toHaveCount(0);
  expect(body).toEqual({ name: sample.name, type: sample.type, config: { ...sample.config, reminderOffsets: [7, 1] } });
});

test('an unconfirmed delete closes the old confirmation and blocks changes until the list is checked', async ({ context, page }) => {
  await setup(context, page, 390);
  let reads = 0;
  const writes: unknown[] = [];
  const remote = { ...sample, name: '另一处调整的新名称', revision: 'e'.repeat(64) };
  await page.route('**' + endpoint, route => {
    reads++;
    if (reads === 2) return route.fulfill({ status: 503, json: { error: '暂时无法核对' } });
    return route.fulfill({ json: { tasks: writes.length === 2 ? [] : [reads === 1 ? sample : remote] } });
  });
  await page.route('**' + endpoint + '/' + sample.id, route => {
    writes.push(route.request().postDataJSON());
    if (writes.length === 1) return route.fulfill({ status: 504, json: { error: 'gateway timeout' } });
    return route.fulfill({ json: { success: true } });
  });
  await page.goto(base + '/reminders');
  const card = page.locator('#reminder-task-' + sample.id);
  const remove = card.getByRole('button', { name: '删除周期提醒' });
  const dialog = page.getByRole('dialog', { name: '删除周期事务及历史？' });
  const confirm = dialog.getByRole('button', { name: '删除周期事务', exact: true });
  await remove.click(); await confirm.click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('.reminder-content').getByRole('alert')).toContainText('暂时无法核对');
  await expect(remove).toBeDisabled();
  await expect(card.getByRole('button', { name: '暂停周期提醒' })).toBeDisabled();
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(card).toContainText(remote.name);
  expect(writes).toEqual([{ expectedRevision: sample.revision }]);
  await remove.click();
  await expect(dialog).toContainText(remote.name);
  await confirm.click();
  await expect(card).toHaveCount(0);
  expect(writes).toEqual([{ expectedRevision: sample.revision }, { expectedRevision: remote.revision }]);
});

test('a gateway error cannot authorize a second reminder creation before checking', async ({ context, page }) => {
  await setup(context, page);
  let posts = 0;
  await page.route('**' + endpoint, route => {
    if (route.request().method() === 'POST') {
      posts++;
      return route.fulfill({ status: 502, json: { error: 'upstream gateway failure' } });
    }
    return route.fulfill({ json: { tasks: [] } });
  });
  await page.goto(base + '/reminders');
  await page.getByRole('button', { name: '新建第一条提醒' }).click();
  const dialog = page.getByRole('dialog', { name: '新建周期提醒' });
  const save = dialog.getByRole('button', { name: '创建提醒' });
  await dialog.getByLabel('任务名称', { exact: true }).fill('回执核对');
  await save.click();
  await expect(dialog.getByRole('alert')).toContainText('结果尚未确认');
  await expect(save).toBeDisabled();
  await dialog.getByRole('button', { name: '核对提醒' }).click();
  await expect(dialog.getByRole('alert')).toContainText('未找到同名');
  await expect(save).toBeDisabled();
  await dialog.getByRole('button', { name: '确认未创建，继续编辑' }).click();
  await expect(save).toBeEnabled();
  expect(posts).toBe(1);
});

test.describe('reminder picker dates', () => {
  test.use({ timezoneId: 'America/Los_Angeles' });
  test('an open calendar follows the task day across midnight without moving focus or changing the draft', async ({ context, page }) => {
    await setup(context, page, 390, 'dark');
    const day = '2032-12-31', next = '2033-01-01';
    await page.clock.setFixedTime(new Date(day + 'T23:59:58+14:00'));
    await page.route('**' + endpoint, route => route.fulfill({ json: { tasks: [{
      ...sample, timezone: 'Pacific/Kiritimati', currentCycle: { ...sample.currentCycle, dueDate: day },
    }] } }));
    await page.goto(base + '/reminders');
    await page.getByRole('button', { name: '标记完成', exact: true }).click();
    const form = page.getByRole('dialog', { name: '登记完成' });
    const field = form.getByLabel('实际完成日期', { exact: true });
    await expect(field).toHaveValue(day);
    await form.getByRole('button', { name: '选择实际完成日期' }).click();
    const popup = page.getByRole('dialog', { name: '选择实际完成日期' });
    const active = popup.getByRole('button', { name: day });
    await expect(active).toBeFocused();
    await expect(active).toHaveAttribute('aria-current', 'date');
    await active.press('ArrowLeft');
    const previous = popup.getByRole('button', { name: '2032-12-30' });
    await expect(previous).toBeFocused();
    await page.clock.setFixedTime(new Date(next + 'T00:00:01+14:00'));
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(popup.getByRole('button', { name: next })).toHaveAttribute('aria-current', 'date');
    await expect(active).not.toHaveAttribute('aria-current', 'date');
    await expect(previous).toBeFocused();
    await expect(field).toHaveValue(day);
    await capture(page, 'task-midnight');
    await page.keyboard.press('Escape');
    await expect(popup).toHaveCount(0);
    await expect(field).toHaveValue(day);
    await form.getByRole('button', { name: '选择账单日期（可选）' }).click();
    const bill = page.getByRole('dialog', { name: '选择账单日期（可选）' });
    await expect(bill.getByRole('button', { name: next })).toBeFocused();
    await expect(bill.getByRole('button', { name: next })).toHaveAttribute('aria-current', 'date');
    await bill.getByRole('button', { name: next }).click();
    await expect(form.getByLabel('账单日期（可选）', { exact: true })).toHaveValue(next);
  });

  test('opening the editor refreshes its marker even before the next timer fires', async ({ context, page }) => {
    await setup(context, page, 320);
    await page.clock.setFixedTime(new Date('2032-02-29T23:45:00+08:00'));
    await page.route('**' + endpoint, route => route.fulfill({ json: { tasks: [sample] } }));
    await page.goto(base + '/reminders');
    const create = page.getByRole('button', { name: '新建提醒', exact: true });
    await expect(create).toBeVisible();
    await page.clock.setFixedTime(new Date('2032-03-01T00:05:00+08:00'));
    await create.click();
    const form = page.getByRole('dialog', { name: '新建周期提醒' });
    await form.getByRole('button', { name: '生活事务', exact: true }).click();
    await expect(form.getByLabel('本期到期日', { exact: true })).toHaveValue('2032-03-01');
    await form.getByRole('button', { name: '选择本期到期日' }).click();
    const today = page.getByRole('dialog', { name: '选择本期到期日' }).getByRole('button', { name: '2032-03-01' });
    await expect(today).toBeFocused();
    await expect(today).toHaveAttribute('aria-current', 'date');
    await capture(page, 'editor-small');
  });

  test('a new reminder reflects the Shanghai date even when the task list is empty', async ({ context, page }) => {
    await setup(context, page, 1440);
    await page.clock.setFixedTime(new Date('2032-03-01T00:05:00+08:00'));
    await page.route('**' + endpoint, route => route.fulfill({ json: { tasks: [] } }));
    await page.goto(base + '/reminders');
    await page.getByRole('button', { name: '新建第一条提醒', exact: true }).click();
    const form = page.getByRole('dialog', { name: '新建周期提醒' });
    for (const [template, field] of [['生活事务', '本期到期日'], ['SIM 卡', '上一次有效操作日期']]) {
      await form.getByRole('button', { name: template, exact: true }).click();
      await expect(form.getByLabel(field, { exact: true })).toHaveValue('2032-03-01');
      await form.getByRole('button', { name: '选择' + field }).click();
      const picker = page.getByRole('dialog', { name: '选择' + field });
      await expect(picker.getByRole('button', { name: '2032-03-01' })).toHaveAttribute('aria-current', 'date');
      await page.keyboard.press('Escape');
      await expect(picker).toHaveCount(0);
    }
  });
});
