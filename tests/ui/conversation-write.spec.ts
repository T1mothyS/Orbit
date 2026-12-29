import { answerConfirmation } from './confirmation';
import { expect, test, type Page } from '@playwright/test';
import { base, endpoint, list, prepare, input, other, readyComposer } from './conversation-fixture';
import { diagnosticScreenshot } from './visual-check';

const album = base + '/assistant?conversation=album';
const creation = { conversation: { id: 'new', title: '新内容', is_main: 0 } };
const createPath = 'POST /api/orbit/conversations';
const renamePath = 'PATCH /api/orbit/conversations/album';

for (const [name, status, json, width] of [
  ['partial', 206, creation, 320],
  ['known ID', 200, { conversation: other }, 1440],
  ['negative', 200, { success: false, ...creation }, 1440],
  ['no identifier', 200, { conversation: {} }, 390],
] as const) {
  test(`a ${name} creation receipt keeps the selected conversation and draft`, async ({ page, context }) => {
    const { errors, writes } = await prepare(page, context, width);
    await page.route(endpoint, route => route.fulfill(route.request().method() === 'POST' ? { status, json } : { json: list }));
    await page.goto(album);
    await input(page).fill('未发送的消息');
    const toggle = page.getByRole('button', { name: '历史对话', exact: true });
    if (width < 900) await toggle.click();
    const history = page.locator('#orbit-history');
    await expect(history.getByText(other.title)).toBeVisible();
    await history.getByRole('button', { name: '新对话', exact: true }).click();
    const alert = page.getByRole('alert').filter({ hasText: /核对.*对话/ });
    await expect(alert).toBeVisible();
    await expect(alert).toHaveCount(1);
    if (width === 320) await diagnosticScreenshot(page, { path: test.info().outputPath('create-320.png'), animations: 'disabled' });
    if (await history.isVisible() && width < 900) await page.keyboard.press('Escape');
    await expect(page).toHaveURL(album);
    await expect(input(page)).toHaveValue('未发送的消息');
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    expect(errors).toEqual([]);
    expect(writes).toEqual([createPath]);
  });
}

for (const [reason, status, title] of [
  ['partial result', 206, '下周有哪些计划'], ['different title', 200, creation.conversation.title],
] as const) {
  test('Home will not submit a message against a ' + reason, async ({ page, context }) => {
    const { errors, writes } = await prepare(page, context, 390);
    await readyComposer(page);
    await page.route(endpoint, route => route.fulfill(route.request().method() === 'POST'
      ? { status, json: { conversation: { ...creation.conversation, title } } } : { json: list }));
    await page.goto(base + '/');
    const field = page.locator('.home-composer input');
    await field.fill('下周有哪些计划');
    await field.press('Enter');
    await expect(page.getByRole('alert').filter({ hasText: /核对.*对话/ })).toBeVisible();
    await expect(field).toHaveValue('下周有哪些计划');
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(page.getByRole('button', { name: '发送给 Orbit', exact: true })).toBeEnabled();
    expect(writes).toEqual([createPath]);
    expect(errors).toEqual([]);
  });
}

test('Home dispatches once to the confirmed new conversation', async ({ page, context }) => {
  const { errors, writes } = await prepare(page, context, 390);
  await readyComposer(page);
  const title = '下周有哪些计划';
  await page.route(endpoint, route => route.fulfill(route.request().method() === 'POST'
    ? { json: { conversation: { ...creation.conversation, title } } } : { json: list }));
  await page.goto(base + '/');
  const field = page.locator('.home-composer input');
  await field.fill(title);
  const sent = page.waitForRequest(request => request.method() === 'POST'
    && request.url() === base + '/api/orbit/requests', { timeout: 5000 });
  await field.press('Enter');
  expect((await sent).postDataJSON()).toMatchObject({ conversationId: creation.conversation.id, text: title });
  expect(writes).toEqual([createPath, 'POST /api/orbit/requests']);
  expect(errors).toEqual([]);
});

