import { test, expect, type Page } from '@playwright/test';
import { diagnosticScreenshot } from './visual-check';
import { base, endpoint, main, other, list, input, prepare } from './conversation-fixture';

const history = base + '/api/ai-schedule/history?*';
const jobs = base + '/api/orbit/requests?*';
const url = base + '/assistant?conversation=album';
const entry = { id: 'one', role: 'assistant', type: 'text', text: '已核实的内容', timestamp: '2031-04-16T03:00:00.000Z' };
const first = { messages: [entry], requests: [], start: 'page-1', nextBefore: 'previous' };
const partial = { ...entry, text: '未确认的新消息' };
const retry = (page: Page) => page.getByRole('button', { name: '重试对话内容' });

for (const [name, status, response, width] of [
  ['partial page', 206, { messages: [] }, 320],
  ['absent list', 200, { start: null }, 390],
  ['broken message', 200, { messages: [{ ...partial, text: {} }] }, 1440],
  ['damaged collections', 200, { messages: [{ ...partial, orbitMeta: { steps: 'broken' } }] }, 390],
  ['wrong selection', 200, { messages: [{ ...partial, conversationId: 'primary' }] }, 390],
] as const) {
  test('history is not an empty conversation after ' + name, async ({ page, context }) => {
    const { errors, writes } = await prepare(page, context, width);
    let recover = false;
    await page.route(endpoint, route => route.fulfill({ json: list }));
    await page.route(history, route => route.fulfill(recover ? { json: first } : { status, json: response }));
    await page.goto(url);
    await expect(retry(page)).toBeVisible();
    await expect(page.locator('.orbit-chat-empty')).toHaveCount(0);
    await expect(page.getByText(partial.text)).toHaveCount(0);
    await input(page).fill('草稿保留');
    if (width === 320) await diagnosticScreenshot(page, { path: test.info().outputPath('conversation-incomplete-320.png'), animations: 'disabled' });
    recover = true;
    await retry(page).press('Enter');
    await expect(page.getByText(entry.text)).toBeVisible();
    await expect(retry(page)).toHaveCount(0);
    await expect(input(page)).toHaveValue('草稿保留');
    expect(errors).toEqual([]);
    expect(writes).toEqual([]);
  });
}

test('a failed progress read cannot advance the history or replace its cursor and draft', async ({ page, context }) => {
  const { errors, writes } = await prepare(page, context, 390);
  const after: Array<string | null> = [];
  let partialRead = false, recover = false;
  await page.route(endpoint, route => route.fulfill({ json: list }));
  await page.route(history, route => {
    after.push(new URL(route.request().url()).searchParams.get('after'));
    return route.fulfill({ json: recover ? { ...first, messages: [{ ...entry, text: '已同步的正文' }] }
      : partialRead ? { messages: [partial], start: 'invalid-boundary' } : first });
  });
  await page.route(jobs, route => route.fulfill({ status: partialRead && !recover ? 206 : 200, json: { requests: [] } }));
  await page.goto(url);
  await expect(page.getByText(entry.text)).toBeVisible();
  await input(page).fill('不自动发送');
  partialRead = true;
  await expect(retry(page)).toBeVisible();
  await expect(page.getByText(/上次读取于/)).toBeVisible();
  await expect(page.getByText(entry.text)).toBeVisible();
  await expect(page.getByText(partial.text)).toHaveCount(0);
  await expect(page.getByRole('button', { name: '加载更早记录' })).toBeVisible();
  await diagnosticScreenshot(page, { path: test.info().outputPath('conversation-stale-390.png'), animations: 'disabled' });
  recover = true;
  await retry(page).click();
  await expect(page.getByText('已同步的正文')).toBeVisible();
  await expect(input(page)).toHaveValue('不自动发送');
  expect(after[0]).toBeNull();
  expect(after.slice(1)).not.toContain('invalid-boundary');
  expect(after.at(-1)).toBe('page-1');
  expect(errors).toEqual([]);
  expect(writes).toEqual([]);
});

