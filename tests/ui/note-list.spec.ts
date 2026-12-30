import { test, expect, type BrowserContext, type Page, type Route } from '@playwright/test';
import { base, endpoint, list, prepare } from './conversation-fixture';
import { diagnosticScreenshot } from './visual-check';
import { answerConfirmation } from './confirmation';

const path = base + '/api/note-items';
const url = base + '/assistant?note=atlas';
const now = '2032-02-03T05:06:00.000Z';
const item = { id: 'atlas', content: '手绘地图', completed: false, createdAt: now, updatedAt: now, color: 'slate' };
const board = (page: Page) => page.locator('#ai-note-board');
const row = (page: Page) => page.locator('#orbit-note-atlas');
const retry = (page: Page) => board(page).getByRole('button', { name: '重新读取记事' });
const refresh = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event('orbit:notes-change')));

async function arrange(page: Page, context: BrowserContext, width: number, reply: (route: Route, n: number) => Promise<void>) {
  const { errors, writes } = await prepare(page, context, width);
  await page.emulateMedia({ colorScheme: width < 768 ? 'dark' : 'light' });
  await page.route(endpoint, route => route.fulfill({ json: list }));
  let reads = 0;
  await page.route(path + '**', route => {
    const request = route.request();
    if (request.method() !== 'GET' || request.url() !== path) {
      writes.push(request.method());
      return route.abort();
    }
    return reply(route, ++reads);
  });
  return (expected: number) => {
    expect({ reads, errors, writes }).toEqual({ reads: expected, errors: [], writes: [] });
  };
}

for (const [label, width, status, json] of [
  ['missing', 320, 200, {}],
  ['partial', 1440, 206, { items: [item] }],
  ['broken', 390, 200, { items: [item, { ...item, id: 'next', updatedAt: {} }] }],
  ['unavailable', 768, 503, { error: '记事服务暂不可用' }],
] as const) {
  test('note board distinguishes a ' + label + ' list from an absent target and empty results', async ({ page, context }) => {
    const check = await arrange(page, context, width, (route, n) =>
      route.fulfill(n === 1 ? { status, json } : { json: { items: [item] } }));
    await page.goto(url);
    const button = retry(page);
    await expect(board(page).getByRole('alert')).toHaveCount(1);
    await expect(button).toBeInViewport({ ratio: 1 });
    await expect(board(page)).not.toContainText(/还没有记事|暂无进行中|记事不存在|手绘地图/);
    await expect(board(page).locator('.note-board-section')).toHaveCount(0);
    const { width: w, height: h } = (await button.boundingBox())!;
    expect(Math.min(w, h)).toBeGreaterThanOrEqual(44);
    await page.evaluate(() => document.fonts.ready);
    await diagnosticScreenshot(page, { path: test.info().outputPath('notes-' + width + '.png'), animations: 'disabled' });
    await button.focus();
    await button.press('Enter');
    await expect(row(page)).toContainText(item.content);
    await expect(row(page)).toHaveClass(/setting-search-target/);
    await expect(board(page).getByRole('button', { name: '关闭记事板' })).toBeFocused();
    await expect(board(page).getByRole('alert')).toHaveCount(0);
    check(2);
  });
}

test('a direct link opens the requested row in a collapsed trash section', async ({ page, context }) => {
  const check = await arrange(page, context, 390, route =>
    route.fulfill({ json: { items: [{ ...item, completed: true, completedAt: now }] } }));
  await page.goto(url);
  await expect(row(page)).toBeInViewport();
  await expect(row(page)).toHaveClass(/setting-search-target/);
  await expect(board(page).getByRole('button', { name: /废纸篓/, expanded: true })).toBeVisible();
  await expect(board(page)).not.toContainText('记事不存在');
  check(1);
});

