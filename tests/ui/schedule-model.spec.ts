import { test, expect, type Page, type Route, type BrowserContext } from '@playwright/test';
import { fixtureToken } from './auth-fixture';
import { diagnosticScreenshot } from './visual-check';

const base = 'http://127.0.0.1:4187';
const models = [{ modelId: 'normal', name: '常用型号' }, { modelId: 'long', name: '长文本型号' }];
const trigger = (page: Page) => page.getByRole('button', { name: '日程 AI 模型', exact: true });
const dialog = (page: Page) => page.getByRole('dialog', { name: '日程 AI 模型', exact: true });
const pick = (page: Page, name: string) => dialog(page).getByRole('button', { name, exact: true });
const refresh = (page: Page) => pick(page, '刷新模型列表');

async function arrange(page: Page, context: BrowserContext, width: number,
  selection: (route: Route, submitted: boolean) => Promise<void>,
  directory?: (route: Route, manual: boolean) => Promise<void>, enterFromSettings = false) {
  const token = await fixtureToken(context, 'preview-guards@example.invalid');
  await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  await context.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
  await page.setViewportSize({ width, height: 780 });
  await page.emulateMedia({ colorScheme: width < 768 ? 'dark' : 'light' });
  const writes: object[] = [], errors: string[] = [];
  let manual = 0, readsAfterWrite = 0;
  page.on('pageerror', error => errors.push(error.name));
  await page.route(base + '/api/schedule-model', route => {
    const request = route.request();
    if (request.method() === 'POST') writes.push(request.postDataJSON());
    else if (writes.length) readsAfterWrite++;
    return selection(route, writes.length > 0);
  });
  await page.route(base + '/api/models*', route => {
    const force = new URL(route.request().url()).searchParams.get('refresh') === '1';
    if (force) manual++;
    return directory ? directory(route, force) : route.fulfill({ json: { models } });
  });
  await page.route(base + '/api/orbit/ai-connections/workbuddy/models*',
    route => route.fulfill({ json: { models } }));
  if (enterFromSettings) {
    await page.goto(base + '/settings/notifications');
    await page.getByRole('navigation', { name: '设置分类' }).getByRole('link', { name: 'AI 与模型', exact: true }).click();
  } else await page.goto(base + '/settings/ai');
  await page.getByRole('button', { name: /^WorkBuddy/ }).click();
  return () => ({ writes, errors, manual, readsAfterWrite });
}

for (const width of [390, 1440]) test('schedule preference cannot invent the first preset at ' + width, async ({ page, context }) => {
  let bad = true;
  const state = await arrange(page, context, width, route => route.fulfill(bad
    ? (width === 390 ? { json: {} } : { status: 206, json: { model: 'normal' } })
    : { json: { model: 'missing-version' } }));
  await expect(trigger(page)).toContainText('读取失败');
  await expect(trigger(page)).toBeDisabled();
  bad = false;
  await page.getByRole('button', { name: '重试模型设置' }).press('Enter');
  await expect(trigger(page)).toContainText('missing-version');
  await expect(trigger(page)).toBeFocused();
  await diagnosticScreenshot(page, { path: test.info().outputPath('model-entry-' + width + '.png'), animations: 'disabled' });
  await trigger(page).press('Enter');
  await expect(pick(page, 'missing-version')).toHaveAttribute('aria-pressed', 'true');
  await expect(refresh(page)).toBeEnabled();
  await pick(page, 'missing-version').click();
  await expect(dialog(page)).toBeHidden();
  expect(state()).toEqual({ writes: [], errors: [], manual: 0, readsAfterWrite: 0 });
});

test('schedule picker retains the known catalogue when a forced read returns an error inside 200', async ({ page, context }) => {
  let fail = true;
  const state = await arrange(page, context, 320,
    route => route.fulfill({ json: { model: 'normal' } }),
    (route, force) => route.fulfill({ json: force
      ? fail ? { error: 'synthetic unavailable', models: [] } : { models: [{ id: 'updated', name: '新型号' }] }
      : { models } }));
  await trigger(page).click();
  await expect(pick(page, '常用型号')).toHaveAttribute('aria-pressed', 'true');
  await refresh(page).click();
  await expect(dialog(page).getByRole('alert')).toContainText('上次读取');
  await expect(page.getByText('模型列表已刷新', { exact: true })).toHaveCount(0);
  await expect(pick(page, '长文本型号')).toBeEnabled();
  await page.evaluate(() => document.fonts.ready);
  await diagnosticScreenshot(page, { path: test.info().outputPath('model-retry-320.png'), animations: 'disabled' });
  fail = false;
  await refresh(page).click();
  await expect(pick(page, '新型号')).toBeEnabled();
  await expect(pick(page, 'normal')).toHaveAttribute('aria-pressed', 'true');
  await expect(dialog(page).getByRole('alert')).toHaveCount(0);
  expect(state()).toEqual({ writes: [], errors: [], manual: 2, readsAfterWrite: 0 });
});

