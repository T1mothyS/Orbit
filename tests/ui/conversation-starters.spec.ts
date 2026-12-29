import { test, expect } from '@playwright/test';
import { diagnosticScreenshot } from './visual-check';
import { base, endpoint, list, main, other, input, prepare, readyComposer } from './conversation-fixture';

const history = base + '/api/ai-schedule/history?*';
const draftKey = 'orbit-draft:preview-guards:primary';

for (const [kind, width, starter] of [
  ['plain', 390, '随手记一笔'],
  ['missing revision', 1440, '安排日程'],
] as const) {
  test('a first starter preserves the existing draft with ' + kind + ' storage', async ({ page, context }) => {
    const { errors, writes } = await prepare(page, context, width);
    const text = '旧草稿内容\n第二行文字';
    const stored = kind === 'plain' ? text : JSON.stringify({ format: 2, text, images: [] });
    await context.addInitScript(([key, value]) => {
      if (!sessionStorage.getItem(key)) sessionStorage.setItem(key, value);
    }, [draftKey, stored]);
    await page.route(endpoint, route => route.fulfill({ json: list }));
    await page.route(history, route => route.fulfill({ json: { messages: [], requests: [], nextBefore: null } }));
    await page.goto(base + '/assistant?conversation=primary');
    await expect(input(page)).toHaveValue(text);
    const empty = page.getByRole('region', { name: '你好，我是 Orbit' });
    await empty.getByRole('button', { name: new RegExp(starter) }).click();
    const active = kind === 'plain' ? page.getByRole('textbox', { name: '记事输入框' }) : input(page);
    await expect(active).toBeFocused();
    await expect(active).toHaveValue(text);
    await empty.getByRole('button', { name: /梳理今天/ }).click();
    await expect(input(page)).toHaveValue(text);
    await expect(page.getByRole('button', { name: /移除引用：(打卡|日程)/ })).toHaveCount(2);
    const saved = await page.evaluate(key => sessionStorage.getItem(key), draftKey);
    expect(saved && JSON.parse(saved)).toMatchObject({ format: 2, text });
    expect(errors).toEqual([]);
    expect(writes).toEqual([]);
  });
}

for (const outcome of ['list', 'error', 'list during refresh'] as const) {
  test('clearing a conversation ignores an earlier attachment ' + outcome, async ({ page, context }) => {
    const { errors, writes } = await prepare(page, context, 1440);
    const collection = endpoint + '/' + main.id + '/attachments';
    const stale = {
      id: 'cleared', conversationId: main.id, name: '已清除.txt', size: 4, mime: 'text/plain', state: 'ready', sent: false,
    };
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let finishRefresh!: () => void;
    const refreshing = new Promise<void>(resolve => { finishRefresh = resolve; });
    let waiting = false;
    let reads = 0, deletes = 0;
    await page.route(collection, async route => {
      reads++;
      await gate;
      await route.fulfill(outcome === 'error' ? { status: 503, json: { error: '过期的附件读取错误' } }
        : { json: { attachments: [stale] } });
    });
    await page.route(endpoint, route => route.fulfill({ json: list }));
    await page.route(history, async route => {
      if (route.request().method() === 'DELETE') {
        deletes++;
        return route.fulfill({ json: { success: true } });
      }
      if (outcome === 'list during refresh' && deletes) {
        waiting = true;
        await refreshing;
      }
      const messages = deletes ? [] : [{ id: 'prior', role: 'assistant', text: '准备清空的合成历史' }];
      return route.fulfill({ json: { messages, requests: [], nextBefore: null } });
    });
    try {
      await page.goto(base + '/assistant?conversation=primary');
      await expect(page.getByText('准备清空的合成历史')).toBeVisible();
      await expect.poll(() => reads).toBe(1);
      await input(page).fill('清空前未发送的文字');
      const tools = page.getByRole('button', { name: '更多功能', exact: true });
      const files = page.getByRole('button', { name: '图片与文件', exact: true });
      if (outcome === 'error') {
        await tools.click();
        await expect(files).toBeDisabled();
        await page.getByRole('button', { name: '关闭更多功能' }).click();
        await expect(files).toHaveCount(0);
      }
      await page.getByRole('button', { name: '清空当前对话', exact: true }).click();
      const confirm = page.getByRole('button', { name: '清空对话', exact: true });
      await confirm.click();
      const returnList = async () => {
        const response = page.waitForResponse(collection);
        release();
        await (await response).finished();
      };
      if (outcome === 'list during refresh') {
        await expect.poll(() => waiting).toBe(true);
        await returnList();
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        await expect(page.locator('.orbit-attachments-composer')).toHaveCount(0);
        finishRefresh();
      }
      await expect(confirm).toHaveCount(0);
      await expect(page.getByText('准备清空的合成历史')).toHaveCount(0);
      expect(deletes).toBe(1);
      if (outcome !== 'list during refresh') await returnList();
      await tools.click();
      await expect(files).toBeEnabled();
      await page.getByRole('button', { name: '关闭更多功能' }).click();
      await expect(files).toHaveCount(0);
      await expect(page.locator('.orbit-attachments-composer')).toHaveCount(0);
      await expect(input(page)).toHaveValue('清空前未发送的文字');
      expect(reads).toBe(1);
      expect(errors).toEqual([]);
      expect(writes).toEqual([]);
    } finally {
      release();
      finishRefresh();
    }
  });
}