test('in-page navigation and Back leave only the current note highlighted', async ({ page, context }) => {
  const second = { ...item, id: 'station', content: '换乘车站' };
  const check = await arrange(page, context, 1440, route => route.fulfill({ json: { items: [item, second] } }));
  await page.goto(url);
  const highlighted = board(page).locator('.setting-search-target');
  await expect(highlighted).toHaveAttribute('id', 'orbit-note-atlas');
  await expect(page).toHaveURL(url + '&conversation=primary');
  const first = await page.evaluate(() => history.state.idx);
  await page.evaluate(() => {
    history.pushState({ idx: history.state.idx + 1, key: 'station' }, '', '/assistant?note=station');
    dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
  });
  await expect(board(page).locator('#orbit-note-station')).toHaveClass(/setting-search-target/);
  await expect(highlighted).toHaveCount(1);
  await expect(highlighted).toHaveAttribute('id', 'orbit-note-station');
  await expect(page).toHaveURL(base + '/assistant?note=station&conversation=primary');
  expect(await page.evaluate(() => history.state.idx)).toBe(first + 1);
  await page.goBack();
  await expect(highlighted).toHaveAttribute('id', 'orbit-note-atlas');
  await expect(highlighted).toHaveCount(1);
  await expect(page).toHaveURL(url + '&conversation=primary');
  await page.goForward();
  await expect(highlighted).toHaveAttribute('id', 'orbit-note-station');
  await expect(highlighted).toHaveCount(1);
  check(1);
});

test('confirmed empty and missing note states are withdrawn when revalidation fails', async ({ page, context }) => {
  const check = await arrange(page, context, 1440, (route, n) =>
    route.fulfill(n === 1 ? { json: { items: [] } } : { status: 503, contentType: 'text/html', body: 'proxy fragment' }));
  await page.goto(url);
  await expect(board(page)).toContainText('记事不存在');
  await expect(board(page)).toContainText('还没有记事');
  await refresh(page);
  await expect(retry(page)).toBeVisible();
  await expect(board(page)).not.toContainText(/proxy fragment|还没有记事|记事不存在/);
  check(2);
});

test('the note editor keeps an unsaved draft and locks changes during a failed refresh', async ({ page, context }) => {
  const check = await arrange(page, context, 1440, (route, n) =>
    route.fulfill(n === 2 ? { json: {} } : { json: { items: [item] } }));
  await page.goto(url);
  await row(page).getByRole('button', { name: /^编辑记事/ }).click();
  const editor = row(page).getByRole('textbox', { name: '编辑记事正文' });
  const save = row(page).getByRole('button', { name: /^保存记事/ });
  await editor.press('End');
  await page.keyboard.insertText('草稿');
  await expect(editor).toContainText('草稿');
  await refresh(page);
  await expect(board(page).getByRole('alert')).toContainText('上次读取');
  await expect(editor).toContainText('草稿');
  await expect(save).toBeDisabled();
  await expect(row(page).getByRole('button', { name: /^取消编辑记事/ })).toBeEnabled();
  await retry(page).click();
  await expect(save).toBeEnabled();
  await expect(editor).toContainText('草稿');
  await expect(board(page).getByRole('alert')).toHaveCount(0);
  check(3);
});

test('later note updates win if the preceding response completes out of order', async ({ page, context }) => {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  let started!: () => void;
  const blocked = new Promise<void>(resolve => { started = resolve; });
  const check = await arrange(page, context, 390, async (route, n) => {
    if (n === 2) {
      started();
      await wait;
      await route.fulfill({ json: { items: [] } }).catch(() => {});
    } else await route.fulfill({ json: { items: [{ ...item, content: n === 1 ? '早期地图' : '最新地图' }] } });
  });
  await page.goto(url);
  await expect(row(page)).toContainText('早期地图');
  const finished = page.waitForEvent('requestfailed', request => request.url() === path);
  await refresh(page);
  await blocked;
  await refresh(page);
  try {
    await expect(row(page)).toContainText('最新地图');
  } finally { release(); }
  await finished;
  await expect(row(page)).toContainText('最新地图');
  await expect(board(page).getByRole('alert')).toHaveCount(0);
  check(3);
});