test('schedule picker labels its presets when the service lists no models', async ({ page, context }) => {
  const state = await arrange(page, context, 1440, route => route.fulfill({ json: { model: 'custom' } }),
    route => route.fulfill({ json: { models: [] } }));
  await trigger(page).click();
  await expect(dialog(page).getByRole('status')).toContainText('预设');
  await expect(pick(page, 'custom')).toHaveAttribute('aria-pressed', 'true');
  await expect(pick(page, 'GLM 5.1（推荐）')).toBeEnabled();
  expect(state().writes).toHaveLength(0);
});

for (const scenario of ['missing', 'other', 'interrupted', 'confirmed', 'rejected', 'pending'] as const) {
  test('schedule picker keeps the confirmed preference after a ' + scenario + ' receipt', async ({ page, context }) => {
    let available = scenario !== 'pending';
    const changed = scenario === 'interrupted' || scenario === 'confirmed';
    const state = await arrange(page, context, scenario === 'pending' ? 390 : 1440, (route, submitted) => {
      if (route.request().method() === 'GET') {
        if (submitted && !available) return route.fulfill({ status: 503, json: { error: '暂时无法核对模型' } });
        return route.fulfill({ json: { model: submitted && changed ? 'long' : 'normal' } });
      }
      switch (scenario) {
        case 'confirmed': return route.fulfill({ json: { success: true, model: 'long' } });
        case 'rejected': return route.fulfill({ status: 400, json: { error: '请使用其他型号' } });
        case 'interrupted': return route.abort();
        case 'missing': return route.fulfill({ json: {} });
        case 'other': return route.fulfill({ json: { success: true, model: 'unrelated' } });
        case 'pending': return route.fulfill({ status: 202, json: { success: true, model: 'long' } });
      }
    });
    await trigger(page).click();
    await pick(page, '长文本型号').click();
    if (!changed) {
      if (scenario === 'pending') {
        await expect(pick(page, '重试模型设置')).toBeEnabled();
        await expect(pick(page, '长文本型号')).toBeDisabled();
        await expect(pick(page, '常用型号')).toBeDisabled();
        available = true;
        await pick(page, '重试模型设置').press('Enter');
      } else {
        await expect(dialog(page).getByRole('alert')).toContainText(scenario === 'rejected' ? '请使用其他型号' : '核对');
      }
      await expect(pick(page, '常用型号')).toBeEnabled();
      await expect(pick(page, '常用型号')).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByText('AI 模型已保存', { exact: true })).toHaveCount(0);
      await page.keyboard.press('Escape');
    }
    await expect(dialog(page)).toBeHidden();
    await expect(trigger(page)).toContainText(changed ? '长文本型号' : '常用型号');
    expect(state()).toEqual({
      writes: [{ model: 'long' }], errors: [], manual: 0,
      readsAfterWrite: scenario === 'confirmed' || scenario === 'rejected' ? 0 : scenario === 'pending' ? 2 : 1,
    });
  });
}

for (const result of ['rejected', 'accepted', 'uncertain'] as const) {
  test('schedule picker reopens in a fresh category after a delayed ' + result + ' response', async ({ page, context }) => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let selection = 'normal';
    const state = await arrange(page, context, 1440, async route => {
      if (route.request().method() === 'GET') return route.fulfill({ json: { model: selection } });
      await gate;
      if (result === 'rejected') return route.fulfill({ status: 400, json: { error: '旧页面不接受此型号' } });
      selection = 'long';
      if (result === 'uncertain') return route.fulfill({ status: 202, json: { success: true } });
      return route.fulfill({ json: { success: true, model: selection } });
    }, undefined, true);
    await trigger(page).click();
    await pick(page, '长文本型号').click();
    const response = page.waitForResponse(r => r.url() === base + '/api/schedule-model' && r.request().method() === 'POST');
    try {
      await expect.poll(() => state().writes).toEqual([{ model: 'long' }]);
      await page.goBack();
      await expect(page).toHaveURL(base + '/settings/notifications');
      await expect(dialog(page)).toHaveCount(0);
    } finally { release(); }
    await (await response).finished();
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    expect(state().readsAfterWrite).toBe(0);
    await expect(page.getByText('AI 模型已保存', { exact: true })).toHaveCount(0);
    await page.goForward();
    await expect(trigger(page)).toBeEnabled();
    const name = result === 'rejected' ? '常用型号' : '长文本型号';
    await expect(trigger(page)).toContainText(name);
    if (result === 'rejected') await expect(page.getByText('旧页面不接受此型号', { exact: true })).toBeVisible();
    await trigger(page).click();
    await expect(pick(page, name)).toHaveAttribute('aria-pressed', 'true');
    await expect(dialog(page).getByRole('alert')).toHaveCount(0);
    expect(state()).toEqual({ writes: [{ model: 'long' }], manual: 0, errors: [], readsAfterWrite: 1 });
  });
}

