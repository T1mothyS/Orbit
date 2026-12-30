import { expect, test, type Page } from '@playwright/test';
import { fixtureToken } from './auth-fixture';

const base = 'http://127.0.0.1:4187';
const id = '27d177ca-aafc-434e-9f1a-202600000021';
const editor = base + '/library/experience/' + id;
const sessions = base + '/api/library/experience-sessions';
const detail = {
  id, entryId: null, revision: 2, state: 'collecting', images: [],
  createdAt: '2026-12-24T09:00:00Z', updatedAt: '2026-12-24T09:05:00Z',
  data: { messages: [], draft: null, imageIds: [], followUps: 0, lookups: [], steps: [], requests: [], error: null },
};
const source = { id: 'first', name: '徒步复盘', providerType: 'gemini', connected: true, enabled: true, builtin: false };
const second = { ...source, id: 'second', name: '旅行复盘' };
const routing = { configured: true, overrides: {}, default: { connectionId: 'first', modelId: 'green' } };
const sources = base + '/api/orbit/ai-connections';
const routeConfig = base + '/api/orbit/ai-routing';
const directory = sessions + '/models/';
const choices = { models: [{ id: 'blue', name: '蓝天' }, { id: 'green', name: '绿野' }] };
const sourcePicker = (page: Page) => page.getByRole('combobox', { name: '模型来源' });
const picker = (page: Page) => page.getByRole('combobox', { name: '本次模型' });
const ask = (page: Page) => page.getByRole('button', { name: '继续复盘', exact: true });
const local = (page: Page) => page.getByRole('button', { name: '按原话整理', exact: true });
const retry = (page: Page) => page.getByRole('button', { name: '重试模型列表', exact: true });
const input = (page: Page) => page.getByRole('textbox', { name: '说说这段经历' });
const draft = '滨海绿道的路线草稿，保留这段未发送的内容。';

test.beforeEach(async ({ page, context }) => {
  const token = await fixtureToken(context, 'preview-guards@example.invalid');
  await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  await context.route('**/*', route => {
    const request = route.request();
    if (new URL(request.url()).origin !== base || request.method() !== 'GET') return route.abort();
    return route.continue();
  });
  await page.route(sessions + '/**', route => route.abort());
  await page.route(sessions + '/' + id, route => route.fulfill({ json: detail }));
  await page.route(sources, route => route.fulfill({ json: { connections: [source, second] } }));
  await page.route(routeConfig, route => route.fulfill({ json: routing }));
  await page.route(directory + '*', route => route.fulfill({ json: choices }));
});

test('an experience keeps the chosen model when reselecting its current source', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 820 });
  await page.goto(editor);
  await input(page).fill(draft);
  await expect(ask(page)).toBeEnabled();
  await picker(page).click();
  await page.getByRole('option', { name: '蓝天' }).click();
  await expect(picker(page)).toContainText('蓝天');
  await sourcePicker(page).click();
  await page.getByRole('option', { name: /徒步复盘/ }).click();
  await expect(picker(page)).toContainText('蓝天');
  await expect(ask(page)).toBeEnabled();
  await expect(page).toHaveURL(editor);
  await expect(page).toHaveTitle('Orbit - 记录经历');
  await expect(input(page)).toHaveValue(draft);
});

for (const [reason, status, json] of [
  ['partial response', 206, choices],
  ['duplicate rows', 200, { models: [...choices.models, choices.models[0]] }],
  ['invalid row', 200, { models: [...choices.models, { name: '无代号' }] }],
  ['missing list', 200, {}],
  ['reported failure', 200, { ...choices, success: false }],
] as const) {
  test('experience model list recovers from ' + reason + ' without losing local input', async ({ page }) => {
    let calls = 0;
    await page.setViewportSize({ width: 320, height: 706 });
    await page.route(directory + 'first', route => ++calls === 1 ?
      route.fulfill({ status, json }) : route.fulfill({ json: choices }));
    await page.goto(editor);
    await input(page).fill(draft);
    await expect(retry(page)).toBeVisible();
    await expect(ask(page)).toBeDisabled();
    await expect(local(page)).toBeEnabled();
    await retry(page).press('Enter');
    await expect(ask(page)).toBeEnabled();
    await expect(picker(page)).toContainText('绿野');
    await expect(retry(page)).toHaveCount(0);
    await expect(input(page)).toHaveValue(draft);
    expect(calls).toBe(2);
  });
}