for (const change of ['moved', 'changed', 'missing'] as const) {
  test('refreshing a ' + change + ' note keeps the draft available without a stale save', async ({ page, context }) => {
    const revised = change === 'changed'
      ? { ...item, content: '其他版本的地图', contentRevision: 1 }
      : { ...item, completed: true, completedAt: now };
    const check = await arrange(page, context, 1440, (route, n) =>
      route.fulfill({ json: { items: n === 1 ? [item] : change === 'missing' ? [] : [revised] } }));
    await page.goto(url);
    await row(page).getByRole('button', { name: /^编辑记事/ }).click();
    const editor = row(page).getByRole('textbox', { name: '编辑记事正文' });
    await editor.press('ControlOrMeta+a');
    await page.keyboard.insertText(item.content + '本地手稿');
    await expect(editor).toHaveText(item.content + '本地手稿');
    const reply = page.waitForResponse(r => r.url() === path);
    await refresh(page);
    await reply;
    if (change === 'moved') {
      await expect(board(page).getByRole('button', { name: /废纸篓/, expanded: true })).toBeVisible();
      await expect(editor).toContainText('本地手稿');
      await expect(editor).toBeVisible();
    } else {
      await expect(board(page).getByRole('alert').filter({ hasText: '草稿' })).toBeVisible();
      await expect(board(page)).toContainText('本地手稿');
      await expect(board(page).getByRole('button', { name: /^保存记事/, disabled: false })).toHaveCount(0);
      if (change === 'changed') {
        await expect(editor).toHaveAttribute('aria-disabled', 'true');
        await expect(row(page).getByRole('button', { name: /^保存记事/ })).toBeDisabled();
        await row(page).getByRole('button', { name: /^取消编辑记事/ }).click();
        await expect(row(page)).toContainText('其他版本的地图');
      } else {
        const retained = board(page).getByRole('textbox', { name: '保留的记事草稿' });
        const discard = board(page).getByRole('button', { name: '放弃草稿' });
        await expect(retained).toHaveValue(item.content + '本地手稿');
        await expect(retained).not.toBeEditable();
        await diagnosticScreenshot(page, { path: test.info().outputPath('draft-missing.png'), animations: 'disabled' });
        await answerConfirmation(page, false, () => discard.click());
        await expect(retained).toHaveValue(item.content + '本地手稿');
        await answerConfirmation(page, true, () => discard.click());
        await expect(retained).toHaveCount(0);
        await expect(board(page)).toContainText('记事不存在');
      }
    }
    check(2);
  });
}

test('a disconnected refresh retains the snapshot time and only retries the read on reconnect', async ({ page, context }) => {
  const check = await arrange(page, context, 390, (route, n) => n === 2
    ? route.abort('internetdisconnected') : route.fulfill({ json: { items: [item] } }));
  await page.goto(url);
  const edit = row(page).getByRole('button', { name: /^编辑记事/ });
  await expect(edit).toBeEnabled();
  await refresh(page);
  const notice = board(page).getByRole('alert');
  await expect(notice).toContainText('网络');
  await expect(notice).toContainText('上次读取');
  await expect(notice).toContainText(/\d{1,2}:\d{2}:\d{2}/);
  await expect(notice).toContainText('只读');
  await expect(edit).toBeDisabled();
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(edit).toBeEnabled();
  await expect(notice).toHaveCount(0);
  check(3);
});

test('a late color receipt rechecks the current note instead of overwriting a refreshed paragraph', async ({ page, context }) => {
  const newer = { ...item, content: '最新手绘地图', contentRevision: 1 };
  const methods: string[] = [];
  const check = await arrange(page, context, 1440, (route, n) => {
    methods.push('GET');
    return route.fulfill({ json: { items: [n === 1 ? item : n === 2 ? newer : { ...newer, color: 'green' }] } });
  });
  let reply!: () => void;
  const waiting = new Promise<void>(resolve => { reply = resolve; });
  await page.route(path + '/atlas', async route => {
    const req = route.request();
    methods.push(req.method());
    expect(req.method()).toBe('PATCH');
    expect(req.postDataJSON()).toEqual({ color: 'green' });
    await waiting;
    await route.fulfill({ json: { item: { ...item, color: 'green' } } });
  });
  await page.goto(url);
  await row(page).getByRole('button', { name: /当前颜色：中性灰/ }).click();
  await row(page).getByRole('menuitemradio', { name: '绿色' }).click();
  try {
    await expect.poll(() => methods).toEqual(['GET', 'PATCH']);
    await refresh(page);
    await expect(row(page)).toContainText(newer.content);
  } finally { reply(); }
  await expect(row(page).getByRole('button', { name: /当前颜色：绿色/ })).toBeEnabled();
  await expect(row(page)).toContainText(newer.content);
  expect(methods).toEqual(['GET', 'PATCH', 'GET', 'GET']);
  check(3);
});

