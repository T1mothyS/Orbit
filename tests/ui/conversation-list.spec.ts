import { test, expect } from '@playwright/test';
import { diagnosticScreenshot } from './visual-check';
import { base, endpoint, main, other, list, input, prepare } from './conversation-fixture';

for (const [name, status, json, width] of [
  ['missing array', 200, {}, 320],
  ['no main list', 200, { conversations: [] }, 1440],
  ['partial page', 206, list, 390],
] as const) {
  test(`conversation list recovers in place after ${name} without first selecting a conversation`, async ({ page, context }) => {
    const { errors, writes } = await prepare(page, context, width);
    let recover = false;
    await page.route(endpoint, route => route.fulfill(recover ? { json: list } : { status, json }));
    await page.goto(base + '/assistant');
    const failure = page.getByRole('alert').filter({ hasText: '对话列表' });
    await expect(failure).toBeVisible();
    await expect(input(page)).toBeDisabled();
    await expect(page).toHaveURL(base + '/assistant');
    if (width === 320) await diagnosticScreenshot(page, { path: test.info().outputPath('conversation-retry-320.png'), animations: 'disabled' });
    recover = true;
    if (width === 390) await page.evaluate(() => window.dispatchEvent(new Event('online')));
    else await failure.getByRole('button', { name: '重试', exact: true }).press('Enter');
    await expect(page).toHaveURL(base + '/assistant?conversation=primary');
    await expect(input(page)).toBeEnabled();
    await expect(failure).toHaveCount(0);
    await expect(page.getByText('聊天内容可读')).toBeVisible();
    expect(errors).toEqual([]);
    expect(writes).toEqual([]);
  });
}

test('a selected conversation has one initial list read and a partial refresh cannot replace the prior titles', async ({ context, page }) => {
  const { errors, writes } = await prepare(page, context, 1440);
  let initial = 0, stale = false, recover = false;
  await page.route(endpoint, route => {
    if (stale && !recover) return route.fulfill({ status: 206, json: { conversations: [main] } });
    if (!stale) initial++;
    return route.fulfill({ json: recover ? { conversations: [main, { ...other, title: '已确认新标题' }] } : list });
  });
  await page.goto(base + '/assistant?conversation=album');
  const history = page.locator('#orbit-history');
  await expect(history.getByText(other.title)).toBeVisible();
  await expect(page.getByText('聊天内容可读')).toBeVisible();
  expect(initial).toBe(1);
  await input(page).fill('保留我的草稿');
  stale = true;
  const alert = history.getByRole('alert');
  await expect(alert).toContainText('上次读取于');
  await expect(history.getByText(other.title)).toBeVisible();
  await expect(input(page)).toHaveValue('保留我的草稿');
  recover = true;
  await alert.getByRole('button', { name: '重试', exact: true }).click();
  await expect(history.getByText('已确认新标题')).toBeVisible();
  await expect(input(page)).toHaveValue('保留我的草稿');
  await expect(page).toHaveURL(base + '/assistant?conversation=album');
  expect(errors).toEqual([]);
  expect(writes).toEqual([]);
});

test('a confirmed new conversation is selected even when its subsequent list read fails', async ({ context, page }) => {
  const { errors, writes } = await prepare(page, context, 1440);
  let created = false, retry = false;
  const conversation = { id: 'new', title: '新内容', is_main: 0 };
  await page.route(endpoint, route => {
    if (route.request().method() === 'POST') {
      created = true;
      return route.fulfill({ json: { conversation } });
    }
    if (!created) return route.fulfill({ json: list });
    if (!retry) return route.fulfill({ status: 503, json: { error: '列表暂不可用' } });
    return route.fulfill({ json: { conversations: [main, conversation, other] } });
  });
  await page.goto(base + '/assistant?conversation=album');
  const history = page.locator('#orbit-history');
  await expect(history.getByText(other.title)).toBeVisible();
  await input(page).fill('相册草稿');
  await history.getByRole('button', { name: '新对话', exact: true }).click();
  await expect(page).toHaveURL(base + '/assistant?conversation=new');
  await expect(history.getByRole('alert')).toContainText('对话列表');
  await expect(input(page)).toHaveValue('');
  retry = true;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(history.getByText(conversation.title)).toBeVisible();
  await history.getByText(other.title).click();
  await expect(input(page)).toHaveValue('相册草稿');
  expect(errors).toEqual([]);
  expect(writes).toEqual(['POST /api/orbit/conversations']);
});