for (const operation of ['history', 'conversation'] as const) {
  test('an unconfirmed ' + operation + ' removal keeps the current conversation and draft', async ({ page, context }) => {
    const { errors, writes } = await prepare(page, context, 1440);
    const clear = operation === 'history';
    const row = clear ? main : other;
    const target = clear ? base + '/api/ai-schedule/history?conversationId=' + row.id : endpoint + '/' + row.id;
    const url = base + '/assistant?conversation=' + row.id;
    const receipts: string[] = [];
    const draft = '结果待核对时保留我的输入';
    await page.route(endpoint, route => route.fulfill({ json: list }));
    await page.route(endpoint + '/' + row.id + '/attachments', route => route.fulfill({ json: { attachments: [
      { id: 'pending', conversationId: row.id, name: '待发送.txt', size: 6, mime: 'text/plain', state: 'ready', sent: false },
    ] } }));
    await page.route(target, route => {
      if (route.request().method() !== 'DELETE') return route.fallback();
      receipts.push(route.request().url());
      return route.fulfill(clear ? { status: 202, json: { success: true } } : { json: { success: false } });
    });
    await page.goto(url);
    const attachment = page.locator('.orbit-attachments-composer');
    await expect(attachment).toContainText('待发送.txt');
    await expect(page.getByText('聊天内容可读')).toBeVisible();
    await input(page).fill(draft);
    if (clear) {
      await page.getByRole('button', { name: '清空当前对话', exact: true }).click();
    } else {
      const active = page.locator('#orbit-history .orbit-conversation-row[data-active]');
      await active.hover();
      await active.getByRole('button', { name: '对话操作：' + row.title }).click();
      await page.getByRole('menuitem', { name: '删除', exact: true }).click();
    }
    const dialog = page.getByRole('dialog', { name: clear ? '清空当前对话？' : '删除对话？', exact: true });
    await dialog.getByRole('button', { name: clear ? '清空对话' : '删除对话', exact: true }).click();
    await expect.poll(() => receipts).toEqual([target]);
    await expect(dialog).toContainText(/刷新.*核对/);
    const repeat = dialog.getByRole('button', { name: clear ? '清空对话' : '删除对话', exact: true });
    await expect(repeat).toBeDisabled();
    await page.keyboard.press('Enter');
    expect(receipts).toEqual([target]);
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(page).toHaveURL(url);
    await expect(page.getByText('聊天内容可读')).toBeVisible();
    await expect(input(page)).toHaveValue(draft);
    await expect(attachment).toContainText('待发送.txt');
    expect(receipts).toEqual([target]);
    expect(writes).toEqual(clear ? [] : ['DELETE /api/orbit/conversations/' + row.id]);
    expect(errors).toEqual([]);
  });
}