test('a malformed older page leaves the next cursor available and a duplicate cannot undo the latest message', async ({ page, context }) => {
  const { errors, writes } = await prepare(page, context, 1440);
  await page.route(endpoint, route => route.fulfill({ json: list }));
  const before: string[] = [];
  await page.route(history, route => {
    const cursor = new URL(route.request().url()).searchParams.get('before');
    if (!cursor) return route.fulfill({ json: before.length < 2 ? first : { ...first, nextBefore: null, start: 'older' } });
    before.push(cursor);
    const old = { id: 'old', role: 'assistant', created_at: '2031-04-15T03:00:00Z', content: '旧版正文' };
    if (before.length === 1) return route.fulfill({ status: 206, json: { messages: [partial], nextBefore: null } });
    return route.fulfill({ json: { messages: [old, partial], requests: [], nextBefore: null, start: 'older' } });
  });
  await page.goto(url);
  const earlier = page.getByRole('button', { name: '加载更早记录', exact: true });
  await earlier.click();
  await expect(page.getByText(/暂时无法读取更早记录/)).toBeVisible();
  await expect(earlier).toBeEnabled();
  await expect(page.getByText(entry.text)).toBeVisible();
  await earlier.click();
  await expect(page.getByText('旧版正文')).toBeVisible();
  await expect(page.getByText(/暂时无法读取更早记录/)).toHaveCount(0);
  await expect(page.getByText(entry.text)).toBeVisible();
  await expect(page.getByText(partial.text)).toHaveCount(0);
  expect(before).toEqual(['previous', 'previous']);
  expect(errors).toEqual([]);
  expect(writes).toEqual([]);
});

test('leaving a pending page cancels it without affecting the next selection', async ({ page, context }) => {
  const { errors, writes } = await prepare(page, context, 1440);
  await page.route(endpoint, route => route.fulfill({ json: list }));
  let release!: () => void;
  const deferred = new Promise<void>(resolve => { release = resolve; });
  let started = false, aborted = false;
  page.on('requestfailed', request => {
    if (request.url().includes('before=previous')) aborted = true;
  });
  await page.route(history, async route => {
    const query = new URL(route.request().url()).searchParams;
    if (query.has('before')) {
      started = true;
      await deferred;
      return route.fulfill({ status: 503, json: { error: '过期请求' } });
    }
    return route.fulfill({ json: query.get('conversationId') === other.id ? first :
      { messages: [{ ...entry, id: 'second', text: '主对话正常' }] } });
  });
  try {
    await page.goto(url);
    await page.getByRole('button', { name: '加载更早记录', exact: true }).click();
    await expect.poll(() => started).toBe(true);
    await page.locator('#orbit-history').getByRole('button', { name: 'Orbit（主对话）', exact: true }).click();
    await expect(page.getByText('主对话正常')).toBeVisible();
    await expect.poll(() => aborted).toBe(true);
  } finally { release(); }
  await expect(page.getByText('过期请求')).toHaveCount(0);
  await expect(page.getByText(entry.text)).toHaveCount(0);
  expect(errors).toEqual([]);
  expect(writes).toEqual([]);
});

test('a slow conversation list does not block a verified timeline or mark it read on another page', async ({ page, context }) => {
  const { writes, errors } = await prepare(page, context, 1440);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let calls = 0;
  let settled = false;
  page.on('requestfailed', req => { if (req.url() === endpoint) settled = true; });
  page.on('requestfinished', req => { if (req.url() === endpoint) settled = true; });
  await page.route(endpoint, async route => {
    calls++;
    await gate;
    return route.fulfill({ json: { conversations: [main, { ...other, unread: 1 }] } });
  });
  await page.route(history, route => route.fulfill({ json: first }));
  await page.route(endpoint + '/album/read', route => route.fulfill({ json: { success: true } }));
  try {
    await page.goto(url);
    await expect(page.getByText(entry.text, { exact: true })).toBeVisible();
    expect(calls).toBe(1);
    expect(writes).toEqual([]);
    await page.getByRole('navigation', { name: '产品导航' }).getByRole('button', { name: '日程', exact: true }).click();
    await expect(page).toHaveURL(/\/schedule/);
    release();
    await expect(page.locator('.calendar-v2-root')).toBeVisible();
    await expect.poll(() => settled).toBe(true);
    expect(errors).toEqual([]);
    expect(writes).toEqual([]);
  } finally {
    release();
  }
});