async function edit(page: Page) {
  await page.goto(album);
  const active = page.locator('#orbit-history .orbit-conversation-row[data-active]');
  await active.hover();
  const menu = active.getByRole('button', { name: '对话操作：' + other.title });
  await expect(menu).toHaveCSS('pointer-events', 'auto');
  await menu.click();
  await page.getByRole('menuitem', { name: '重命名' }).click();
  const field = page.getByRole('textbox', { name: '对话名称' });
  await expect(field).toHaveValue(other.title);
  await field.fill('准备装订');
  return field;
}

for (const [name, status, json] of [
  ['missing', 200, {}], ['negative', 200, { success: false }], ['partial', 206, { success: true }],
] as const) {
  test(`a ${name} rename result preserves the typed name without an automatic resubmission`, async ({ page, context }) => {
    const { errors, writes } = await prepare(page, context, 1440);
    await page.route(endpoint, route => route.fulfill({ json: list }));
    await page.route(endpoint + '/album', route => route.fulfill({ json, status }));
    const field = await edit(page);
    await field.press('Enter');
    await expect(page.getByRole('alert').filter({ hasText: /核对.*对话/ })).toBeVisible();
    await expect(field).toHaveValue('准备装订');
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.getByRole('button', { name: '取消', exact: true }).click();
    await expect(field).toBeHidden();
    await expect(page).toHaveURL(album);
    expect(writes).toEqual([renamePath]);
    expect(errors).toEqual([]);
  });
}

test('a rename is single-flight and a failed list refresh does not undo the confirmed save', async ({ page, context }) => {
  const { errors, writes } = await prepare(page, context, 1440);
  let changed = false;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(endpoint, route => route.fulfill(changed
    ? { status: 503, json: { error: '暂不能读取' } } : { json: list }));
  await page.route(endpoint + '/album', async route => {
    await gate;
    changed = true;
    await route.fulfill({ json: { success: true } });
  });
  const field = await edit(page);
  try {
    await field.press('Enter');
    await expect.poll(() => writes.length).toBe(1);
    await expect(page.getByRole('button', { name: /保存中|保存/ })).toBeDisabled();
    await page.keyboard.press('Enter');
    expect(writes).toEqual([renamePath]);
  } finally { release(); }
  await expect(field).toBeHidden();
  await expect(page.locator('#orbit-history').getByRole('alert')).toContainText('对话列表');
  expect(writes).toEqual([renamePath]);
  expect(errors).toEqual([]);
});

test('Home explicitly checks ambiguous titles without selecting one or resending the message', async ({ page, context }) => {
  const { errors, writes } = await prepare(page, context, 320);
  const prompt = '下周有哪些计划';
  let readable = false;
  await page.route(endpoint, route => {
    if (route.request().method() === 'POST') return route.abort();
    if (!readable) return route.fulfill({ json: {} });
    return route.fulfill({ json: { conversations: [
      ...list.conversations,
      { id: 'prior', title: prompt, updated_at: '2026-09-05T01:05:04.000Z' },
      { id: 'latest', title: prompt, created_at: '2026-12-01T08:07:06.000Z', updated_at: '2026-12-01T08:07:07.000Z' },
    ] } });
  });
  await page.goto(base + '/');
  const field = page.locator('.home-composer input');
  await field.fill(prompt);
  await field.press('Enter');
  const check = page.getByRole('button', { name: '核对新对话' });
  await expect(check).toBeVisible();
  await field.press('Enter');
  await check.click();
  await expect(page.getByRole('alert').filter({ hasText: '读取失败' })).toBeVisible();
  readable = true;
  await check.click();
  await expect(page.getByText(/找到 2 条同名对话/)).toBeVisible();
  const matches = page.getByRole('list', { name: '同名对话' });
  await expect(matches.getByRole('listitem')).toHaveCount(2);
  await expect(matches.getByRole('listitem').filter({ hasText: prompt })).toHaveCount(2);
  await expect(matches.locator('time')).toHaveCount(2);
  await expect(matches.locator('time').first()).toHaveAttribute('datetime', '2026-09-05T01:05:04.000Z');
  await expect(matches.locator('time').last()).toHaveAttribute('datetime', '2026-12-01T08:07:06.000Z');
  await expect(matches.getByRole('link')).toHaveCount(0);
  await expect(matches.getByRole('button')).toHaveCount(0);
  await expect(field).toHaveValue(prompt);
  await diagnosticScreenshot(page, { path: test.info().outputPath('home-duplicate-320.png'), animations: 'disabled' });
  await page.setViewportSize({ width: 620, height: 320 });
  await expect(field).toBeInViewport({ ratio: 1 });
  await diagnosticScreenshot(page, { path: test.info().outputPath('home-duplicate-landscape.png'), animations: 'disabled' });
  await page.getByRole('button', { name: '确认是其他对话' }).click();
  await expect(check).toHaveCount(0);
  await expect(field).toHaveValue(prompt);
  await expect(page).toHaveURL(base + '/');
  expect(writes).toEqual([createPath]);
  expect(errors).toEqual([]);
});

