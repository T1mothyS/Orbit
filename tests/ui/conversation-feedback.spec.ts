import { diagnosticScreenshot } from './visual-check';
import { test, expect, type Page } from '@playwright/test';
import { base, endpoint, list, input, prepare } from './conversation-fixture';

const path = '/api/ai-chat/confirm';
const title = '整理图书清单';
const timestamp = '2031-04-16T03:00:00.000Z';
const operation = { type: 'create', key: 'op1', title, startTime: '2031-04-17T10:00:00' };
const pending = { id: 'plan-result', role: 'assistant', type: 'plan', text: '请检查待确认项目', timestamp,
  plan: { id: 'p1', state: 'pending', revision: 3, warnings: [], operations: [operation] } };
const schedule = { id: 'reading', calendar_id: 'personal', type: 'event', title, priority: 'medium',
  category: 'other', start_time: operation.startTime, all_day: false, is_completed: false };
const receipt = { success: true, reply: '已安排阅读日程', changed: true, scheduleItems: [schedule],
  changedDetails: { created: [schedule], updated: [], deleted: [], recurring: [], failures: [] }, partial: false };
const done = { ...pending, text: receipt.reply, type: 'schedules', scheduleItems: receipt.scheduleItems, plan: undefined };

async function countChanges(page: Page) {
  await page.evaluate(() => {
    const root = document.body;
    root.dataset.dataChanges = '0';
    window.addEventListener('orbit:data-change', () => {
      root.dataset.dataChanges = String(Number(root.dataset.dataChanges) + 1);
    });
  });
}

for (const width of [390, 1440]) {
  test('a failed history refresh does not undo positive feedback after confirmation at ' + width, async ({ page, context }) => {
    const { errors, writes } = await prepare(page, context, width);
    const submitted: unknown[] = [];
    let recover = false;
    await page.route(endpoint, route => route.fulfill({ json: list }));
    await page.route(base + '/api/ai-schedule/history?*', route => route.fulfill(submitted.length && !recover
      ? { status: 503, json: { error: '历史暂时不可用' } }
      : { json: { messages: [submitted.length ? done : pending] } }));
    await page.route(base + path, route => {
      submitted.push({ method: route.request().method(), ...route.request().postDataJSON() });
      return route.fulfill({ json: receipt });
    });
    await page.goto(base + '/assistant?conversation=album');
    const confirm = page.getByRole('button', { name: '确认执行', exact: true });
    await expect(confirm).toBeVisible();
    await input(page).fill('继续保留的对话草稿');
    expect(submitted).toEqual([]);
    await countChanges(page);
    await confirm.press('Enter');
    const retry = page.getByRole('button', { name: '重试对话内容' });
    await expect(retry).toBeVisible();
    await expect(page.getByText(receipt.reply, { exact: true })).toBeVisible();
    await expect(confirm).toHaveCount(0);
    await expect(page.locator('body')).toHaveAttribute('data-data-changes', '1');
    await expect(page.getByText(/确认计划失败|历史暂时不可用/)).toHaveCount(0);
    await expect(input(page)).toHaveValue('继续保留的对话草稿');
    recover = true;
    await retry.click();
    await expect(retry).toHaveCount(0);
    await expect(page.getByText(receipt.reply, { exact: true })).toBeVisible();
    await expect(input(page)).toHaveValue('继续保留的对话草稿');
    await expect(page.locator('body')).toHaveAttribute('data-data-changes', '1');
    expect(submitted).toEqual([{ method: 'POST', planId: 'p1', expectedRevision: 3 }]);
    expect(errors).toEqual([]);
    expect(writes).toEqual([]);
  });
}

for (const result of ['unchanged', 'conflict'] as const) {
  test('a confirmation with ' + result + ' result never announces a schedule change', async ({ page, context }) => {
    const { errors, writes } = await prepare(page, context, 390);
    let submitted = 0;
    const conflict = result === 'conflict';
    const reply = '没有可执行的安排，请核对失败原因。';
    await page.route(endpoint, route => route.fulfill({ json: list }));
    await page.route(base + '/api/ai-schedule/history?*', route => route.fulfill(submitted && !conflict
      ? { status: 503, json: { error: '历史暂时不可用' } }
      : { json: { messages: [pending] } }));
    await page.route(base + path, route => {
      submitted++;
      return route.fulfill(conflict ? { status: 409, json: { error: '计划已更新，请刷新后操作' } }
        : { json: { success: true, partial: true, changed: false, scheduleItems: [], reply,
          changedDetails: { created: [], updated: [], deleted: [], recurring: [], failures: [{ index: 0, message: reply }] } } });
    });
    await page.goto(base + '/assistant?conversation=album');
    const confirm = page.getByRole('button', { name: '确认执行', exact: true });
    await expect(confirm).toBeVisible();
    await page.evaluate(() => window.addEventListener('orbit:data-change', () => {
      document.body.dataset.dataChanged = 'yes';
    }));
    await confirm.click();
    await expect(page.getByText(conflict ? '计划已更新，请刷新后操作' : reply, { exact: true })).toBeVisible();
    if (conflict) {
      await expect(confirm).toBeVisible();
    } else {
      await expect(page.getByRole('button', { name: '重试对话内容' })).toBeVisible();
      await expect(confirm).toHaveCount(0);
      await expect(page.getByText('历史暂时不可用')).toHaveCount(0);
    }
    await expect(page.locator('body')).not.toHaveAttribute('data-data-changed', 'yes');
    expect(submitted).toBe(1);
    expect(errors).toEqual([]);
    expect(writes).toEqual([]);
  });
}