test('experience editor restores the saved legacy source even when the directory arrives first', async ({ page }) => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(sessions + '/' + id, async route => {
    await gate;
    await route.fulfill({ json: { ...detail, data: { ...detail.data, selection: { provider: 'gemini', model: 'blue' } } } });
  });
  await page.route(sources, route => route.fulfill({ json: { connections: [source, { ...second, legacySlot: 'gemini' }] } }));
  const ready = page.waitForResponse(routeConfig);
  try {
    await page.goto(editor);
    await (await ready).finished();
    await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  } finally { release(); }
  await input(page).fill(draft);
  await expect(sourcePicker(page)).toContainText('旅行复盘');
  await expect(picker(page)).toContainText('蓝天');
  await expect(ask(page)).toBeEnabled();
});

test('a late refresh cannot restore stale model choices to the experience editor', async ({ page }) => {
  let reads = 0, release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(sources, async route => {
    const current = ++reads;
    if (current === 2) await gate;
    const options = current === 2 ? [second] : [source];
    await route.fulfill({ json: { connections: options } });
  });
  const update = () => page.evaluate(() => window.dispatchEvent(new Event('orbit:provider-update')));
  try {
    await page.goto(editor);
    await input(page).fill(draft);
    await expect(ask(page)).toBeEnabled();
    await update();
    await expect.poll(() => reads).toBe(2);
    await expect(ask(page)).toBeDisabled();
    await expect(local(page)).toBeEnabled();
    await update();
    await expect.poll(() => reads).toBe(3);
    await expect(ask(page)).toBeEnabled();
  } finally { release(); }
  await expect(sourcePicker(page)).toContainText('徒步复盘');
  await expect(picker(page)).toContainText('绿野');
  await expect(input(page)).toHaveValue(draft);
});

for (const problem of ['saved connection', 'unavailable override', 'unavailable default', 'missing default source']) {
  test('experience waits for a choice after ' + problem + ' instead of choosing a different source', async ({ page }) => {
    const requested: string[] = [];
    await page.route(directory + '*', route => {
      requested.push(route.request().url().slice(directory.length));
      return route.fulfill({ json: choices });
    });
    if (problem === 'saved connection') {
      const selection = { provider: 'gemini', connectionId: 'gone', model: 'blue' };
      await page.route(sessions + '/' + id, route => route.fulfill({ json: { ...detail, data: { ...detail.data, selection } } }));
    } else {
      const config = problem === 'unavailable override' ? { ...routing, unavailable: ['experience'] }
        : problem === 'unavailable default' ? { ...routing, default: null, unavailable: ['default'] }
        : { ...routing, default: { connectionId: 'gone', modelId: 'green' } };
      await page.route(routeConfig, route => route.fulfill({ json: config }));
    }
    await page.goto(editor);
    await input(page).fill(draft);
    await expect(sourcePicker(page)).toBeEnabled();
    await expect(page.getByRole('alert')).toContainText('重新选择', { timeout: 3000 });
    await expect(ask(page)).toBeDisabled();
    await expect(local(page)).toBeEnabled();
    expect(requested).toEqual([]);
    await sourcePicker(page).click();
    await page.getByRole('option', { name: /旅行复盘/ }).click();
    await expect(ask(page)).toBeEnabled();
    await expect(sourcePicker(page)).toContainText('旅行复盘');
    await expect(input(page)).toHaveValue(draft);
    expect(requested).toEqual(['second']);
  });
}

test('an explicit experience override is independent of an unavailable default', async ({ page }) => {
  const config = { ...routing, default: null, unavailable: ['default'], overrides: { experience: routing.default } };
  await page.route(routeConfig, route => route.fulfill({ json: config }));
  await page.goto(editor);
  await input(page).fill(draft);
  await expect(sourcePicker(page)).toContainText('徒步复盘');
  await expect(picker(page)).toContainText('绿野');
  await expect(ask(page)).toBeEnabled();
});

