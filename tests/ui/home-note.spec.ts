import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import { base, setup } from './home-schedule-fixture';
import { diagnosticScreenshot } from './visual-check';
import { answerConfirmation } from './confirmation';

const text = '相册印刷计划';
const note = { id: 'album', content: text, createdAt: '2031-02-03T01:00:00Z', completed: false, images: [] };
const endpoint = base + '/api/note-items';
const reset = (page: Page) => page.locator('.home-session-bar').getByRole('button', { name: '首页', exact: true });
const composer = (page: Page) => page.getByRole('textbox', { name: '询问 Orbit', exact: true });

async function prepare(page: Page, context: BrowserContext, width: number) {
  await setup(context, page, width, width === 390 ? 'dark' : 'light');
  await context.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
  const errors: string[] = [], deletes: string[] = [];
  page.on('pageerror', error => errors.push(error.name));
  await page.route(endpoint + '/*', route => {
    if (route.request().method() === 'DELETE') deletes.push('DELETE');
    return route.abort();
  });
  await page.route(base + '/api/orbit/requests', route => route.abort());
  await page.goto(base + '/');
  await expect(composer(page)).toBeVisible();
  return { errors, deletes };
}

async function submit(page: Page) {
  await composer(page).fill('@记事 ' + text);
  await composer(page).press('Enter');
}

for (const [reason, status, items] of [
  ['an incomplete status', 206, [note]],
  ['a different paragraph', 201, [{ ...note, content: '另一条记事' }]],
  ['a batch', 201, [note, { ...note, id: 'extra' }]],
] as const) {
  test('home quick note with ' + reason + ' has no inferred undo or record link', async ({ page, context }) => {
    const { errors, deletes } = await prepare(page, context, 320);
    const calls: unknown[] = [];
    await page.route(endpoint, route => {
      if (route.request().method() === 'POST') {
        calls.push(route.request().postDataJSON());
        return route.fulfill({ status, json: { items } });
      }
      calls.push(route.request().method());
      return route.fulfill({ json: { items: [note, { ...note, id: 'older', createdAt: null }] } });
    });
    await submit(page);
    const card = page.getByRole('article', { name: '记事保存待确认' });
    await expect(card).toContainText('2 条相同正文');
    await expect(card).toContainText(text);
    await expect(card.locator('time')).toHaveAttribute('datetime', note.createdAt);
    await expect(card).toContainText('创建时间未知');
    await expect(card.getByRole('link')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '撤销记事' })).toHaveCount(0);
    await expect(card.getByRole('button', { name: '重试' })).toHaveCount(0);
    if (status === 206) {
      await diagnosticScreenshot(page, { path: test.info().outputPath('recognition-320.png'), animations: 'disabled' });
    }
    await answerConfirmation(page, false, () => reset(page).click());
    await card.getByRole('button', { name: '已确认保存' }).click();
    const checked = page.getByRole('article', { name: '已核对记事' });
    await expect(checked).toContainText(text);
    await expect(checked.getByRole('link')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '撤销记事' })).toHaveCount(0);
    await reset(page).click();
    await expect(checked).toHaveCount(0);
    await expect(page.locator('.oui-discard')).toHaveCount(0);
    expect(calls).toEqual([{ contents: [text] }, 'GET']);
    expect({ errors, deletes }).toEqual({ errors: [], deletes: [] });
  });
}

for (const reading of [false, true]) {
  test('a growing quick note card ' + (reading ? 'keeps an earlier reading position' : 'follows the last action'), async ({ page, context }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const { errors, deletes } = await prepare(page, context, 320);
    let respond!: () => void;
    const response = new Promise<void>(resolve => { respond = resolve; });
    const calls: string[] = [];
    const longNote = { ...note, content: text.repeat(40) };
    await page.route(endpoint, async route => {
      calls.push(route.request().method());
      if (route.request().method() === 'POST') return route.abort('failed');
      await response;
      return route.fulfill({ json: { items: [longNote, { ...longNote, id: 'other' }] } });
    });
    for (const command of ['/tools', '/help']) {
      await composer(page).fill(command);
      await page.getByRole('combobox', { name: '询问 Orbit', exact: true }).press('Enter');
    }
    const feed = page.locator('.home-embedded-chat [data-orbit-messages]');
    const remaining = () => feed.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop);
    try {
      await composer(page).fill('@记事 ' + longNote.content);
      await composer(page).press('Enter');
      await expect.poll(() => calls).toEqual(['POST', 'GET']);
      await expect.poll(() => feed.evaluate(el => el.scrollTop)).toBeGreaterThan(200);
      await expect.poll(remaining).toBeLessThanOrEqual(1);
      if (reading) {
        await feed.evaluate(el => new Promise<void>(resolve => {
          el.addEventListener('scroll', () => resolve(), { once: true });
          el.scrollTop -= 180;
        }));
        await expect.poll(remaining).toBeGreaterThan(150);
      }
    } finally { respond(); }
    const confirm = page.getByRole('button', { name: '已确认保存' });
    await expect(confirm).toBeVisible();
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    if (reading) {
      expect(await remaining()).toBeGreaterThan(150);
      await expect(confirm).not.toBeInViewport();
    } else {
      await expect.poll(remaining).toBeLessThanOrEqual(1);
      await expect(confirm).toBeInViewport({ ratio: 1 });
    }
    expect({ calls, errors, deletes }).toEqual({ calls: ['POST', 'GET'], errors: [], deletes: [] });
  });
}