test('a list read started before a conversation change cannot roll back the confirmed list', async ({ page, context }) => {
  const { errors, writes } = await prepare(page, context, 1440);
  let started!: () => void, release!: () => void, settled!: () => void;
  const pending = new Promise<void>(resolve => { started = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const done = new Promise<void>(resolve => { settled = resolve; });
  const latest = { id: 'new', title: '刚刚新建的对话', is_main: 0 };
  let slow = false, created = false;
  await page.route(endpoint, async route => {
    const req = route.request();
    if (req.method() === 'POST') {
      created = true;
      return route.fulfill({ json: { conversation: latest } });
    }
    if (created) return route.fulfill({ json: { conversations: [main, latest, other] } });
    if (!slow) return route.fulfill({ json: list });
    slow = false;
    const finished = (result: typeof req) => {
      if (req !== result) return;
      page.off('requestfailed', finished);
      page.off('requestfinished', finished);
      settled();
    };
    page.on('requestfailed', finished);
    page.on('requestfinished', finished);
    started();
    await gate;
    return route.fulfill({ json: { conversations: [main, { ...other, title: '迟到的旧标题' }] } });
  });
  try {
    await page.goto(base + '/assistant?conversation=album');
    const history = page.locator('#orbit-history');
    await expect(history.getByText(other.title)).toBeVisible();
    slow = true;
    await pending;
    await history.getByRole('button', { name: '新对话', exact: true }).click();
    await expect(page).toHaveURL(base + '/assistant?conversation=new');
    await expect(history.getByText(latest.title)).toBeVisible();
    release();
    await done;
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(history.getByText('迟到的旧标题')).toHaveCount(0);
    await expect(history.getByText(latest.title)).toBeVisible();
    await expect(history.getByRole('alert')).toHaveCount(0);
    expect(writes).toEqual(['POST /api/orbit/conversations']);
    expect(errors).toEqual([]);
  } finally { release(); }
});

for (const width of [320, 1440]) {
  test('one conversation list notice follows the open history surface at ' + width, async ({ page, context }) => {
    const { errors, writes } = await prepare(page, context, width);
    let recover = false;
    await page.route(endpoint, route => route.fulfill(recover ? { json: list } : { status: 503, json: { error: '稍后再试' } }));
    await page.goto(base + '/assistant');
    const toggle = page.getByRole('button', { name: '历史对话', exact: true });
    const history = page.locator('#orbit-history');
    const notice = page.locator('[role="alert"]').filter({ hasText: '对话列表' });
    if (width === 320) await toggle.click();
    await expect(history.getByRole('alert')).toBeVisible();
    await expect(notice).toHaveCount(1);
    if (width === 320) await page.keyboard.press('Escape');
    else await page.getByRole('button', { name: '收起历史对话', exact: true }).press('Enter');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(notice).toHaveCount(1);
    await expect(history.locator('[role="alert"]')).toHaveCount(0);
    recover = true;
    await notice.getByRole('button', { name: '重试', exact: true }).press('Enter');
    await expect(page).toHaveURL(base + '/assistant?conversation=primary');
    await expect(input(page)).toBeEnabled();
    await expect(notice).toHaveCount(0);
    expect(errors).toEqual([]);
    expect(writes).toEqual([]);
  });
}

test('an explicit list of secondary conversations cannot become the default or replace confirmed titles', async ({ context, page }) => {
  const { errors, writes } = await prepare(page, context, 1440);
  let valid = false;
  await page.route(endpoint, route => route.fulfill({ json: valid ? { conversations: [other, main] }
    : { conversations: [{ ...other, title: '未核对标题' }] } }));
  await page.goto(base + '/assistant');
  const history = page.locator('#orbit-history');
  const notice = history.getByRole('alert');
  await expect(notice).toBeVisible();
  await expect(page).toHaveURL(base + '/assistant');
  await expect(history.getByText('未核对标题')).toHaveCount(0);
  valid = true;
  await notice.getByRole('button', { name: '重试', exact: true }).click();
  await expect(page).toHaveURL(base + '/assistant?conversation=primary');
  await expect(history.getByText(other.title)).toBeVisible();
  valid = false;
  await expect(notice).toContainText('上次读取于');
  await expect(history.getByText(other.title)).toBeVisible();
  await expect(history.getByText('未核对标题')).toHaveCount(0);
  await expect(page).toHaveURL(base + '/assistant?conversation=primary');
  expect(errors).toEqual([]);
  expect(writes).toEqual([]);
});

test('a failed reconnect can recover on the next online event without a current conversation', async ({ context, page }) => {
  const { errors, writes } = await prepare(page, context, 390);
  let calls = 0;
  await page.route(endpoint, route => route.fulfill(++calls > 2 ? { json: list } : { status: 503, json: {} }));
  await page.goto(base + '/assistant');
  await expect(page.getByRole('alert')).toContainText('对话列表');
  const finished = page.waitForEvent('requestfinished', req => req.url() === endpoint);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await finished;
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  expect(calls).toBe(2);
  await expect(page.getByRole('alert')).toContainText('对话列表');
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page).toHaveURL(base + '/assistant?conversation=primary');
  await expect(page.getByText('聊天内容可读')).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(errors).toEqual([]);
  expect(writes).toEqual([]);
});

test('a pre-change poll cannot mark an empty conversation read from stale unread counts', async ({ context, page }) => {
  const { errors, writes } = await prepare(page, context, 1440);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const calls: string[] = [];
  const stale = { ...main, unread: 3 };
  let pause = false, cleared = false;
  await page.route(endpoint + '/primary/read', route => route.fulfill({ json: { success: true } }));
  await page.route(endpoint, async route => {
    if (pause && !cleared) {
      pause = false;
      calls.push('old');
      await gate;
      return route.fulfill({ json: { conversations: [stale, other] } });
    }
    calls.push(cleared ? 'after' : 'initial');
    return route.fulfill({ json: list });
  });
  const changes: string[] = [];
  await page.route(base + '/api/ai-schedule/history?*', route => {
    const req = route.request();
    if (req.method() === 'DELETE') {
      changes.push(req.url());
      cleared = true;
      return route.fulfill({ json: { success: true } });
    }
    if (cleared) calls.push('empty-history');
    return route.fulfill({ json: { messages: cleared ? [] : [{ id: 'm', role: 'assistant', text: '本地演练消息' }] } });
  });
  try {
    await page.goto(base + '/assistant?conversation=primary');
    await expect(page.getByText('本地演练消息')).toBeVisible();
    pause = true;
    await expect.poll(() => calls).toContain('old');
    await page.getByRole('button', { name: '清空当前对话', exact: true }).click();
    await page.getByRole('button', { name: '清空对话', exact: true }).click();
    await expect.poll(() => calls).toContain('empty-history');
    release();
    await expect(page.getByText('本地演练消息')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '清空对话', exact: true })).toHaveCount(0);
    await expect.poll(() => calls).toContain('after');
    await expect(page.locator('#orbit-history em')).toHaveCount(0);
    expect(changes).toEqual([base + '/api/ai-schedule/history?conversationId=primary']);
    expect(errors).toEqual([]);
    expect(writes).toEqual([]);
  } finally { release(); }
});