test('a late title uses only the latest observed page and allows the next poll', async ({ page, context }) => {
  const { writes, errors } = await prepare(page, context, 390);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const latest = { ...entry, text: '刚更新的内容', timestamp: '2031-04-16T03:01:00.000Z' };
  const seen: unknown[] = [];
  let calls = 0, updated = false;
  await page.route(endpoint, async route => {
    calls++;
    await gate;
    return route.fulfill({ json: { conversations: [main, { ...other, unread: seen.length ? 0 : 2 }] } });
  });
  await page.route(history, route => route.fulfill({ json: updated ? { messages: [latest] } : first }));
  await page.route(endpoint + '/album/read', route => {
    seen.push(route.request().postDataJSON());
    return route.fulfill({ json: { success: true } });
  });
  try {
    await page.goto(url);
    await expect(page.getByText(entry.text, { exact: true })).toBeVisible();
    updated = true;
    await expect(page.getByText(latest.text, { exact: true })).toBeVisible();
    expect(calls).toBe(1);
    expect(writes).toEqual([]);
    release();
    await expect.poll(() => seen).toEqual([{ observedAt: latest.timestamp }]);
    expect(writes).toEqual(['POST /api/orbit/conversations/album/read']);
    expect(errors).toEqual([]);
  } finally {
    release();
  }
});

test('old content and id-only knowledge references keep the observed message time', async ({ page, context }) => {
  const { errors, writes } = await prepare(page, context, 390);
  const seen: unknown[] = [];
  const old = { id: 'old-entry', role: 'assistant', content: '早先的回复', created_at: entry.timestamp,
    knowledgeSources: [{ id: 'old-source' }] };
  await page.route(endpoint, route => route.fulfill({
    json: { conversations: [main, { ...other, unread: seen.length ? 0 : 1 }] },
  }));
  await page.route(history, route => route.fulfill({ json: { messages: [old] } }));
  await page.route(endpoint + '/album/read', route => {
    seen.push(route.request().postDataJSON());
    return route.fulfill({ json: { success: true } });
  });
  await page.goto(url);
  await expect(page.getByText(old.content)).toBeVisible();
  const reference = page.locator('.ai-knowledge-source');
  await expect(reference).toHaveAttribute('href', '/library/old-source');
  await expect.poll(() => seen).toEqual([{ observedAt: entry.timestamp }]);
  await expect(reference.locator('strong')).toHaveText('知识库内容');
  expect(errors).toEqual([]);
  expect(writes).toEqual(['POST /api/orbit/conversations/album/read']);
});

test('an unread badge arriving ahead of its message does not mark an empty page as read', async ({ page, context }) => {
  const { errors, writes } = await prepare(page, context, 1440);
  const seen: unknown[] = [];
  let deliver = false;
  await page.route(endpoint, route => route.fulfill({
    json: { conversations: [main, { ...other, unread: 1 }] },
  }));
  await page.route(history, route => route.fulfill({ json: deliver ? first : { messages: [] } }));
  await page.route(endpoint + '/album/read', route => {
    seen.push(route.request().postDataJSON());
    return route.fulfill({ json: { success: true } });
  });
  await page.goto(url);
  const badge = page.locator('#orbit-history em');
  await expect(badge).toHaveText('1');
  await expect(page.locator('.orbit-chat-empty')).toBeVisible();
  deliver = true;
  await expect(page.getByText(entry.text, { exact: true })).toBeVisible();
  await expect.poll(() => seen).toEqual([{ observedAt: entry.timestamp }]);
  expect(errors).toEqual([]);
  expect(writes).toEqual(['POST /api/orbit/conversations/album/read']);
});