test('a quick note follows a failure after the viewport grows and clamps the old bottom', async ({ page, context }) => {
  const { errors, deletes } = await prepare(page, context, 390);
  let release!: () => void;
  const saving = new Promise<void>(resolve => { release = resolve; });
  const calls: string[] = [];
  await page.route(endpoint, async route => {
    calls.push(route.request().method());
    if (route.request().method() === 'GET') return route.fulfill({ json: { items: [] } });
    await saving;
    return route.fulfill({ status: 503, json: { error: '记事暂时无法保存，请稍后再试' } });
  });
  const feed = page.locator('.home-embedded-chat [data-orbit-messages]');
  const gap = () => feed.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop);
  try {
    for (const cmd of ['/tools', '/help']) {
      await composer(page).fill(cmd);
      await page.getByRole('combobox', { name: '询问 Orbit', exact: true }).press('Enter');
    }
    await composer(page).fill('@记事 ' + text.repeat(48));
    await composer(page).press('Enter');
    await expect(page.getByRole('article', { name: '正在保存…' })).toBeVisible();
    await expect.poll(() => calls).toEqual(['POST']);
    await expect.poll(gap).toBeLessThanOrEqual(1);
    // Model the last seven pixels of the bottom bar collapsing. Return to the
    // tail first, so browser scroll anchoring can also move it on the next frame.
    const clamp = await feed.evaluate(async el => {
      const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      const dock = document.querySelector('.orbit-dock-area');
      await Promise.allSettled((dock?.getAnimations() ?? []).map(animation => animation.finished));
      el.style.flex = '0 0 ' + (el.clientHeight - 7) + 'px';
      await frame();
      await frame();
      el.scrollTop -= 150;
      await frame();
      el.scrollTop = el.scrollHeight;
      await frame();
      await frame();
      const top = el.scrollTop;
      const height = el.clientHeight;
      return new Promise<number>(resolve => {
        const observer = new ResizeObserver(() => {
          if (el.clientHeight <= height) return;
          observer.disconnect();
          resolve(top - el.scrollTop);
        });
        observer.observe(el);
        requestAnimationFrame(() => el.style.removeProperty('flex'));
      });
    });
    expect(clamp).toBe(7);
  } finally {
    release();
  }
  const card = page.getByRole('article', { name: '记事保存失败' });
  await expect(card.getByRole('alert')).toContainText('记事暂时无法保存，请稍后再试');
  await expect.poll(gap).toBeLessThanOrEqual(1);
  await expect(card.getByRole('button', { name: '重试' })).toBeInViewport({ ratio: 1 });
  expect({ calls, errors, deletes }).toEqual({ calls: ['POST', 'GET'], errors: [], deletes: [] });
});

test('home quick note stays editable after rejecting an older match, without a second write', async ({ context, page }) => {
  const { errors, deletes } = await prepare(page, context, 1440);
  let posts = 0;
  await page.route(endpoint, route => {
    if (route.request().method() === 'POST') { posts++; return route.abort('failed'); }
    return route.fulfill({ json: { items: [note] } });
  });
  await submit(page);
  await page.getByRole('button', { name: '都不是本次新增' }).click();
  const field = page.getByRole('textbox', { name: '速记内容' });
  await expect(field).toHaveValue(text);
  await field.fill(text + '和新相框');
  await answerConfirmation(page, false, () => reset(page).click());
  await expect(field).toHaveValue(text + '和新相框');
  expect(posts).toBe(1);
  expect({ errors, deletes }).toEqual({ errors: [], deletes: [] });
});

test('reconnecting only checks the note, a retry after a complete empty list is explicit', async ({ context, page }) => {
  const { errors, deletes } = await prepare(page, context, 390);
  const actions: string[] = [];
  let posts = 0, reads = 0;
  await page.route(endpoint, route => {
    const method = route.request().method();
    actions.push(method);
    if (method === 'POST') return ++posts === 1 ? route.abort() : route.fulfill({ status: 201, json: { items: [note] } });
    reads++;
    if (reads === 1) return route.fulfill({ status: 503, json: { error: '暂不可用' } });
    return route.fulfill({ status: reads === 2 ? 206 : 200, json: { items: [] } });
  });
  await submit(page);
  const check = page.getByRole('button', { name: '核对记事', exact: true });
  await expect(check).toBeVisible();
  await expect(page.getByRole('button', { name: '重试' })).toHaveCount(0);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect.poll(() => reads).toBe(2);
  await expect(check).toBeVisible();
  await diagnosticScreenshot(page, { path: test.info().outputPath('interrupted-390.png'), animations: 'disabled' });
  await check.click();
  const failed = page.getByRole('article', { name: '记事保存失败' });
  await expect(failed).toContainText('未找到相同正文');
  expect(posts).toBe(1);
  await failed.getByRole('button', { name: '重试' }).click();
  const saved = page.getByRole('article', { name: '已加入 AI 记事板' });
  await expect(saved.getByRole('link')).toHaveAttribute('href', '/assistant?note=album');
  expect(actions).toEqual(['POST', 'GET', 'GET', 'GET', 'POST']);
  expect({ errors, deletes }).toEqual({ errors: [], deletes: [] });
});
