import { test, expect, type BrowserContext } from '@playwright/test';
import { fixtureToken } from './auth-fixture';

const base = 'http://127.0.0.1:4187';
const providers = ['OpenAI API', 'Google Gemini', '合成兼容服务'];

async function login(context: BrowserContext, theme = 'light') {
  const token = await fixtureToken(context, 'byok@example.invalid');
  await context.addInitScript(({ token, theme }) => {
    localStorage.setItem('aicalendar_token', token);
    localStorage.setItem('theme', theme);
  }, { token, theme });
  return { Authorization: 'Bearer ' + token };
}

for (const [width, height] of [[390, 844], [430, 932], [768, 1024], [1440, 900]]) for (const theme of ['light', 'dark']) {
  test(`BYOK settings and model pickers ${width}×${height} ${theme}`, async ({ page, context }) => {
    await login(context, theme);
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

test('a synthetic BYOK service runs main chat and Home recommendation through the real API and ledger', async ({ page, context }) => {
  const headers = await login(context);
  const fixtureTitle = '隔离预览的 BYOK 任务';
  const time = new Date(Date.now() + 20 * 60_000).toISOString();
  const created = await context.request.post(base + '/api/schedules', { headers, data: {
    title: fixtureTitle, type: 'event', start_time: time, calendar_id: 'personal', priority: 'high', category: 'other',
  } });
  expect(created.ok()).toBe(true);
  const id = (await created.json()).schedule.id;
  try {
    const pref = await context.request.put(base + '/api/home/preferences', { headers, data: {
      enabled: true, useContext: false, selection: { provider: 'gemini', models: { gemini: 'gemini-2.5-flash' } },
    } });
    expect(pref.ok()).toBe(true);
    const wait = page.waitForResponse(res => res.url().endsWith('/api/home/recommendations'));
    await page.goto(base);
    await expect(page.getByText(fixtureTitle, { exact: true })).toBeVisible();
    const home = await (await wait).json();
    expect(home.status).toBe('ready');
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
    await page.getByRole('button', { name: '发送', exact: true }).click();
    await expect(page.getByText('来自隔离 BYOK 服务的合成回复。', { exact: true })).toBeVisible();
    const usage = await context.request.get(base + '/api/orbit/ai-usage', { headers });
    expect((await usage.json()).rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ provider: 'gemini', source: 'home', token_reports: 1 }),
      expect.objectContaining({ provider: 'openai_compatible', source: 'orbit', token_reports: 1 }),
    ]));
  } finally {
    await context.request.delete(base + '/api/schedules/' + id, { headers });
  }
});
