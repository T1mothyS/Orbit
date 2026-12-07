import { test, expect, type BrowserContext } from '@playwright/test';
import { fixtureToken } from './auth-fixture';

const base = 'http://127.0.0.1:4186';

async function login(context: BrowserContext, theme = 'light', account = 'byok') {
  const token = await fixtureToken(context, account + '@example.invalid', base);
  await context.addInitScript(({ token, theme }) => {
    localStorage.setItem('aicalendar_token', token);
    localStorage.setItem('theme', theme);
  }, { token, theme });
  return { Authorization: 'Bearer ' + token };
}

for (const [width, height] of [[390, 844], [430, 932], [768, 1024], [1440, 900]]) for (const theme of ['light', 'dark']) {
  test(`多 API 连接与路由 ${width}×${height} ${theme}`, async ({ page, context }) => {
    test.setTimeout(60_000);
    const headers = await login(context, theme, `byok-matrix-${width}-${theme}`);
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(base + '/settings/ai');
    const settings = page.locator('#settings-byok');
    const add = settings.getByRole('button', { name: '新增 API 连接' });
    const fill = async (name: string, url: string, model: string, type?: string) => {
      await add.click();
      const form = settings.getByRole('form', { name: '新增 API 连接' });
      await expect(form.getByLabel('连接名称')).toBeFocused();
      if (type) {
        await form.getByRole('combobox', { name: 'API 服务商' }).click();
        await page.getByRole('option', { name: type, exact: true }).click();
      }
      await form.getByLabel('连接名称').fill(name);
      await form.getByLabel('Base URL', { exact: true }).fill(url);
      await form.getByLabel('API Key', { exact: true }).fill('synthetic-matrix-private-key');
      await form.getByLabel('手动添加模型（每行一个）').fill(model);
      await form.getByLabel('连接默认模型').fill(model);
      await form.getByRole('button', { name: '保存连接' }).click();
      await expect(settings.getByRole('button', { name: '编辑 ' + name, exact: true })).toBeVisible();
      await expect(add).toBeFocused();
    };
    await fill('Claude 合成连接', 'https://claude.example.invalid/v1', 'claude-preview', 'Anthropic Claude');
    await fill('兼容连接甲', 'https://alpha.example.invalid/v1', 'model-alpha');
    await fill('兼容连接乙', 'https://beta.example.invalid/v1', 'model-beta');
    await settings.getByRole('button', { name: '编辑 兼容连接乙', exact: true }).click();
    const edit = settings.getByRole('form', { name: '编辑 API 连接' });
    await expect(edit.getByLabel('连接名称')).toBeFocused();
    await expect(edit.getByLabel('API Key', { exact: true })).toBeEmpty();
    await edit.getByLabel('Base URL', { exact: true }).fill('https://beta-edited.example.invalid/v1');
    await expect(edit.getByLabel('API Key', { exact: true })).toHaveAttribute('required', '');
    await edit.getByRole('button', { name: '保存连接' }).click();
    await expect(edit).toBeVisible();
    await edit.getByLabel('API Key', { exact: true }).fill('synthetic-other-private-key');
    await edit.getByRole('button', { name: '保存连接' }).click();
    await expect(edit).toBeHidden();
    await settings.getByRole('button', { name: '测试 Claude 合成连接', exact: true }).click();
    await expect(settings.getByText(/连接验证通过/)).toBeVisible();
    await settings.getByRole('button', { name: '刷新 兼容连接甲 模型', exact: true }).click();
    await expect(settings.getByText(/模型目录已刷新/)).toBeVisible();
    await settings.getByRole('button', { name: '编辑 Claude 合成连接', exact: true }).scrollIntoViewIfNeeded();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: test.info().outputPath('phase-d-connections.png'), animations: 'disabled' });

    const defaultChoice = page.getByRole('combobox', { name: '对话模型服务', exact: true });
    await defaultChoice.click();
    await page.getByRole('option', { name: 'Claude 合成连接 · Anthropic Claude', exact: true }).click();
    await expect(page.getByRole('combobox', { name: '对话使用的模型' })).toHaveText('claude-preview');
    await expect(defaultChoice).toBeEnabled();
    await page.getByRole('button', { name: '功能模型路由' }).click();
    const feature = page.getByRole('combobox', { name: '功能使用的连接' });
    await feature.click();
    await page.getByRole('option', { name: '兼容连接乙 · OpenAI 兼容服务', exact: true }).click();
    await page.getByRole('combobox', { name: '功能指定模型' }).click();
    await page.getByRole('option', { name: 'model-beta', exact: true }).click();
    await page.getByRole('button', { name: '保存功能路由' }).click();
    await expect(page.getByText('首页推荐的模型路由已保存。')).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('phase-d-routing.png'), animations: 'disabled' });

    const toggle = settings.getByRole('switch', { name: '启用 Claude 合成连接' });
    await toggle.click();
    await expect(toggle).not.toBeChecked();
    await defaultChoice.click();
    await expect(page.getByRole('option', { name: /Claude 合成连接/ })).toHaveCount(0);
    await page.reload();
    await toggle.click();
    await expect(toggle).toBeChecked();

    await page.goto(base + '/assistant');
    await expect(page.locator('.orbit-model-name')).toHaveText(/claude-preview · Claude 合成连接/);
    await page.screenshot({ path: test.info().outputPath('phase-d-assistant.png'), animations: 'disabled' });
    await page.goto(base + '/settings/ai');
    await settings.getByRole('button', { name: '删除 兼容连接乙', exact: true }).click();
    await page.getByRole('button', { name: '确认继续', exact: true }).click();
    await expect(settings.getByText(/已清理 1 项模型路由/)).toBeVisible();
    await expect(add).toBeFocused();
    const routing = await context.request.get(base + '/api/orbit/ai-routing', { headers });
    expect((await routing.json()).overrides.home).toBeUndefined();
    expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('synthetic-matrix-private-key');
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