for (const defect of ['missing body', 'unknown progress', 'unusable label'] as const) {
  test('a new boundary with ' + defect + ' cannot replace readable history or acknowledge it', async ({ page, context }) => {
    const { errors, writes } = await prepare(page, context, 390);
    const after: Array<string | null> = [];
    const seen: unknown[] = [];
    const queued = { id: 'job', state: 'queued', createdAt: entry.timestamp };
    let invalid = false, recovered = false;
    const next = { ...entry, text: '已完整返回', timestamp: '2031-04-16T03:02:00.000Z' };
    await page.route(endpoint, route => route.fulfill({
      json: { conversations: [main, { ...other, unread: invalid && !seen.length ? 1 : 0 }] },
    }));
    await page.route(endpoint + '/album/read', route => {
      seen.push(route.request().postDataJSON());
      return route.fulfill({ json: { success: true } });
    });
    await page.route(history, route => {
      after.push(new URL(route.request().url()).searchParams.get('after'));
      const broken = defect === 'missing body' ? { ...next, text: undefined } : defect === 'unusable label'
        ? { ...next, orbitMeta: { origin: 'notification', sourceLabel: {} } } : next;
      return route.fulfill({ json: invalid ? {
        messages: [recovered ? next : broken], start: recovered ? 'good' : 'bad', nextBefore: null,
      } : first });
    });
    await page.route(jobs, route => route.fulfill({ json: {
      requests: [invalid && !recovered && defect === 'unknown progress' ? { ...queued, state: 'broken' } : queued],
    } }));
    await page.goto(url);
    await expect(page.getByText(entry.text)).toBeVisible();
    const stop = page.getByRole('button', { name: '取消排队', exact: true });
    await expect(stop).toBeEnabled();
    invalid = true;
    await expect(retry(page)).toBeVisible();
    await expect(page.getByText(entry.text)).toBeVisible();
    await expect(stop).toBeEnabled();
    await expect(page.getByRole('button', { name: '加载更早记录' })).toBeVisible();
    expect(seen).toEqual([]);
    recovered = true;
    await retry(page).press('Enter');
    await expect(page.getByText(next.text, { exact: true })).toBeVisible();
    await expect.poll(() => seen).toEqual([{ observedAt: next.timestamp }]);
    expect(after.slice(1)).toContain('page-1');
    expect(after).not.toContain('bad');
    expect(errors).toEqual([]);
    expect(writes).toEqual(['POST /api/orbit/conversations/album/read']);
  });
}

test('a stopped request without any messages is not a new empty conversation', async ({ page, context }) => {
  const { errors, writes } = await prepare(page, context, 1440);
  const requests = [{ id: 'first-job', state: 'cancelled', createdAt: entry.timestamp }];
  await page.route(endpoint, route => route.fulfill({ json: list }));
  await page.route(history, route => route.fulfill({ json: { messages: [], requests } }));
  await page.route(jobs, route => route.fulfill({ json: { requests } }));
  await page.goto(url);
  await expect(page.locator('[data-request-id="first-job"]')).toHaveText('已停止');
  await expect(page.locator('.orbit-chat-empty')).toHaveCount(0);
  expect(errors).toEqual([]);
  expect(writes).toEqual([]);
});

test('a conversation deep link starts paging at its own boundary after both first reads', async ({ page, context }) => {
  const { errors, writes } = await prepare(page, context, 1440);
  const cursors: Array<string | null> = [];
  const target = { ...entry, id: 'target', text: '目标会话中的历史消息' };
  await page.route(endpoint, route => route.fulfill({ json: list }));
  await page.route(history, route => {
    const query = new URL(route.request().url()).searchParams;
    if (query.get('conversationId') === other.id) return route.fulfill({ json: first });
    const cursor = query.get('before');
    if (!query.has('after')) cursors.push(cursor);
    const messages = cursor ? [target] : [{ ...entry, id: 'current', text: '目标会话最新一条' }];
    return route.fulfill({ json: { messages, start: cursor || 'newest', nextBefore: cursor ? null : 'own-boundary' } });
  });
  await page.goto(url);
  await expect(page.getByRole('button', { name: '加载更早记录' })).toBeVisible();
  await page.evaluate(() => {
    history.pushState({ idx: history.state.idx + 1, key: 'jump' }, '', '/assistant?conversation=primary&message=target');
    dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
  });
  await expect(page.getByText(target.text)).toBeVisible();
  await expect(page.getByText('目标会话最新一条')).toBeVisible();
  await expect(page.getByText(entry.text)).toHaveCount(0);
  expect(cursors).toEqual([null, 'own-boundary']);
  expect(errors).toEqual([]);
  expect(writes).toEqual([]);
});

test('a read receipt in flight stays unique per conversation when switching twice', async ({ page, context }) => {
  const { errors, writes } = await prepare(page, context, 1440);
  const sidebar = page.locator('#orbit-history');
  const observations: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let albumReads = 0;
  await page.route(endpoint, route => route.fulfill({ json: {
    conversations: list.conversations.map(row => ({ ...row, unread: 1 })),
  } }));
  await page.route(endpoint + '/*/read', async route => {
    observations.push(new URL(route.request().url()).pathname.split('/').at(-2)!);
    await gate;
    return route.fulfill({ json: { success: true } });
  });
  await page.route(history, route => {
    const id = new URL(route.request().url()).searchParams.get('conversationId');
    const text = id === other.id ? '读到相册第' + ++albumReads + '次' : '已经读到主会话';
    return route.fulfill({ json: { messages: [{ ...entry, text }] } });
  });
  try {
    await page.goto(url);
    await expect.poll(() => observations).toEqual(['album']);
    await sidebar.getByRole('button', { name: 'Orbit（主对话）', exact: true }).click();
    await expect.poll(() => observations).toEqual(['album', 'primary']);
    const before = albumReads;
    await sidebar.getByText(other.title, { exact: true }).click();
    await expect(page.getByText('读到相册第' + (before + 2) + '次')).toBeVisible();
    expect(observations).toEqual(['album', 'primary']);
    expect(writes).toHaveLength(2);
    expect(errors).toEqual([]);
  } finally {
    release();
  }
});