test('a pending conversation choice keeps the most recent note link', async ({ page, context }) => {
  const second = { ...item, id: 'station', content: '换乘车站' };
  const check = await arrange(page, context, 1440, route => route.fulfill({ json: { items: [item, second] } }));
  let reply!: () => void;
  const response = new Promise<void>(resolve => { reply = resolve; });
  let called = false;
  await page.route(endpoint, async route => {
    called = true;
    await response;
    await route.fulfill({ json: list });
  });
  await page.goto(url);
  const highlighted = board(page).locator('.setting-search-target');
  try {
    await expect.poll(() => called).toBe(true);
    await expect(highlighted).toHaveAttribute('id', 'orbit-note-atlas');
    await page.evaluate(() => {
      history.pushState({ idx: history.state.idx + 1, key: 'station', usr: { fromList: true } }, '', '/assistant?note=station');
      dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
    });
    await expect(highlighted).toHaveAttribute('id', 'orbit-note-station');
  } finally { reply(); }
  await expect(page).toHaveURL(base + '/assistant?note=station&conversation=primary');
  await expect(highlighted).toHaveAttribute('id', 'orbit-note-station');
  expect(await page.evaluate(() => history.state.usr.fromList)).toBe(true);
  await page.goBack();
  await expect(page).toHaveURL(url + '&conversation=primary');
  await expect(highlighted).toHaveAttribute('id', 'orbit-note-atlas');
  check(1);
});

for (const outcome of ['wrong note', 'partial reply', 'older revision', 'lost count', 'conflict', 'lost reply', 'confirmed'] as const) {
  test('manual note edit keeps its receipt separate from the list · ' + outcome, async ({ page, context }) => {
    const mobile = outcome === 'wrong note' || outcome === 'conflict' || outcome === 'confirmed';
    const draft = '手绘地图和路线';
    const original = {
      ...item, contentRevision: 4, images: [],
      ...(outcome === 'lost count' ? { isOptimized: true, optimizationCount: 2 } : {}),
    };
    const saved = { ...item, content: draft, images: [], contentRevision: 5 };
    const newer = { ...saved, content: '其他窗口的修改' };
    const check = await arrange(page, context, mobile ? 320 : 1440, (route, n) => {
      if (outcome === 'lost reply' && n === 2) return route.fulfill({ status: 503, json: { error: '读取中断' } });
      const latest = outcome === 'conflict' ? newer : outcome === 'lost reply' ? saved : original;
      return route.fulfill({ json: { items: [n === 1 ? original : latest] } });
    });
    const patches: unknown[] = [];
    await page.route(path + '/atlas', route => {
      const request = route.request();
      expect(request.method()).toBe('PATCH');
      patches.push(request.postDataJSON());
      if (outcome === 'lost reply') return route.abort();
      if (outcome === 'conflict') return route.fulfill({ status: 409, json: { error: '原记事有更新' } });
      const reply = outcome === 'wrong note' ? { ...saved, id: 'neighbor' }
        : outcome === 'older revision' ? { ...saved, contentRevision: 4 } : saved;
      return route.fulfill({ status: outcome === 'partial reply' ? 206 : 200, json: { item: reply } });
    });
    await page.goto(url);
    await row(page).getByRole('button', { name: /^编辑记事/ }).click();
    const editor = row(page).getByRole('textbox', { name: '编辑记事正文' });
    const save = row(page).getByRole('button', { name: /^保存记事/ });
    await editor.press('ControlOrMeta+a');
    await page.keyboard.insertText(draft);
    await expect(editor).toHaveText(draft);
    await save.click();
    if (outcome === 'confirmed') {
      await expect(editor).toHaveCount(0);
      await expect(row(page).locator('.note-board-content-button')).toContainText(draft);
      await expect(board(page).getByRole('alert')).toHaveCount(0);
      check(1);
    } else {
      await expect(row(page).getByRole('alert')).toContainText(outcome === 'conflict' ? '原记事有更新' : '核对');
      await expect(editor).toHaveText(draft);
      if (outcome === 'lost reply') {
        await expect(retry(page)).toBeVisible();
        await expect(save).toBeDisabled();
        await retry(page).click();
        await expect(retry(page)).toHaveCount(0);
      }
      if (outcome === 'conflict' || outcome === 'lost reply') {
        await expect(board(page).getByRole('alert').filter({ hasText: '原记事已经更新' })).toBeVisible();
        await expect(editor).toHaveText(draft);
        await expect(save).toBeDisabled();
        await row(page).getByRole('button', { name: /^取消编辑记事/ }).click();
        await expect(row(page)).toContainText(outcome === 'conflict' ? newer.content : saved.content);
      } else {
        await expect(save).toBeEnabled();
        await expect(board(page).locator('#orbit-note-neighbor')).toHaveCount(0);
      }
      check(outcome === 'lost reply' ? 3 : 2);
    }
    expect(patches).toEqual([{ content: draft, imagePlacements: [], expectedContent: item.content, expectedRevision: 4 }]);
  });
}