test('cURL fills an Anthropic draft and does not persist its secret on cancel', async ({ page, context }) => {
  await login(context);
  const mutations: string[] = [];
  page.on('request', request => {
    if (request.url().includes('/api/orbit/ai-connections') && request.method() !== 'GET') mutations.push(request.method());
  });
  await page.goto(base + '/settings/ai');
  await page.getByRole('button', { name: '新增 API 连接', exact: true }).click();
  const form = page.getByRole('form', { name: '新增 API 连接' });
  await form.getByRole('button', { name: '从 cURL 填写' }).click();
  const curl = form.getByLabel('粘贴 cURL 命令');
  const apply = form.getByRole('button', { name: '填写连接配置' });
  await curl.fill('curl http://example.invalid/v1/messages');
  await apply.click();
  await expect(page.getByRole('alert').filter({ hasText: 'HTTPS' })).toBeVisible();
  await expect(form.getByLabel('API Key', { exact: true })).toBeEmpty();
  await curl.fill(`curl https://api.anthropic.com/v1/messages -H 'x-api-key: synthetic-curl-key' -d '{"model":"claude-preview"}'`);
  await apply.click();
  await expect(form.getByRole('combobox', { name: 'API 服务商' })).toHaveText('Anthropic Claude');
  await expect(form.getByLabel('API Key', { exact: true })).toHaveAttribute('type', 'password');
  await expect(form.getByLabel('API Key', { exact: true })).toHaveValue('synthetic-curl-key');
  await expect(form.getByLabel('Base URL', { exact: true })).toHaveValue('https://api.anthropic.com/v1');
  await expect(form.getByLabel('连接默认模型')).toHaveValue('claude-preview');
  await form.getByRole('button', { name: '取消', exact: true }).click();
  await expect(form).toBeHidden();
  expect(mutations).toEqual([]);
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('synthetic-curl-key');
});
