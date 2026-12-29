import { test, expect } from '@playwright/test';
import { base, endpoint, list, main, other, input, prepare } from './conversation-fixture';

const history = base + '/api/ai-schedule/history?*';
const primary = base + '/assistant?conversation=' + main.id;
const secondary = base + '/assistant?conversation=' + other.id;
const idFrom = (url: string) => new URL(url).searchParams.get('conversationId');
const message = (id: string) => ({ id: 'history-' + id, role: 'assistant', text: '保留内容 ' + id });
const file = (id: string) => ({
  id: 'file-' + id, conversationId: id, name: id + '.txt', size: 9, mime: 'text/plain', state: 'ready', sent: false,
});

function hold() {
  let release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  return { ready, release };
}

for (const result of ['accepted', 'cleanup pending', 'not confirmed'] as const) {
  test('a clear reply after Back respects both conversations, ' + result, async ({ page, context }) => {
    const { errors, writes } = await prepare(page, context, 1440);
    const changes: (string | null)[] = [];
    const reply = hold();
    let cleared = false;
    const isEmpty = (id: string) => cleared && id === other.id;
    await page.route(endpoint, route => route.fulfill({ json: list }));
    for (const { id } of list.conversations) {
      await page.route(endpoint + '/' + id + '/attachments', route =>
        route.fulfill({ json: { attachments: isEmpty(id) ? [] : [file(id)] } }));
    }
    await page.route(history, async route => {
      const req = route.request();
      const id = idFrom(req.url());
      if (req.method() !== 'DELETE') {
        if (!id) return route.abort();
        return route.fulfill({ json: { messages: isEmpty(id) ? [] : [message(id)] } });
      }
      changes.push(id);
      await reply.ready;
      if (result === 'not confirmed') return route.fulfill({ status: 202, json: { success: true } });
      cleared = true;
      return route.fulfill({ json: { success: true, deleted: true,
        ...(result === 'cleanup pending' ? { attachmentCleanupPending: true } : {}),
      } });
    });
    const attachments = page.locator('.orbit-attachments-composer');
    const warning = page.getByRole('alert').filter({ hasText: '部分附件文件清理失败' });
    const uncertain = page.getByRole('alert').filter({ hasText: '请返回原对话核对' });
    const clear = page.getByRole('button', { name: '清空当前对话', exact: true });
    const confirm = page.getByRole('dialog', { name: '清空当前对话？' });
    try {
      await page.goto(primary);
      await expect(page.getByText(message(main.id).text)).toBeVisible();
      await expect(attachments).toContainText(file(main.id).name);
      await input(page).fill('主对话的草稿');
      await page.locator('#orbit-history').getByRole('button', { name: other.title, exact: true }).click();
      await expect(page.getByText(message(other.id).text)).toBeVisible();
      await expect(attachments).toContainText(file(other.id).name);
      await input(page).fill('另一段草稿');
      await clear.click();
      await confirm.getByRole('button', { name: '清空对话', exact: true }).click();
      await expect.poll(() => changes).toEqual([other.id]);
      await page.goBack();
      await expect(page).toHaveURL(primary);
      await expect(confirm).toBeVisible();
      await expect(confirm.getByRole('button', { name: '取消', exact: true })).toBeDisabled();
      await expect(attachments).toContainText(file(main.id).name);
      reply.release();
      await expect(confirm).toHaveCount(0);
      await expect(page.getByText(message(main.id).text)).toBeVisible();
      await expect(input(page)).toHaveValue('主对话的草稿');
      await expect(attachments).toContainText(file(main.id).name);
      await expect(attachments).not.toContainText(file(other.id).name);
      await expect(clear).toBeEnabled();
      if (result === 'cleanup pending') {
        await expect(warning).toContainText(other.title);
        await warning.getByRole('button', { name: '关闭提示' }).click();
      }
      await expect(warning).toHaveCount(0);
      if (result === 'not confirmed') {
        await expect(uncertain).toBeVisible();
        await uncertain.getByRole('button', { name: '关闭', exact: true }).click();
      }
      await expect(uncertain).toHaveCount(0);
      await page.goForward();
      await expect(page).toHaveURL(secondary);
      await expect(input(page)).toHaveValue('另一段草稿');
      await expect(confirm).toHaveCount(0);
      if (result === 'not confirmed') {
        await expect(page.getByText(message(other.id).text)).toBeVisible();
        await expect(attachments).toContainText(file(other.id).name);
      } else {
        await expect(page.getByRole('region', { name: '你好，我是 Orbit' })).toBeVisible();
        await expect(page.getByText(message(other.id).text)).toHaveCount(0);
        await expect(attachments).toHaveCount(0);
      }
      expect(changes).toEqual([other.id]);
      expect(errors).toEqual([]);
      expect(writes).toEqual([]);
    } finally {
      reply.release();
    }
  });
}