test.describe('phone composer with focused input', () => {
  test.use({ hasTouch: true });

  test('note label, model picker and attachment menu respond to the first tap without sending the draft', async ({ page, context }) => {
    const { errors, writes } = await prepare(page, context, 390);
    await readyComposer(page);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.route(endpoint, route => route.fulfill({ json: list }));
    await page.goto(base + '/assistant?conversation=primary');
    const command = input(page);
    const draft = '检查输入中的工具';
    const modes = page.getByRole('group', { name: '发送方式' });
    await command.fill(draft);
    await modes.getByRole('button', { name: '记事', exact: true }).tap();
    const note = page.getByRole('textbox', { name: '记事输入框', exact: true });
    const whole = page.getByRole('checkbox', { name: '整段保存' });
    const label = page.locator('label.orbit-composer-save-as-one');
    await expect(note).toBeFocused();
    await expect(whole).not.toBeChecked();
    const box = (await label.boundingBox())!;
    await label.tap({ position: { x: box.width - 16, y: box.height / 2 } });
    await expect(whole).toBeChecked();
    await expect(note).toBeFocused();
    await whole.press('Space');
    await expect(whole).not.toBeChecked();
    await expect(whole).toBeFocused();
    await note.focus();
    await modes.getByRole('button', { name: '指令', exact: true }).tap();
    await expect(command).toBeFocused();
    await page.getByRole('button', { name: /^切换模型 · 合成模型/ }).tap();
    const chooser = page.getByRole('dialog', { name: '切换模型', exact: true });
    await expect(chooser).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(chooser).toHaveCount(0);
    await command.focus();
    await page.getByRole('button', { name: '更多功能', exact: true }).tap();
    const files = page.getByRole('button', { name: '图片与文件', exact: true });
    await expect(files).toBeEnabled();
    const picker = page.waitForEvent('filechooser');
    await files.tap();
    await (await picker).setFiles([]);
    await expect(files).toHaveCount(0);
    await expect(command).toHaveValue(draft);
    await expect(page.locator('.orbit-attachments-composer')).toHaveCount(0);
    expect(errors).toEqual([]);
    expect(writes).toEqual([]);
  });
});

test('a clear confirmation cannot follow browser Back to a different conversation', async ({ page, context }) => {
  const { errors, writes } = await prepare(page, context, 1440);
  const changes: string[] = [];
  await page.route(endpoint, route => route.fulfill({ json: list }));
  await page.route(history, route => {
    const request = route.request();
    const id = new URL(request.url()).searchParams.get('conversationId');
    if (request.method() === 'DELETE') {
      changes.push(String(id));
      return route.fulfill({ json: { success: true, deleted: true } });
    }
    return route.fulfill({ json: { messages: [{ id: 'm-' + id, role: 'assistant', text: '对话内容 ' + id }] } });
  });
  const first = base + '/assistant?conversation=' + main.id;
  await page.goto(first);
  await expect(page.getByText('对话内容 ' + main.id)).toBeVisible();
  await input(page).fill('主对话的文字');
  await page.locator('#orbit-history').getByRole('button', { name: other.title, exact: true }).click();
  await expect(page).toHaveURL(base + '/assistant?conversation=' + other.id);
  await expect(page.getByText('对话内容 ' + other.id)).toBeVisible();
  await input(page).fill('另一段草稿');
  const clear = page.getByRole('button', { name: '清空当前对话', exact: true });
  const confirm = page.getByRole('button', { name: '清空对话', exact: true });
  await clear.click();
  await expect(confirm).toBeEnabled();
  await page.goBack();
  await expect(page).toHaveURL(first);
  await expect(page.getByText('对话内容 ' + main.id)).toBeVisible();
  if (await confirm.isVisible()) await confirm.click();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  expect(changes).toEqual([]);
  await expect(confirm).toHaveCount(0);
  await expect(input(page)).toHaveValue('主对话的文字');
  await page.goForward();
  await expect(page.getByText('对话内容 ' + other.id)).toBeVisible();
  await expect(input(page)).toHaveValue('另一段草稿');
  await expect(confirm).toHaveCount(0);
  expect(changes).toEqual([]);
  expect(errors).toEqual([]);
  expect(writes).toEqual([]);
});

