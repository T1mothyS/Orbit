import { test, expect, type BrowserContext } from '@playwright/test';
import { fixtureToken } from './auth-fixture';

const base = 'http://127.0.0.1:4186';
const providers = ['OpenAI API', 'Google Gemini', '合成兼容服务'];
const visualCatalogs = new Map<string, Promise<unknown>>();

async function login(context: BrowserContext, theme = 'light', account = 'byok') {
  const token = await fixtureToken(context, account + '@example.invalid', base);
  await context.addInitScript(({ token, theme }) => {
    localStorage.setItem('aicalendar_token', token);
    localStorage.setItem('theme', theme);
  }, { token, theme });
  return { Authorization: 'Bearer ' + token };
}

for (const [width, height] of [[390, 844], [430, 932], [768, 1024], [1440, 900]]) for (const theme of ['light', 'dark']) {
  test(`BYOK settings and model pickers ${width}×${height} ${theme}`, async ({ page, context }) => {
    await login(context, theme);
    // Reuse the read-only catalog per worker across the viewport matrix.
    // The real chat and Home flow below still uses the API for every request.
    await context.route(base + '/api/orbit/byok/*/models', async route => {
      if (route.request().method() !== 'GET') return route.continue();
      const url = route.request().url();
      let catalog = visualCatalogs.get(url);
      if (!catalog) {
        catalog = route.fetch().then(async response => {
          expect(response.ok(), 'Synthetic BYOK model catalog').toBe(true);
          return response.json();
        });
        visualCatalogs.set(url, catalog);
      }
      await route.fulfill({ json: await catalog });
    });
    await page.setViewportSize({ width, height });
    await page.goto(base + '/settings/ai');
    const compatible = page.locator('#byok-openai_compatible');
    await expect(compatible.getByText('已配置')).toBeVisible();
    await compatible.getByRole('button', { name: '编辑配置' }).click();
    await expect(compatible.getByLabel('Base URL', { exact: true })).toHaveValue('https://api.example.invalid/v1');
    await expect(compatible.getByLabel('OpenAI 兼容服务 API Key', { exact: true })).toHaveValue('');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: test.info().outputPath('byok-settings.png'), animations: 'disabled' });
    await compatible.getByRole('button', { name: '取消', exact: true }).click();
    await page.getByRole('combobox', { name: '首页模型服务' }).click();
    for (const name of providers) await expect(page.getByRole('option', { name, exact: true })).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('byok-home-picker.png'), animations: 'disabled' });
    await page.goto(base + '/assistant');
    await expect(page.getByRole('link', { name: '模型设置', exact: true })).toHaveAttribute('href', '/settings/ai');
    await expect(page.getByRole('combobox', { name: 'AI 服务', exact: true })).toHaveCount(0);
    await page.getByRole('link', { name: '模型设置', exact: true }).click();
    await page.getByRole('combobox', { name: '对话模型服务', exact: true }).click();
    for (const name of providers) await expect(page.getByRole('option', { name, exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: test.info().outputPath('byok-chat-picker.png'), animations: 'disabled' });
  });
}

const byokFlow = test.extend<{ byokSchedule: { fixtureTitle: string; headers: { Authorization: string } } }>({
  byokSchedule: async ({ context }, use, testInfo) => {
    const headers = await login(context, 'light', testInfo.retry ? 'byok-flow-retry' : 'byok-flow');
    const fixtureTitle = '隔离预览的 BYOK 任务';
    const time = new Date(Date.now() + 20 * 60_000).toISOString();
    const created = await context.request.post(base + '/api/schedules', { headers, data: {
      title: fixtureTitle, type: 'event', start_time: time, calendar_id: 'personal', priority: 'high', category: 'other',
    } });
    expect(created.ok()).toBe(true);
    const id = (await created.json()).schedule.id;
    try {
      await use({ fixtureTitle, headers });
    } finally {
      const removed = await context.request.delete(base + '/api/schedules/' + id, { headers });
      expect(removed.ok()).toBe(true);
      expect(await removed.json()).toMatchObject({ success: true });
    }
  },
});