for (const removed of [false, true]) {
  test('a list reply after Back identifies the non-selected conversation, deleted=' + removed, async ({ page, context }) => {
    const { errors, writes } = await prepare(page, context, 1440);
    const row = { id: 'notes', title: '日常笔记', is_main: 0 };
    const reply = hold();
    let done = false;
    await page.route(endpoint, route => route.fulfill({
      json: done && removed ? list : { conversations: [...list.conversations, row] },
    }));
    await page.route(endpoint + '/' + row.id, async route => {
      if (route.request().method() !== 'DELETE') return route.fallback();
      await reply.ready;
      done = true;
      return route.fulfill({ json: removed ? { success: true, attachmentCleanupPending: true } : { success: false } });
    });
    try {
      await page.goto(primary);
      await expect(page.getByText('聊天内容可读')).toBeVisible();
      await input(page).fill('主对话的文字');
      const drawer = page.locator('#orbit-history');
      await drawer.getByRole('button', { name: other.title, exact: true }).click();
      await expect(page).toHaveURL(secondary);
      await expect(input(page)).toHaveValue('');
      await input(page).fill('子对话的文字');
      const title = drawer.getByRole('button', { name: row.title, exact: true });
      await title.hover();
      await drawer.getByRole('button', { name: '对话操作：' + row.title }).click();
      await page.getByRole('menuitem', { name: '删除', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: '删除对话？' });
      await expect(dialog).toContainText(row.title);
      await dialog.getByRole('button', { name: '删除对话', exact: true }).click();
      const expected = ['DELETE /api/orbit/conversations/' + row.id];
      await expect.poll(() => writes).toEqual(expected);
      await page.goBack();
      await expect(page).toHaveURL(primary);
      await expect(dialog.getByRole('button', { name: '取消', exact: true })).toBeDisabled();
      await expect(page.getByRole('dialog')).toHaveCount(1);
      reply.release();
      await expect(dialog).toHaveCount(0);
      const alert = page.getByRole('alert').filter({ hasText: row.title });
      await expect(alert).toContainText(removed ? '部分附件文件清理失败' : '核对');
      await expect(alert).not.toContainText(other.title);
      await expect(title).toHaveCount(removed ? 0 : 1);
      await expect(input(page)).toHaveValue('主对话的文字');
      await alert.getByRole('button', { name: /关闭/ }).click();
      await expect(alert).toHaveCount(0);
      await page.goForward();
      await expect(page).toHaveURL(secondary);
      await expect(input(page)).toHaveValue('子对话的文字');
      await expect(title).toHaveCount(removed ? 0 : 1);
      expect(writes).toEqual(expected);
      expect(errors).toEqual([]);
    } finally {
      reply.release();
    }
  });
}

test('a confirmed clear survives an obsolete read and a rejected refresh without resubmission', async ({ context, page }) => {
  const { errors, writes } = await prepare(page, context, 1440);
  const old = hold(), fresh = hold();
  let initial = 0, disposed = false, refreshing = 0, retry = false;
  const changes: (string | null)[] = [];
  await page.route(endpoint, route => route.fulfill({ json: list }));
  await page.route(history, async route => {
    const req = route.request();
    if (req.method() === 'DELETE') {
      changes.push(idFrom(req.url()));
      return route.fulfill({ json: { success: true, deleted: true } });
    }
    if (!changes.length) {
      initial++;
      await old.ready;
      try { return await route.fulfill({ json: { messages: [message(main.id)] } }); }
      finally { disposed = true; }
    }
    if (!retry) {
      refreshing++;
      await fresh.ready;
      return route.fulfill({ status: 503, json: { error: '暂时无法更新' } });
    }
    return route.fulfill({ json: { messages: [] } });
  });
  try {
    await page.goto(primary);
    await expect.poll(() => initial).toBe(1);
    await input(page).fill('不发送的文字');
    await page.getByRole('button', { name: '清空当前对话', exact: true }).click();
    await page.getByRole('button', { name: '清空对话', exact: true }).click();
    await expect.poll(() => refreshing).toBe(1);
    old.release();
    await expect.poll(() => disposed).toBe(true);
    await expect(page.getByText(message(main.id).text)).toHaveCount(0);
    fresh.release();
    await expect(page.getByRole('dialog', { name: '清空当前对话？' })).toHaveCount(0);
    const refresh = page.getByRole('button', { name: '重试对话内容' });
    await expect(refresh).toBeVisible();
    await expect(page.getByText(message(main.id).text)).toHaveCount(0);
    await expect(input(page)).toHaveValue('不发送的文字');
    retry = true;
    await refresh.click();
    await expect(refresh).toHaveCount(0);
    await expect(page.getByRole('region', { name: '你好，我是 Orbit' })).toBeVisible();
    await expect(page.getByText(message(main.id).text)).toHaveCount(0);
    expect(changes).toEqual([main.id]);
    expect(errors).toEqual([]);
    expect(writes).toEqual([]);
  } finally {
    old.release();
    fresh.release();
  }
});

test('a definite refusal allows a deliberate second confirmation on the same target', async ({ page, context }) => {
  const { errors, writes } = await prepare(page, context, 1440);
  const changes: (string | null)[] = [];
  await page.route(endpoint, route => route.fulfill({ json: list }));
  await page.route(history, route => {
    const req = route.request();
    if (req.method() === 'DELETE') {
      changes.push(idFrom(req.url()));
      return changes.length === 1 ? route.fulfill({ status: 400, json: { error: '请等待当前操作结束' } })
        : route.fulfill({ json: { success: true, deleted: true } });
    }
    return route.fulfill({ json: { messages: changes.length > 1 ? [] : [message(main.id)] } });
  });
  await page.goto(primary);
  await expect(page.getByText(message(main.id).text)).toBeVisible();
  await input(page).fill('保持输入');
  await page.getByRole('button', { name: '清空当前对话', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '清空当前对话？' });
  const confirm = dialog.getByRole('button', { name: '清空对话', exact: true });
  await confirm.click();
  await expect(dialog.getByRole('alert')).toContainText('请等待当前操作结束');
  await expect(confirm).toBeEnabled();
  expect(changes).toEqual([main.id]);
  await confirm.click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('region', { name: '你好，我是 Orbit' })).toBeVisible();
  await expect(input(page)).toHaveValue('保持输入');
  expect(changes).toEqual([main.id, main.id]);
  expect(errors).toEqual([]);
  expect(writes).toEqual([]);
});