test('deleting a selected conversation keeps the attachment cleanup warning on return', async ({ page, context }) => {
  const { errors, writes } = await prepare(page, context, 1440);
  let removed = false;
  await page.route(endpoint, route => route.fulfill({ json: removed ? { conversations: [main] } : list }));
  await page.route(endpoint + '/' + other.id, route => {
    if (route.request().method() !== 'DELETE') return route.fallback();
    removed = true;
    return route.fulfill({ json: { success: true, attachmentCleanupPending: true } });
  });
  await page.goto(base + '/assistant?conversation=' + other.id);
  await expect(page.getByText('聊天内容可读')).toBeVisible();
  const active = page.locator('#orbit-history .orbit-conversation-row[data-active]');
  await active.hover();
  await active.getByRole('button', { name: '对话操作：' + other.title }).click();
  await page.getByRole('menuitem', { name: '删除', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '删除对话？' });
  await dialog.getByRole('button', { name: '删除对话', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(base + '/assistant?conversation=' + main.id);
  await expect(page.getByText('聊天内容可读')).toBeVisible();
  const message = page.getByRole('alert').filter({ hasText: '对话已删除，部分附件文件清理失败' });
  await expect(message).toBeVisible();
  await message.getByRole('button', { name: '关闭提示' }).click();
  await expect(message).toHaveCount(0);
  await expect(input(page)).toBeFocused();
  expect(errors).toEqual([]);
  expect(writes).toEqual(['DELETE /api/orbit/conversations/' + other.id]);
});

test('a pending clear stays on its original target until the reply, even after Back', async ({ page, context }) => {
  const { errors, writes } = await prepare(page, context, 1440);
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const changes: string[] = [];
  await page.route(endpoint, route => route.fulfill({ json: list }));
  await page.route(history, async route => {
    const request = route.request();
    const id = new URL(request.url()).searchParams.get('conversationId');
    if (request.method() === 'DELETE') {
      changes.push(String(id));
      await pending;
      return route.fulfill({ status: 400, json: { error: '对话正在处理任务' } });
    }
    return route.fulfill({ json: { messages: [{ id: 'm-' + id, role: 'assistant', text: '仍在处理 ' + id }] } });
  });
  const url = base + '/assistant?conversation=' + main.id;
  try {
    await page.goto(url);
    await expect(page.getByText('仍在处理 ' + main.id)).toBeVisible();
    await input(page).fill('主对话未提交的文字');
    await page.locator('#orbit-history').getByRole('button', { name: other.title, exact: true }).click();
    await expect(page.getByText('仍在处理 ' + other.id)).toBeVisible();
    await page.getByRole('button', { name: '清空当前对话', exact: true }).click();
    const prompt = page.getByRole('dialog', { name: '清空当前对话？' });
    await prompt.getByRole('button', { name: '清空对话', exact: true }).click();
    await expect.poll(() => changes).toEqual([other.id]);
    await page.goBack();
    await expect(page).toHaveURL(url);
    await expect(prompt).toBeVisible();
    await expect(prompt.getByRole('button', { name: '取消', exact: true })).toBeDisabled();
    release();
    await expect(prompt).toHaveCount(0);
    const warning = page.getByRole('alert').filter({ hasText: '请返回原对话核对' });
    await expect(warning).toBeVisible();
    await expect(page.getByText('仍在处理 ' + main.id)).toBeVisible();
    const dismiss = warning.getByRole('button', { name: '关闭', exact: true });
    for (const [width, height] of [[1440, 900], [768, 1024], [430, 932], [390, 844], [320, 640]]) {
      await page.emulateMedia({ colorScheme: width === 390 || width === 768 ? 'dark' : 'light' });
      await page.setViewportSize({ width, height });
      await expect(warning).toBeInViewport({ ratio: 1 });
      await expect(input(page)).toBeInViewport({ ratio: 1 });
      await dismiss.click({ trial: true });
      if (width <= 430) {
        const target = await dismiss.boundingBox();
        expect(target?.width).toBeGreaterThanOrEqual(44);
        expect(target?.height).toBeGreaterThanOrEqual(44);
      }
      await expect.poll(async () => {
        const banner = await warning.boundingBox();
        const composer = await input(page).boundingBox();
        return !!banner && !!composer && banner.y + banner.height <= composer.y;
      }).toBe(true);
      await diagnosticScreenshot(page, { path: test.info().outputPath('pending-clear-' + width + '.png'), animations: 'disabled' });
    }
    await dismiss.click();
    await expect(warning).toHaveCount(0);
    await expect(page.getByRole('button', { name: '历史对话', exact: true })).toBeFocused();
    await expect(input(page)).toHaveValue('主对话未提交的文字');
    await expect(page.getByText('仍在处理 ' + main.id)).toBeVisible();
    expect(changes).toEqual([other.id]);
    expect(errors).toEqual([]);
    expect(writes).toEqual([]);
  } finally {
    release();
  }
});