test('opening a message in the current page twice never pulls an older page', async ({ page, context }) => {
  const { errors, writes } = await prepare(page, context, 1440);
  let earlier = 0;
  await page.route(endpoint, route => route.fulfill({ json: list }));
  await page.route(history, route => {
    const query = new URL(route.request().url()).searchParams;
    if (query.has('before')) earlier++;
    return route.fulfill({ json: query.get('conversationId') === other.id ? first : { messages: [] } });
  });
  await page.goto(url + '&message=' + entry.id);
  const target = page.locator('#orbit-message-one');
  await expect(target).toHaveClass(/setting-search-target/);
  expect(earlier).toBe(0);
  await page.locator('#orbit-history').getByRole('button', { name: 'Orbit（主对话）' }).click();
  await expect(page).toHaveURL(base + '/assistant?conversation=primary');
  await expect(target).toHaveCount(0);
  await page.goBack();
  await expect(target).toHaveClass(/setting-search-target/);
  expect(earlier).toBe(0);
  expect(errors).toEqual([]);
  expect(writes).toEqual([]);
});

test('the visible reply overtaking its title snapshot is acknowledged once at its own timestamp', async ({ page, context }) => {
  const { errors, writes } = await prepare(page, context, 390);
  const seen: unknown[] = [];
  let reads = 0;
  const latest = { ...entry, conversationId: 'album', orbitMeta: { requestId: 'synthetic' },
    timestamp: '2031-04-16T03:00:00.219Z' };
  const earlier = { ...other, unread: 0, updated_at: '2031-04-16T03:00:00.109Z', last_read_at: null };
  await page.route(endpoint, route => route.fulfill({ json: { conversations: [main, earlier] } }));
  await page.route(history, route => {
    reads++;
    return route.fulfill({ json: { messages: [{ ...latest, text: reads > 1 ? '第二次读取' : latest.text }] } });
  });
  await page.route(endpoint + '/album/read', route => {
    seen.push(route.request().postDataJSON());
    return route.fulfill({ json: { success: true } });
  });
  await page.goto(url);
  await expect(page.getByText(latest.text, { exact: true })).toBeVisible();
  await expect.poll(() => seen).toEqual([{ observedAt: latest.timestamp }]);
  await expect(page.getByText('第二次读取', { exact: true })).toBeVisible();
  await expect.poll(() => reads).toBeGreaterThan(1);
  expect(seen).toEqual([{ observedAt: latest.timestamp }]);
  expect(writes).toEqual(['POST /api/orbit/conversations/album/read']);
  expect(errors).toEqual([]);
});

test('a hidden tab cannot advance the title snapshot when a reply arrives', async ({ page, context }) => {
  const { errors, writes } = await prepare(page, context, 1440);
  const seen: unknown[] = [];
  const later = { ...entry, conversationId: 'album', orbitMeta: { requestId: 'reply' } };
  const earlier = { ...other, unread: 0, updated_at: '2031-04-16T02:59:57.999Z', last_read_at: null };
  await page.addInitScript(() => Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' }));
  await page.route(endpoint, route => route.fulfill({ json: { conversations: [main, earlier] } }));
  await page.route(history, route => route.fulfill({ json: { messages: [later] } }));
  await page.route(endpoint + '/album/read', route => {
    seen.push(route.request().postDataJSON());
    return route.fulfill({ json: { success: true } });
  });
  await page.goto(url);
  await expect(page.getByText(later.text, { exact: true })).toBeVisible();
  await expect(page.locator('#orbit-history').getByText(other.title, { exact: true })).toHaveCount(1);
  expect(writes).toEqual([]);
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect.poll(() => seen).toEqual([{ observedAt: later.timestamp }]);
  expect(writes).toEqual(['POST /api/orbit/conversations/album/read']);
  expect(errors).toEqual([]);
});