const lookup = '/api/operations/ai-plan/p1';

test.describe('touch and keyboard verification', () => {
  test.use({ hasTouch: true });
  for (const kind of ['incomplete', 'interrupted', 'partial HTTP'] as const) {
    test('an ' + kind + ' confirmation stays pending until a matching record is read', async ({ page, context }) => {
      const width = kind === 'interrupted' ? 1440 : kind === 'incomplete' ? 320 : 390;
      const { errors, writes } = await prepare(page, context, width);
      const submitted: unknown[] = [], checks: string[] = [];
      const states = [
        { operationId: 'p1', state: 'durability_unknown' },
        { operationId: 'different', state: 'uncommitted' },
        { operationId: 'p1', state: 'committed', result: receipt },
      ];
      await page.route(endpoint, route => route.fulfill({ json: list }));
      await page.route(base + '/api/ai-schedule/history?*', route => route.fulfill({
        json: { messages: [checks.length === states.length ? done : pending] },
      }));
      await page.route(base + path, route => {
        submitted.push([route.request().method(), route.request().postDataJSON()]);
        if (kind === 'interrupted') return route.abort('failed');
        return route.fulfill(kind === 'partial HTTP' ? { status: 206, json: receipt } : { json: { reply: receipt.reply } });
      });
      await page.route(base + lookup, route => {
        const data = states[checks.length];
        checks.push(route.request().method());
        return route.fulfill({ json: data || {} });
      });
      await page.goto(base + '/assistant?conversation=album');
      const execute = page.getByRole('button', { name: '确认执行', exact: true });
      const check = page.getByRole('button', { name: '核对执行结果', exact: true });
      await expect(execute).toBeEnabled();
      await input(page).fill('今晚继续补充');
      await countChanges(page);
      await execute.press('Enter');
      await expect(check).toBeVisible({ timeout: 3000 });
      await expect(page.getByText(receipt.reply, { exact: true })).toHaveCount(0);
      const section = page.locator('.orbit-plan');
      await expect(section.getByRole('alert')).toContainText('执行结果尚未确认');
      await expect(section.getByRole('button', { name: /取消|编辑计划项|删除待创建条目/ })).toHaveCount(0);
      expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
      expect(await check.evaluate(el => el.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
      expect(await section.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      if (width === 320 || width === 1440) {
        await diagnosticScreenshot(page, { path: test.info().outputPath('verify-plan-' + width + '.png'), animations: 'disabled' });
      }
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      expect(checks).toEqual([]);
      for (let attempt = 1; attempt <= states.length; attempt++) {
        await expect(execute).toHaveCount(0);
        await expect(page.locator('body')).toHaveAttribute('data-data-changes', '0');
        const response = page.waitForResponse(r => r.url() === base + lookup);
        await check.press('Enter');
        await response;
        if (attempt < states.length) {
          await expect(check).toBeEnabled();
          await expect(section.getByRole('alert')).toContainText('仍未确认');
        }
        expect(checks).toHaveLength(attempt);
      }
      await expect(page.getByText(receipt.reply, { exact: true })).toBeVisible();
      await expect(check).toHaveCount(0);
      await expect(execute).toHaveCount(0);
      await expect(input(page)).toHaveValue('今晚继续补充');
      await expect(page.locator('body')).toHaveAttribute('data-data-changes', '1');
      expect(submitted).toEqual([['POST', { planId: 'p1', expectedRevision: 3 }]]);
      expect(checks).toEqual(['GET', 'GET', 'GET']);
      expect(writes).toEqual([]);
      expect(errors).toEqual([]);
    });
  }
});

test('only an explicit negative record and a fresh click can submit again', async ({ page, context }) => {
  const { errors, writes } = await prepare(page, context, 390);
  const changes: string[] = [];
  await page.route(endpoint, route => route.fulfill({ json: list }));
  await page.route(base + '/api/ai-schedule/history?*', route => route.fulfill({
    json: { messages: [changes.length === 3 ? done : pending] },
  }));
  await page.route(base + path, route => {
    changes.push(route.request().method());
    return changes.length === 1 ? route.fulfill({ status: 503, json: { error: '中断' } }) : route.fulfill({ json: receipt });
  });
  await page.route(base + lookup, route => {
    changes.push(route.request().method());
    return route.fulfill({ json: { state: 'uncommitted', operationId: 'p1' } });
  });
  await page.goto(base + '/assistant?conversation=album');
  const execute = page.getByRole('button', { name: '确认执行', exact: true });
  await execute.click();
  await page.getByRole('button', { name: '核对执行结果' }).click({ timeout: 3000 });
  await expect(page.getByRole('status').filter({ hasText: '计划未执行' })).toBeVisible();
  await expect(execute).toBeEnabled();
  expect(changes).toEqual(['POST', 'GET']);
  await execute.click();
  await expect(page.getByText(receipt.reply, { exact: true })).toBeVisible();
  expect(changes).toEqual(['POST', 'GET', 'POST']);
  expect(errors).toEqual([]);
  expect(writes).toEqual([]);
});

test('partial success still signals a change once and shows the remaining failure', async ({ page, context }) => {
  const { errors, writes } = await prepare(page, context, 768);
  const reply = '已执行一项，另一项未成功。';
  let confirmed = 0;
  const plan = { ...pending.plan, operations: [operation, { ...operation, key: 'op2', title: '另一个计划项' }] };
  await page.route(endpoint, route => route.fulfill({ json: list }));
  await page.route(base + '/api/ai-schedule/history?*', route => route.fulfill(confirmed
    ? { status: 503, json: { error: '稍后重试' } }
    : { json: { messages: [{ ...pending, plan }] } }));
  await page.route(base + path, route => {
    confirmed++;
    return route.fulfill({ json: { ...receipt, reply, partial: true,
      changedDetails: { ...receipt.changedDetails, failures: [{ index: 1, message: '未完成' }] } } });
  });
  await page.goto(base + '/assistant?conversation=album');
  const button = page.getByRole('button', { name: '确认执行', exact: true });
  await expect(button).toBeVisible();
  await countChanges(page);
  await button.click();
  await expect(page.getByText(reply, { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '重试对话内容' })).toBeVisible();
  await expect(page.locator('body')).toHaveAttribute('data-data-changes', '1');
  await expect(page.getByRole('button', { name: '核对执行结果' })).toHaveCount(0);
  expect(confirmed).toBe(1);
  expect(errors).toEqual([]);
  expect(writes).toEqual([]);
});

test('a local plan edit cannot submit the previous draft from the footer', async ({ page, context }) => {
  const { errors, writes } = await prepare(page, context, 390);
  await page.route(endpoint, route => route.fulfill({ json: list }));
  await page.route(base + '/api/ai-schedule/history?*', route => route.fulfill({ json: { messages: [pending] } }));
  await page.goto(base + '/assistant?conversation=album');
  await page.getByRole('button', { name: '编辑计划项 ' + title, exact: true }).click();
  const draft = page.getByRole('textbox', { name: '标题', exact: true });
  await draft.fill('仍在编辑中');
  const button = page.getByRole('button', { name: '确认执行', exact: true });
  await expect(button).toBeDisabled({ timeout: 3000 });
  await expect(page.getByText('请先结束编辑', { exact: true })).toBeVisible();
  await expect(draft).toHaveValue('仍在编辑中');
  await page.getByRole('button', { name: '取消编辑', exact: true }).click();
  await expect(button).toBeEnabled();
  expect(errors).toEqual([]);
  expect(writes).toEqual([]);
});

const timeline = base + '/api/ai-schedule/history?*';
async function startConfirmation(page: Page) {
  await page.route(endpoint, route => route.fulfill({ json: list }));
  await page.goto(base + '/assistant?conversation=album');
  const execute = page.getByRole('button', { name: '确认执行', exact: true });
  await expect(execute).toBeEnabled();
  await countChanges(page);
  await execute.click();
  return { execute, check: page.getByRole('button', { name: '核对执行结果', exact: true }),
    reply: page.getByText(receipt.reply, { exact: true }) };
}

for (const historyFirst of [true, false]) {
  test('a terminal history row does not silence verification ' + (historyFirst ? 'before' : 'after') + ' a broken response', async ({ page, context }) => {
    const { errors, writes } = await prepare(page, context, historyFirst ? 320 : 1440);
    const methods: string[] = [];
    const current = '重新整理读书清单';
    const history = { ...done, scheduleItems: [{ ...schedule, title: current }],
      plan: { ...pending.plan, state: 'completed', result: receipt } };
    let release = () => {};
    const finished = new Promise<void>(resolve => { release = resolve; });
    let visible = false;
    await page.route(timeline, route => route.fulfill({ json: { messages: [visible ? history : pending] } }));
    await page.route(base + path, async route => {
      methods.push(route.request().method());
      if (historyFirst) {
        visible = true;
        await finished;
      }
      await route.abort('failed');
    });
    await page.route(base + lookup, route => {
      methods.push(route.request().method());
      return route.fulfill({ json: { operationId: 'p1', state: 'committed', result: receipt } });
    });
    const { execute, check, reply } = await startConfirmation(page);
    if (!historyFirst) {
      await expect(check).toBeVisible();
      visible = true;
    }
    try { await expect(reply).toBeVisible(); }
    finally { release(); }
    await expect(check).toBeEnabled({ timeout: 3500 });
    const card = page.getByRole('button', { name: '打开日程详情：' + current, exact: true });
    await expect(card).toBeVisible();
    await diagnosticScreenshot(page, { path: test.info().outputPath('terminal-' + (historyFirst ? 320 : 1440) + '.png'), animations: 'disabled' });
    await expect(execute).toHaveCount(0);
    await expect(page.locator('body')).toHaveAttribute('data-data-changes', '0');
    expect(methods).toEqual(['POST']);
    await check.press('Enter');
    await expect(check).toHaveCount(0);
    await expect(page.locator('body')).toHaveAttribute('data-data-changes', '1');
    await expect(reply).toBeVisible();
    await expect(card).toBeVisible();
    expect(methods).toEqual(['POST', 'GET']);
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
}

test('paging after a failed refresh cannot revive an executed plan', async ({ page, context }) => {
  const { errors, writes } = await prepare(page, context, 390);
  const methods: string[] = [];
  const old = { id: 'old', role: 'user', type: 'text', text: '更早的问题', timestamp: '2031-04-15T03:00:00.000Z' };
  await page.route(timeline, route => {
    if (new URL(route.request().url()).searchParams.has('before')) {
      return route.fulfill({ json: { messages: [old], nextBefore: null, start: 'older' } });
    }
    if (methods.length) return route.fulfill({ status: 503, json: { error: '暂时不能读取' } });
    return route.fulfill({ json: { messages: [pending], nextBefore: 'previous', start: 'first' } });
  });
  await page.route(base + path, route => {
    methods.push(route.request().method());
    return route.fulfill({ json: receipt });
  });
  const { execute, reply } = await startConfirmation(page);
  await expect(page.getByRole('button', { name: '重试对话内容' })).toBeVisible();
  await expect(reply).toBeVisible();
  await page.getByRole('button', { name: '加载更早记录' }).click();
  await expect(page.getByText(old.text, { exact: true })).toBeVisible();
  await expect(execute).toHaveCount(0, { timeout: 3000 });
  await expect(reply).toBeVisible();
  await expect(page.locator('body')).toHaveAttribute('data-data-changes', '1');
  expect(methods).toEqual(['POST']);
  expect(writes).toEqual([]);
  expect(errors).toEqual([]);
});

test('a rapid second click after verification cannot submit the newly enabled plan', async ({ page, context }) => {
  const { errors, writes } = await prepare(page, context, 1440);
  const methods: string[] = [];
  await page.route(timeline, route => route.fulfill({ json: { messages: [methods.length === 3 ? done : pending] } }));
  await page.route(base + path, route => {
    methods.push(route.request().method());
    return methods.length === 1 ? route.abort() : route.fulfill({ json: receipt });
  });
  await page.route(base + lookup, route => {
    methods.push(route.request().method());
    return route.fulfill({ json: { operationId: 'p1', state: 'uncommitted' } });
  });
  const { execute, check, reply } = await startConfirmation(page);
  await check.scrollIntoViewIfNeeded();
  const box = (await check.boundingBox())!;
  const point = { x: box.x + box.width - 32, y: box.y + box.height / 2 };
  await page.mouse.click(point.x, point.y);
  await expect(execute).toBeEnabled();
  expect(await execute.evaluate((el, p) => el.contains(document.elementFromPoint(p.x, p.y)), point)).toBe(true);
  await page.mouse.down({ clickCount: 2 });
  await page.mouse.up({ clickCount: 2 });
  await expect(execute).toBeEnabled({ timeout: 2500 });
  await expect(page.getByRole('status').filter({ hasText: '计划未执行' })).toBeVisible({ timeout: 2500 });
  expect(methods).toEqual(['POST', 'GET']);
  await execute.click();
  await expect(reply).toBeVisible();
  expect(methods).toEqual(['POST', 'GET', 'POST']);
  expect(writes).toEqual([]);
  expect(errors).toEqual([]);
});
