import { expect, test } from '@playwright/test';
import { fixtureToken } from './auth-fixture';
import { diagnosticScreenshot } from './visual-check';

const base = 'http://127.0.0.1:4187';
const home = base + '/library/experience';
const list = base + '/api/library/experience-sessions';
const resume = {
  id: '27d177ca-aafc-434e-9f1a-202600000001', title: '合成徒步路线的复盘',
  updatedAt: '2026-12-25T12:00:00Z', state: 'draft', revision: 3,
};
const empty = '暂无未完成的复盘。';

test.beforeEach(async ({ page, context }) => {
  const token = await fixtureToken(context, 'preview-guards@example.invalid');
  await context.addInitScript(t => localStorage.setItem('aicalendar_token', t), token);
  await context.route('**/*', route => {
    const req = route.request();
    if (new URL(req.url()).origin !== base || req.method() !== 'GET') return route.abort();
    return route.continue();
  });
  await page.route(list + '/**', route => route.abort());
});

test('unfinished experiences show empty only after a successful complete list', async ({ page }) => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(list, async route => {
    await gate;
    await route.fulfill({ json: { items: [] } });
  });
  const pending = page.waitForRequest(list);
  try {
    await page.goto(home);
    await pending;
    await expect(page.getByText(empty)).toHaveCount(0);
    await expect(page.getByText('正在读取未完成的复盘…')).toBeVisible();
  } finally { release(); }
  await expect(page.getByText(empty)).toBeVisible();
  await expect(page.getByText('正在读取未完成的复盘…')).toHaveCount(0);
});

for (const [name, status, json] of [
  ['missing list', 200, {}],
  ['partial status', 206, { items: [resume] }],
  ['mixed rows', 200, { items: [resume, { ...resume, id: '' }] }],
  ['nested error', 503, { error: { message: '经历列表读取暂时不可用' } }],
] as const) {
  test('experience home verifies ' + name + ' and retries only its list', async ({ page }) => {
    const methods: string[] = [];
    await page.setViewportSize({ width: 320, height: 700 });
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
    await page.route(list, route => {
      methods.push(route.request().method());
      return route.fulfill(methods.length === 1 ? { status, json } : { json: { items: [resume] } });
    });
    await page.goto(home);
    const panel = page.locator('.experience-shell');
    const retry = panel.getByRole('button', { name: '重试读取复盘' });
    await expect(retry).toBeVisible({ timeout: 3000 });
    const message = name === 'nested error' ? '经历列表读取暂时不可用' : '复盘列表不完整';
    await expect(panel.getByRole('alert')).toContainText(message);
    await expect(panel.getByText(empty)).toHaveCount(0);
    await expect(panel.getByText(resume.title)).toHaveCount(0);
    if (name === 'nested error') {
      await page.evaluate(() => document.fonts.ready);
      await expect.poll(async () => (await retry.boundingBox())?.height).toBeGreaterThanOrEqual(44);
      expect(await panel.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      await diagnosticScreenshot(page, { path: test.info().outputPath('experience-retry-320.png'), animations: 'disabled' });
    }
    await retry.focus();
    await page.keyboard.press('Enter');
    const entry = panel.getByRole('link', { name: new RegExp(resume.title) });
    await expect(entry).toHaveAttribute('href', '/library/experience/' + resume.id);
    await expect(panel.getByRole('alert')).toHaveCount(0);
    await expect(panel.getByRole('heading', { name: '未完成的复盘' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(entry).toBeFocused();
    expect(methods).toEqual(['GET', 'GET']);
  });
}

test('a failed creation is independent of a list retry and never replays on reconnect', async ({ page }) => {
  const methods: string[] = [];
  await page.route(list, route => {
    const method = route.request().method();
    methods.push(method);
    if (method === 'POST') return route.fulfill({ status: 422, json: { error: { message: '合成创建未执行' } } });
    if (methods.length === 1) return route.abort('internetdisconnected');
    return route.fulfill({ json: { items: [resume] } });
  });
  await page.goto(home);
  const panel = page.locator('.experience-shell');
  await expect(panel.getByRole('alert')).toBeVisible();
  await panel.getByRole('button', { name: '开始一条新经历' }).click();
  await expect(panel.getByText('合成创建未执行')).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(panel.getByText(resume.title)).toBeVisible({ timeout: 3500 });
  await expect(panel.getByText('合成创建未执行')).toBeVisible();
  await expect(panel.getByRole('button', { name: '重试读取复盘' })).toHaveCount(0);
  expect(methods).toEqual(['GET', 'POST', 'GET']);
});

for (const target of ['retry', 'create'] as const) {
  test('experience reconnection respects keyboard focus on ' + target, async ({ page }) => {
    const methods: string[] = [];
    await page.route(list, route => {
      methods.push(route.request().method());
      return methods.length === 1 ? route.abort('internetdisconnected') : route.fulfill({ json: { items: [resume] } });
    });
    await page.goto(home);
    const retry = page.getByRole('button', { name: '重试读取复盘' });
    const create = page.getByRole('button', { name: '开始一条新经历' });
    await expect(retry).toBeVisible();
    await (target === 'retry' ? retry : create).focus();
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    const entry = page.getByRole('link', { name: new RegExp(resume.title) });
    await expect(entry).toBeVisible();
    if (target === 'retry') {
      await expect(page.getByRole('heading', { name: '未完成的复盘' })).toBeFocused({ timeout: 2500 });
      await page.keyboard.press('Tab');
      await expect(entry).toBeFocused();
    } else {
      await expect(create).toBeFocused();
    }
    expect(methods).toEqual(['GET', 'GET']);
  });
}

test('experience timestamps do not restyle the shared retry button', async ({ page }) => {
  await page.route(list, route => route.fulfill({ status: 503, json: { error: { message: '复盘读取失败' } } }));
  await page.goto(home);
  const retry = page.getByRole('button', { name: '重试读取复盘' });
  await expect(retry).toBeVisible();
  const colors = await retry.evaluate(node => [
    getComputedStyle(node).color, getComputedStyle(node.querySelector('span') ?? node).color,
  ]);
  expect(colors[1]).toEqual(colors[0]);
});