test('only the current name on the selected row can resolve an unknown rename', async ({ page, context }) => {
  const { errors, writes } = await prepare(page, context, 1440);
  let result: 'before' | 'missing' | 'renamed' = 'before';
  await page.route(endpoint, route => route.fulfill({ json: result === 'before' ? list : { conversations: [
    list.conversations[0], { ...other, id: 'unrelated', title: '准备装订' },
    ...(result === 'renamed' ? [{ ...other, title: '准备装订' }] : []),
  ] } }));
  await page.route(endpoint + '/album', route => route.abort());
  const field = await edit(page);
  await field.press('Enter');
  const check = page.getByRole('button', { name: '核对名称' });
  await expect(check).toBeVisible();
  await expect(field).toHaveJSProperty('readOnly', true);
  result = 'missing';
  await check.click();
  await expect(page.getByRole('alert').filter({ hasText: '未能核对' })).toBeVisible();
  await expect(field).toHaveValue('准备装订');
  result = 'renamed';
  await check.click();
  await expect(field).toHaveCount(0);
  await expect(page.locator('#orbit-history [data-active]')).toContainText('准备装订');
  expect(writes).toEqual([renamePath]);
  expect(errors).toEqual([]);
});

test('a late list refresh after confirmed creation cannot pull the user away from the calendar', async ({ page, context }) => {
  const { errors, writes } = await prepare(page, context, 1440);
  let created = false, waiting = false;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(endpoint, async route => {
    if (route.request().method() === 'POST') {
      created = true;
      return route.fulfill({ json: creation });
    }
    if (!created) return route.fulfill({ json: list });
    waiting = true;
    await gate;
    await route.fulfill({ json: { conversations: [...list.conversations, creation.conversation] } });
  });
  try {
    await page.goto(album);
    await expect(page.locator('#orbit-history').getByText(other.title)).toBeVisible();
    await page.getByRole('button', { name: '新对话', exact: true }).click();
    await expect.poll(() => waiting).toBe(true);
    await page.getByRole('navigation', { name: '产品导航' }).getByRole('button', { name: '日程', exact: true }).click();
    await expect(page).toHaveURL(base + '/schedule');
  } finally { release(); }
  await expect(page.getByRole('button', { name: '添加日程', exact: true })).toBeVisible();
  await expect(page).toHaveURL(base + '/schedule');
  expect(writes).toEqual([createPath]);
  expect(errors).toEqual([]);
});