for (const outcome of ['accepted', 'rejected', 'uncertain'] as const) {
  test('schedule picker returns to a fresh category before a delayed ' + outcome + ' response', async ({ page, context }) => {
    let release!: () => void;
    const wait = new Promise<void>(resolve => { release = resolve; });
    let selection = 'normal';
    const state = await arrange(page, context, 1440, async route => {
      if (route.request().method() === 'GET') return route.fulfill({ json: { model: selection } });
      await wait;
      if (outcome === 'rejected') return route.fulfill({ status: 400, json: { error: '日程型号未被接受' } });
      selection = 'long';
      return route.fulfill({ status: outcome === 'accepted' ? 200 : 202, json: { success: true, model: selection } });
    }, undefined, true);
    await trigger(page).click();
    await pick(page, '长文本型号').click();
    try {
      await expect.poll(() => state().writes).toEqual([{ model: 'long' }]);
      await page.goBack();
      await expect(page).toHaveURL(base + '/settings/notifications');
      await expect(dialog(page)).toHaveCount(0);
      await page.goForward();
      await expect(trigger(page)).toBeVisible();
      await expect(trigger(page)).toBeDisabled();
    } finally { release(); }
    const name = outcome === 'rejected' ? '常用型号' : '长文本型号';
    await expect(trigger(page)).toBeEnabled();
    await expect(trigger(page)).toContainText(name);
    if (outcome === 'rejected') {
      const reason = page.getByText('日程型号未被接受', { exact: true });
      await expect(reason).toBeVisible();
      await reason.scrollIntoViewIfNeeded();
      await diagnosticScreenshot(page, { path: test.info().outputPath('late-rejection.png'), animations: 'disabled' });
    }
    await trigger(page).click();
    await expect(pick(page, name)).toHaveAttribute('aria-pressed', 'true');
    await expect(dialog(page).getByRole('alert')).toHaveCount(0);
    expect(state().writes).toEqual([{ model: 'long' }]);
    expect(state().errors).toEqual([]);
  });
}

test('schedule preference retry respects focus moved to the disclosure while waiting', async ({ page, context }) => {
  let release!: () => void;
  const resume = new Promise<void>(resolve => { release = resolve; });
  let retrying = false;
  const state = await arrange(page, context, 1440, async route => {
    if (!retrying) return route.fulfill({ status: 503, json: { error: '暂时没有读到偏好' } });
    await resume;
    return route.fulfill({ json: { model: 'normal' } });
  });
  const disclosure = page.getByRole('button', { name: /^WorkBuddy/ });
  await expect(trigger(page)).toContainText('读取失败');
  retrying = true;
  try {
    await page.getByRole('button', { name: '重试模型设置' }).press('Enter');
    await expect(trigger(page)).toContainText('读取中');
    await disclosure.focus();
  } finally { release(); }
  await expect(trigger(page)).toBeEnabled();
  await expect(trigger(page)).toContainText('常用型号');
  await expect(disclosure).toBeFocused();
  expect(state().writes).toHaveLength(0);
  expect(state().errors).toHaveLength(0);
});

test('schedule picker does not repeat a stale model after a pending save finishes while away', async ({ page, context }) => {
  let selected = 'normal';
  const state = await arrange(page, context, 1440, async route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { model: selected } });
    return route.fulfill({ status: 202, json: { success: true, model: 'long' } });
  }, undefined, true);
  await trigger(page).click();
  await pick(page, '长文本型号').click();
  await expect(dialog(page).getByRole('alert')).toContainText('核对');
  await expect(pick(page, '常用型号')).toHaveAttribute('aria-pressed', 'true');
  await page.goBack();
  await expect(page).toHaveURL(base + '/settings/notifications');
  await expect(dialog(page)).toHaveCount(0);
  selected = 'long';
  await page.goForward();
  await expect(trigger(page)).toBeEnabled();
  await expect(trigger(page)).toContainText('长文本型号');
  await expect(page.getByRole('alert').filter({ hasText: /normal|常用型号/ })).toHaveCount(0);
  await trigger(page).click();
  await expect(pick(page, '长文本型号')).toHaveAttribute('aria-pressed', 'true');
  await expect(dialog(page).getByRole('alert')).toHaveCount(0);
  expect(state()).toEqual({ writes: [{ model: 'long' }], errors: [], readsAfterWrite: 2, manual: 0 });
});