test('a missing exact model is never replaced by the first row of the experience directory', async ({ page }) => {
  const selection = { provider: 'gemini', connectionId: 'second', model: 'previous-version' };
  await page.route(sessions + '/' + id, route => route.fulfill({ json: { ...detail, data: { ...detail.data, selection } } }));
  await page.goto(editor);
  await input(page).fill(draft);
  await expect(sourcePicker(page)).toContainText('旅行复盘');
  await expect(picker(page)).toBeEnabled();
  await expect(picker(page)).toContainText('请重新选择');
  await expect(ask(page)).toBeDisabled();
  await expect(local(page)).toBeEnabled();
  await picker(page).click();
  await page.getByRole('option', { name: '蓝天' }).click();
  await expect(ask(page)).toBeEnabled();
  await expect(input(page)).toHaveValue(draft);
});

test('removing a manually selected experience source waits for a new choice', async ({ page }) => {
  let connections = [source, second];
  await page.route(sources, route => route.fulfill({ json: { connections } }));
  await page.goto(editor);
  await input(page).fill(draft);
  await expect(ask(page)).toBeEnabled();
  await sourcePicker(page).click();
  await page.getByRole('option', { name: /旅行复盘/ }).click();
  await expect(ask(page)).toBeEnabled();
  await expect(sourcePicker(page)).toContainText('旅行复盘');
  connections = [source];
  await page.evaluate(() => window.dispatchEvent(new Event('orbit:provider-update')));
  await expect(page.getByRole('alert')).toContainText('重新选择', { timeout: 3000 });
  await expect(ask(page)).toBeDisabled();
  await expect(local(page)).toBeEnabled();
  await expect(input(page)).toHaveValue(draft);
});

test('source retry restores the existing selection and leaves keyboard focus on the experience form', async ({ page }) => {
  let count = 0;
  await page.route(routeConfig, route => ++count === 2
    ? route.fulfill({ status: 206, json: routing }) : route.fulfill({ json: routing }));
  await page.goto(editor);
  await input(page).fill(draft);
  await expect(ask(page)).toBeEnabled();
  await picker(page).click();
  await page.getByRole('option', { name: '蓝天' }).click();
  await page.evaluate(() => window.dispatchEvent(new Event('orbit:provider-update')));
  await expect(retry(page)).toBeVisible({ timeout: 3000 });
  await expect(ask(page)).toBeDisabled();
  await expect(local(page)).toBeEnabled();
  await retry(page).press('Enter');
  await expect(ask(page)).toBeEnabled();
  await expect(picker(page)).toContainText('蓝天');
  await expect(sourcePicker(page)).toContainText('徒步复盘');
  await expect(input(page)).toHaveValue(draft);
  await page.keyboard.press('Tab');
  await expect(sourcePicker(page)).toBeFocused();
  expect(count).toBe(3);
});

for (const target of ['source retry', 'model retry', 'draft']) {
  test('experience reconnection only moves focus off the disappearing button for ' + target, async ({ page }) => {
    let calls = 0;
    const recoveringSource = target === 'source retry';
    await page.route(recoveringSource ? sources : directory + 'first', route => ++calls === 1
      ? route.abort('internetdisconnected')
      : route.fulfill({ json: recoveringSource ? { connections: [source] } : choices }));
    await page.goto(editor);
    await input(page).fill(draft);
    await expect(retry(page)).toBeVisible();
    await (target === 'draft' ? input(page) : retry(page)).focus();
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(ask(page)).toBeEnabled();
    await expect(retry(page)).toHaveCount(0);
    await expect(input(page)).toHaveValue(draft);
    if (target === 'draft') {
      await expect(input(page)).toBeFocused();
    } else {
      await expect(page.getByRole('group', { name: '复盘模型' })).toBeFocused({ timeout: 2000 });
      await page.keyboard.press('Tab');
      await expect(sourcePicker(page)).toBeFocused();
    }
    expect(calls).toBe(2);
  });
}