test('creation uncertainty leaves the mobile plan intact without reusing its discard confirmation', async ({ page, context }) => {
  const { errors, writes } = await prepare(page, context, 390);
  const plan = { id: 'draft', state: 'pending', revision: 2, warnings: [], operations: [
    { type: 'create', key: '0', title: '写明信片', startTime: '2032-10-20T09:00:00', scheduleType: 'event' },
  ] };
  await page.route(base + '/api/ai-schedule/history?*', route => route.fulfill({ json: {
    messages: [{ id: 'm1', role: 'assistant', type: 'plan', text: '待确认的安排', plan }],
  } }));
  await page.route(endpoint, route => route.fulfill(route.request().method() === 'POST'
    ? { status: 503, json: { error: '中断' } } : { json: list }));
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await page.goto(album);
  await button('编辑计划项 写明信片').click();
  const field = page.locator('.ai-plan-operation-editor').getByRole('textbox', { name: '标题', exact: true });
  await field.fill('保留填写');
  await button('历史对话').click();
  await answerConfirmation(page, true, () => button('新对话').click());
  await expect(field).toHaveValue('保留填写');
  await expect(page).toHaveURL(album);
  await button('历史对话').click();
  await expect(button('新对话')).toBeDisabled();
  await page.keyboard.press('Escape');
  await button('核对新对话').click();
  await expect(page.getByText(/没有找到同名对话/)).toBeVisible();
  await button('返回编辑').click();
  await expect(field).toHaveValue('保留填写');
  await button('历史对话').click();
  await expect(button('新对话')).toBeEnabled();
  expect(writes).toEqual([createPath]);
  expect(errors).toEqual([]);
});

test('an automatic first selection while creating still opens the confirmed conversation', async ({ page, context }) => {
  const { errors, writes } = await prepare(page, context, 1440);
  let releaseList!: () => void;
  let accept!: () => void;
  const start = new Promise<void>(resolve => { releaseList = resolve; });
  const receipt = new Promise<void>(resolve => { accept = resolve; });
  let created = false;
  await page.route(endpoint, async route => {
    if (route.request().method() === 'POST') {
      releaseList();
      await receipt;
      created = true;
      return route.fulfill({ json: creation });
    }
    await start;
    return route.fulfill({ json: created ? { conversations: [...list.conversations, creation.conversation] } : list });
  });
  try {
    await page.goto(base + '/assistant');
    await page.getByRole('button', { name: '新对话', exact: true }).click();
    await expect(page.getByRole('button', { name: other.title, exact: true })).toBeVisible();
  } finally {
    releaseList();
    accept();
  }
  await expect(page).toHaveURL(base + '/assistant?conversation=new');
  await expect(input(page)).toBeEnabled();
  await expect(page.locator('#orbit-history [data-active]')).toContainText(creation.conversation.title);
  expect(writes).toEqual([createPath]);
  expect(errors).toEqual([]);
});

test('a different remote name stays readable on mobile and requires a new save', async ({ page, context }) => {
  const { errors, writes } = await prepare(page, context, 320);
  let attempts = 0, name = other.title;
  const remote = 'A'.repeat(100);
  await page.route(endpoint, route => route.fulfill({ json: { conversations: [list.conversations[0], { ...other, title: name }] } }));
  await page.route(endpoint + '/album', route => {
    name = ++attempts === 1 ? remote : route.request().postDataJSON().title;
    return attempts === 1 ? route.abort() : route.fulfill({ json: { success: true } });
  });
  await page.goto(album);
  await page.getByRole('button', { name: '历史对话', exact: true }).click();
  await page.getByRole('button', { name: '对话操作：' + other.title }).click();
  await page.getByRole('menuitem', { name: '重命名' }).click();
  const field = page.getByRole('textbox', { name: '对话名称' });
  await expect(field).toBeInViewport();
  await field.fill('另一个名字');
  const save = page.getByRole('button', { name: '保存', exact: true });
  await save.click();
  await page.getByRole('button', { name: '核对名称', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: remote })).toBeInViewport({ ratio: 1 });
  await expect(field).toHaveValue('另一个名字');
  await expect(field).toBeEditable();
  await expect(save).toBeInViewport({ ratio: 1 });
  await diagnosticScreenshot(page, { path: test.info().outputPath('rename-320.png'), animations: 'disabled' });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  expect(writes).toEqual([renamePath]);
  await save.click();
  await expect(field).toHaveCount(0);
  expect(name).toBe('另一个名字');
  expect(writes).toEqual([renamePath, renamePath]);
  expect(errors).toEqual([]);
});