byokFlow('a synthetic BYOK service runs main chat and Home recommendation through the real API and ledger',
  async ({ page, context, byokSchedule: { fixtureTitle, headers } }) => {
    const pref = await context.request.put(base + '/api/home/preferences', { headers, data: {
      enabled: true, useContext: false, selection: { provider: 'gemini', models: { gemini: 'gemini-2.5-flash' } },
    } });
    expect(pref.ok()).toBe(true);
    const [recommendation] = await Promise.all([
      page.waitForResponse(res => res.url() === base + '/api/home/recommendations' && res.request().method() === 'POST',
        { timeout: 15_000 }),
      page.goto(base),
    ]);
    expect(recommendation.ok()).toBe(true);
    const home = await recommendation.json();
    expect(home.status).toBe('ready');
    expect(home.items).toEqual(expect.arrayContaining([expect.objectContaining({ title: fixtureTitle })]));
    await expect(page.getByText(fixtureTitle, { exact: true })).toBeVisible();
    await page.goto(base + '/assistant');
    const composer = page.getByRole('textbox', { name: 'AI 助手输入框' });
    await composer.fill('你好，请简短回应。');
    await page.getByRole('link', { name: '模型设置', exact: true }).click();
    const provider = page.getByRole('combobox', { name: '对话模型服务', exact: true });
    await provider.click();
    await page.getByRole('option', { name: '合成兼容服务' }).click();
    await expect(page.getByRole('combobox', { name: '对话使用的模型' })).toHaveText(/local-preview/);
    await expect(provider).toBeEnabled();
    await page.getByRole('link', { name: '返回设置', exact: true }).click();
    await page.getByRole('link', { name: '返回主应用', exact: true }).click();
    await expect(page.locator('.orbit-model-name')).toHaveText(/local-preview · 合成兼容服务/);
    await expect(composer).toHaveValue('你好，请简短回应。');
    const send = page.getByRole('button', { name: '发送', exact: true });
    await expect(send).toBeEnabled();
    await send.click();
    await expect(page.getByText('来自隔离 BYOK 服务的合成回复。', { exact: true })).toBeVisible();
    const usage = await context.request.get(base + '/api/orbit/ai-usage', { headers });
    expect((await usage.json()).rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ provider: 'gemini', source: 'home', token_reports: 1 }),
      expect.objectContaining({ provider: 'openai_compatible', source: 'orbit', token_reports: 1 }),
    ]));
});

test('all BYOK cURL importers fill only their own drafts and keep secrets masked', async ({ page, context }) => {
  const token = await fixtureToken(context, 'preview-checkin@example.invalid', base);
  await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  const mutations: string[] = [];
  page.on('request', request => {
    if (request.url().includes('/api/orbit/byok/') && request.method() !== 'GET') mutations.push(request.method());
  });
  await page.goto(base + '/settings/ai');
  for (const [provider, label, model] of [
    ['openai', 'OpenAI API', 'gpt-preview'],
    ['gemini', 'Google Gemini', 'gemini-preview'],
    ['openai_compatible', 'OpenAI 兼容服务', 'deepseek-preview'],
  ]) {
    const card = page.locator('#byok-' + provider);
    await card.getByRole('button', { name: '配置 ' + label, exact: true }).click();
    await card.getByRole('button', { name: '从 cURL 填写' }).click();
    const curl = card.getByLabel('粘贴 cURL 命令');
    const apply = card.getByRole('button', { name: '填写表单' });
    const key = card.getByLabel(label + ' API Key', { exact: true });
    const models = card.getByLabel('手动添加模型（每行一个）');
    await models.fill('existing-model');
    await curl.fill('curl http://api.deepseek.com/v1/models');
    await apply.click();
    await expect(card.getByRole('alert')).toContainText('HTTPS');
    await expect(key).toBeEmpty();
    const input = `curl 'https://api.deepseek.com/v1/chat/completions' -H 'api-key: synthetic-preview-only' -d '{"model":"${model}"}'`;
    for (let attempt = 0; attempt < 2; attempt++) {
      await curl.fill(input);
      await apply.click();
      await expect(curl).toBeEmpty();
      if (attempt === 0) {
        await card.getByRole('button', { name: '显示密码', exact: true }).click();
        await expect(key).toHaveAttribute('type', 'text');
      }
    }
    await expect(card.getByRole('status')).toContainText('已填写');
    await expect(key).toHaveAttribute('type', 'password');
    await expect(key).toHaveValue('synthetic-preview-only');
    await expect(models).toHaveValue('existing-model\n' + model);
    await expect(card.getByLabel('默认模型', { exact: true })).toHaveValue(model);
    if (provider === 'openai_compatible') {
      await expect(card.getByLabel('Base URL', { exact: true })).toHaveValue('https://api.deepseek.com/v1');
      await expect(card.getByLabel('服务名称', { exact: true })).toHaveValue('DeepSeek');
    } else await expect(card.getByLabel('Base URL', { exact: true })).toHaveCount(0);
    await card.getByRole('button', { name: '取消', exact: true }).click();
    await expect(card.getByText('未配置', { exact: true })).toBeVisible();
  }
  expect(mutations).toEqual([]);
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('synthetic-preview-only');
});