test('the experience source can change before its old model list finishes', async ({ page }) => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const started = page.waitForRequest(directory + 'first');
  await page.route(directory + 'first', async route => {
    await gate;
    await route.fulfill({ json: choices });
  });
  await page.route(directory + 'second', route => route.fulfill({ json: { models: [{ id: 'new', name: '新选择' }] } }));
  try {
    await page.goto(editor);
    await started;
    await input(page).fill(draft);
    await expect(ask(page)).toBeDisabled();
    await expect(local(page)).toBeEnabled();
    await sourcePicker(page).click();
    await page.getByRole('option', { name: /旅行复盘/ }).click();
    await expect(ask(page)).toBeEnabled();
    await expect(picker(page)).toContainText('新选择');
  } finally { release(); }
  await expect(sourcePicker(page)).toContainText('旅行复盘');
  await expect(picker(page)).toContainText('新选择');
  await expect(input(page)).toHaveValue(draft);
});

for (const mode of ['chosen source', 'first use'] as const) {
  test('experience keeps its displayed model when a directory refresh removes it after ' + mode, async ({ page }) => {
    const path = directory + (mode === 'chosen source' ? 'second' : 'first');
    let reads = 0;
    await page.route(path, route => route.fulfill({ json: ++reads === 1 ? choices : { models: [choices.models[1]] } }));
    if (mode === 'first use') {
      await page.route(routeConfig, route => route.fulfill({ json: { ...routing, configured: false, default: null } }));
    }
    await page.goto(editor);
    await input(page).fill(draft);
    await expect(ask(page)).toBeEnabled();
    if (mode === 'chosen source') {
      await sourcePicker(page).click();
      await page.getByRole('option', { name: /旅行复盘/ }).click();
    }
    await expect(picker(page)).toContainText('蓝天');
    await expect(ask(page)).toBeEnabled();
    expect(reads).toBe(1);
    await page.evaluate(() => window.dispatchEvent(new Event('orbit:provider-update')));
    await expect.poll(() => reads).toBe(2);
    await expect(picker(page)).toBeEnabled();
    await expect(picker(page)).toContainText('请重新选择', { timeout: 2500 });
    await expect(ask(page)).toBeDisabled();
    await expect(local(page)).toBeEnabled();
    await picker(page).click();
    await page.getByRole('option', { name: '绿野' }).click();
    await expect(ask(page)).toBeEnabled();
    await expect(input(page)).toHaveValue(draft);
    expect(reads).toBe(2);
  });
}

test('experience waits for reselection when the first automatic source goes away', async ({ page }) => {
  let reads = 0;
  await page.route(sources, route => route.fulfill({ json: { connections: ++reads === 1 ? [source, second] : [second] } }));
  await page.route(routeConfig, route => route.fulfill({ json: { ...routing, configured: false, default: null } }));
  await page.goto(editor);
  await input(page).fill(draft);
  await expect(ask(page)).toBeEnabled();
  await expect(sourcePicker(page)).toContainText('徒步复盘');
  await page.evaluate(() => window.dispatchEvent(new Event('orbit:provider-update')));
  await expect(page.getByRole('alert')).toContainText('重新选择', { timeout: 2500 });
  await expect(ask(page)).toBeDisabled();
  await expect(local(page)).toBeEnabled();
  await expect(input(page)).toHaveValue(draft);
  expect(reads).toBe(2);
});

test('a previously automatic experience choice cannot hide a newly unavailable route', async ({ page }) => {
  let reads = 0;
  await page.route(routeConfig, route => route.fulfill({ json: ++reads === 1 ? routing
    : { ...routing, unavailable: ['experience'] } }));
  await page.goto(editor);
  await input(page).fill(draft);
  await expect(ask(page)).toBeEnabled();
  await expect(picker(page)).toContainText('绿野');
  await page.evaluate(() => window.dispatchEvent(new Event('orbit:provider-update')));
  await expect(page.getByRole('alert')).toContainText('重新选择');
  await expect(ask(page)).toBeDisabled();
  await sourcePicker(page).click();
  await page.getByRole('option', { name: /徒步复盘/ }).click();
  await expect(ask(page)).toBeEnabled();
  await expect(input(page)).toHaveValue(draft);
  expect(reads).toBe(2);
});