test('a delayed rename cannot be reopened or redirected from the history menu', async ({ page, context }) => {
  const { errors, writes } = await prepare(page, context, 1440);
  const second = { ...other, id: 'second', title: '公园里的鸟' };
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let saved = false;
  await page.route(endpoint, route => route.fulfill({ json: { conversations: [
    list.conversations[0], saved ? { ...other, title: '准备装订' } : other, second,
  ] } }));
  await page.route(endpoint + '/album', async route => {
    await gate;
    saved = true;
    await route.fulfill({ json: { success: true } });
  });
  const field = await edit(page);
  try {
    await expect(page.getByRole('menu')).toHaveCount(0);
    await field.press('Enter');
    await expect.poll(() => writes.length).toBe(1);
    for (const row of [other, second]) {
      const menu = page.getByRole('button', { name: '对话操作：' + row.title });
      await page.locator('#orbit-history .orbit-conversation-row').filter({ hasText: row.title }).hover();
      await expect(menu).toHaveCSS('pointer-events', 'auto');
      await menu.click();
      // The previous popup can still be leaving while the next one takes focus.
      const popup = page.getByRole('menu', { name: '对话操作：' + row.title, exact: true });
      await expect(menu).toHaveAttribute('aria-expanded', 'true');
      await expect(popup.and(page.locator(':focus-within'))).toBeVisible();
      const rename = page.getByRole('menuitem', { name: '重命名' });
      // An attempted second open used to strand the first form after success.
      if (await rename.isEnabled()) await rename.click();
      else await page.keyboard.press('Escape');
      await expect(popup).toHaveCount(0);
      await expect(menu).toHaveAttribute('aria-expanded', 'false');
      await expect(menu).toBeFocused();
      await expect(field).toBeDisabled();
      await expect(field).toHaveValue('准备装订');
    }
    await expect(page.getByRole('button', { name: '新对话', exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: second.title, exact: true })).toBeDisabled();
  } finally { release(); }
  await expect(field).toHaveCount(0);
  await expect(page.locator('#orbit-history [data-active]')).toContainText('准备装订');
  await expect(page.getByRole('button', { name: second.title, exact: true })).toBeEnabled();
  expect(writes).toEqual([renamePath]);
  expect(errors).toEqual([]);
});

test('a rejected creation is still reported after the initial default selection', async ({ page, context }) => {
  const { errors, writes } = await prepare(page, context, 1440);
  let releaseList!: () => void, reject!: () => void;
  const start = new Promise<void>(resolve => { releaseList = resolve; });
  const receipt = new Promise<void>(resolve => { reject = resolve; });
  await page.route(endpoint, async route => {
    if (route.request().method() === 'POST') {
      releaseList();
      await receipt;
      return route.fulfill({ status: 422, json: { error: '新对话名称不合要求' } });
    }
    await start;
    return route.fulfill({ json: list });
  });
  try {
    await page.goto(base + '/assistant');
    await page.getByRole('button', { name: '新对话', exact: true }).click();
    await expect(page.getByRole('button', { name: other.title, exact: true })).toBeVisible();
  } finally {
    releaseList();
    reject();
  }
  await expect(page).toHaveURL(base + '/assistant?conversation=primary');
  await expect(input(page)).toBeEnabled();
  const error = page.getByRole('alert').filter({ hasText: '新对话名称不合要求' });
  await expect(error).toBeVisible();
  await error.getByRole('button', { name: '关闭提示' }).click();
  await expect(error).toHaveCount(0);
  expect(writes).toEqual([createPath]);
  expect(errors).toEqual([]);
});
