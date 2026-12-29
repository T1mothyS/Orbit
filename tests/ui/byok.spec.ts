import { diagnosticScreenshot } from './visual-check';
import { fork } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test as playwright, expect, type BrowserContext } from '@playwright/test';
import { fixtureToken } from './auth-fixture';
import type { AiConnection } from '../../src/utils/ai-selection';

// Each attempt owns its server, login budget and database, including retries and repeat-each.
const test = playwright.extend<{ base: string }>({
  base: [async ({}, use) => {
    const dir = await mkdtemp(join(tmpdir(), 'orbit-byok-'));
    // Only the normal teardown below knows that the child has actually closed.
    try {
      const child = fork('scripts/orbit-ui-preview.ts', ['0', '--iteration', '--byok-ui', '--byok-attempt'], {
        execArgv: ['--import', 'tsx'],
        env: { ...process.env, TMPDIR: dir, TMP: dir, TEMP: dir },
      });
      const closed = new Promise<void>(resolve => child.once('close', () => resolve()));
      try {
        const port = await new Promise<number>((resolve, reject) => {
          const deadline = setTimeout(() => reject(new Error('BYOK preview failed to start')), 60_000);
          child.once('close', () => clearTimeout(deadline));
          child.once('error', reject);
          child.once('exit', code => reject(new Error('BYOK preview exited before startup: ' + code)));
          child.once('message', (message: { port: number }) => {
            clearTimeout(deadline);
            resolve(message.port);
          });
        });
        await use('http://127.0.0.1:' + port);
      } finally {
        child.kill();
        const force = setTimeout(() => child.kill('SIGKILL'), 5000);
        await closed;
        clearTimeout(force);
      }
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 3 });
    }
  // Startup (60s) and teardown share a fixture budget independent of the test body.
  }, { timeout: 70_000 }],
});

async function login(context: BrowserContext, base: string, theme = 'light', account = 'byok') {
  const token = await fixtureToken(context, account + '@example.invalid', base);
  await context.addInitScript(({ token, theme }) => {
    localStorage.setItem('aicalendar_token', token);
    localStorage.setItem('theme', theme);
  }, { token, theme });
  // Auxiliary API probes can straddle the preview's idle close during page interactions.
  return { Authorization: 'Bearer ' + token, Connection: 'close' };
}

for (const [width, height] of [[390, 844], [430, 932], [768, 1024], [1440, 900]]) for (const theme of ['light', 'dark']) {
  test(`多 API 连接与路由 ${width}×${height} ${theme}`, async ({ base, page, context }) => {
    test.setTimeout(60_000);
    const headers = await login(context, base, theme);
    const initial = await context.request.get(base + '/api/orbit/ai-connections', { headers });
    expect(initial.ok()).toBe(true);
    const names = (await initial.json()).connections.map((item: { name: string }) => item.name);
    for (const name of ['Claude 合成连接', '兼容连接甲', '兼容连接乙']) expect(names).not.toContain(name);
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(base + '/settings/ai'); await page.getByRole('button', { name: /^其他 API 连接/ }).click();
    const settings = page.locator('#settings-byok');
    const add = settings.getByRole('button', { name: '新增 API 连接' });
    const fill = async (name: string, url: string, model: string, type?: string) => {
      await add.click();
      const form = settings.getByRole('form', { name: '新增 API 连接' });
      await expect(add).toHaveCount(0);
      await expect(form.getByRole('group', {name: '连接信息 · 必填'})).toBeVisible();
      await expect(form.getByRole('group', {name: '模型设置 · 可选'})).toBeVisible();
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
      await expect(settings.getByRole('button', { name: '更多操作 ' + name, exact: true })).toBeVisible();
      await expect(add).toBeFocused();
    };
    await fill('Claude 合成连接', 'https://claude.example.invalid/v1', 'claude-preview', 'Anthropic Claude');
    await fill('兼容连接甲', 'https://alpha.example.invalid/v1', 'model-alpha');
    await fill('兼容连接乙', 'https://beta.example.invalid/v1', 'model-beta');
    await settings.getByRole('button', { name: '更多操作 兼容连接乙', exact: true }).click();
    await page.getByRole('menuitem', { name: '编辑连接', exact: true }).click();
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
    await settings.getByRole('button', { name: '更多操作 兼容连接甲', exact: true }).click();
    await page.getByRole('menuitem', { name: '刷新模型', exact: true }).click();
    await expect(settings.getByText(/模型目录已刷新/)).toBeVisible();
    await settings.getByRole('button', { name: '更多操作 Claude 合成连接', exact: true }).scrollIntoViewIfNeeded();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await diagnosticScreenshot(page, { path: test.info().outputPath('phase-d-connections.png'), animations: 'disabled' });

    const response = await context.request.get(base + '/api/orbit/ai-connections', { headers });
    expect(response.ok()).toBe(true);
    const { connections } = await response.json();
    const claude = connections.find((item: { name: string }) => item.name === 'Claude 合成连接');
    await page.route('**/api/orbit/ai-connections/' + claude.id + '/models', async route => {
      // route.fetch shares the API request pool. Don't leave its idle socket for the final GET.
      const directory = await route.fetch({ headers: { ...route.request().headers(), connection: 'close' } });
      await page.evaluate(() => window.dispatchEvent(new Event('orbit:provider-update')));
      await route.fulfill({ response: directory });
    }, { times: 1 });
    const defaultChoice = page.getByRole('button', {name: /^默认模型/});
    await defaultChoice.click();
    const defaults = page.getByRole('dialog', {name: '选择默认模型'});
    await defaults.getByRole('searchbox').fill('Claude 合成连接');
    await defaults.getByRole('region', {name: /Claude 合成连接/}).getByRole('button', {name: 'claude-preview'}).click();
    await expect(defaultChoice).toContainText('claude-preview');
    await expect(defaultChoice).toBeEnabled();
    await page.getByRole('button', { name: '功能模型路由' }).click();
    await page.getByRole('button', {name: /^首页推荐 跟随默认/}).click();
    const feature = page.getByRole('dialog', {name: '首页推荐 · 选择模型'});
    await feature.getByRole('region', {name: '兼容连接乙 · OpenAI 兼容服务'}).getByRole('button', {name: 'model-beta', exact: true}).click();
    await expect(page.getByRole('button', { name: '保存功能路由' })).toHaveCount(0);
    await expect(page.getByText('首页推荐的模型路由已保存。')).toBeVisible();
    await diagnosticScreenshot(page, { path: test.info().outputPath('phase-d-routing.png'), animations: 'disabled' });

    const toggle = settings.getByRole('switch', { name: '启用 Claude 合成连接' });
    await toggle.click();
    await expect(toggle).not.toBeChecked();
    await defaultChoice.click();
    await expect(defaults).toBeVisible();
    await expect(defaults.getByRole('region', { name: /Claude 合成连接/ })).toHaveCount(0);
    await page.reload(); await page.getByRole('button', { name: /^其他 API 连接/ }).click();
    await toggle.click();
    await expect(toggle).toBeChecked();

    await page.goto(base + '/assistant');
    await expect(page.locator('.orbit-model-name')).toHaveText(/claude-preview · Claude 合成连接/);
    await diagnosticScreenshot(page, { path: test.info().outputPath('phase-d-assistant.png'), animations: 'disabled' });
    await page.goto(base + '/settings/ai'); await page.getByRole('button', { name: /^其他 API 连接/ }).click();
    await settings.getByRole('button', { name: '更多操作 兼容连接乙', exact: true }).click();
    await page.getByRole('menuitem', { name: '删除连接', exact: true }).click();
    await page.getByRole('button', { name: '确认继续', exact: true }).click();
    await expect(settings.getByText(/已清理 1 项模型路由/)).toBeVisible();
    await expect(add).toBeFocused();
    const routing = await context.request.get(base + '/api/orbit/ai-routing', { headers });
    expect(routing.status()).toBe(200);
    expect((await routing.json()).overrides.home).toBeUndefined();
    expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('synthetic-matrix-private-key');
  });
}

const byokFlow = test.extend<{ byokSchedule: { fixtureTitle: string; headers: { Authorization: string } } }>({
  byokSchedule: async ({ base, context }, use) => {
    const headers = await login(context, base, 'light');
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
  async ({ base, page, context, byokSchedule: { fixtureTitle, headers } }) => {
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
    const connections = await (await context.request.get(base + '/api/orbit/ai-connections', { headers })).json();
    const openai = connections.connections.find((item: { providerType: string }) => item.providerType === 'openai');
    await page.route('**/ai-connections/' + openai.id + '/models', async route => {
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      const directory = await response.json();
      const extra = Array.from({ length: 9 }, (_, index) => ({ id: 'catalog-model-' + index, name: '合成目录模型 ' + index }));
      await route.fulfill({ response, json: { ...directory, models: [...directory.models, ...extra] } });
    });
    await page.goto(base + '/assistant');
    const composer = page.getByRole('textbox', { name: 'AI 助手输入框' });
    await composer.fill('你好，请简短回应。');
    const switchModel = page.getByRole('button', { name: /^切换模型/ });
    await expect(switchModel).toHaveCount(1);
    await expect(page.getByRole('link', { name: '模型设置', exact: true })).toHaveCount(0);
    await switchModel.click();
    const picker = page.getByRole('dialog', { name: '切换模型', exact: true });
    const openaiGroup = picker.getByRole('region', { name: /OpenAI/ });
    await expect(openaiGroup.getByRole('button', { name: 'gpt-4o-mini', exact: true })).toBeVisible();
    await expect(openaiGroup.getByText('OpenAI API', { exact: true })).toHaveCount(1);
    await expect(picker.getByRole('region', { name: 'Google Gemini', exact: true })
      .getByText('Google Gemini', { exact: true })).toHaveCount(1);
    const filter = picker.getByRole('searchbox', { name: '筛选模型' });
    await filter.fill('catalog-model-8');
    await expect(openaiGroup.getByRole('button')).toHaveCount(1);
    await expect(openaiGroup.getByRole('button', { name: '合成目录模型 8' })).toBeVisible();
    await expect(picker.getByRole('link', { name: '管理 API 连接与费用' })).toBeVisible();
    await filter.clear();
    const compatible = picker.getByRole('region', { name: '合成兼容服务', exact: true });
    await expect(compatible.getByText('OpenAI 兼容服务', { exact: true })).toBeVisible();
    const modelOption = compatible.getByRole('button', { name: 'local-preview', exact: true });
    let allowSave!: () => void;
    const savingGate = new Promise<void>(resolve => { allowSave = resolve; });
    await page.route('**/api/orbit/ai-routing', async route => {
      if (route.request().method() === 'PUT') await savingGate;
      await route.continue();
    });
    const saved = page.waitForResponse(res => res.url() === base + '/api/orbit/ai-routing' && res.request().method() === 'PUT');
    try {
      await modelOption.click();
      await expect(modelOption).toBeDisabled();
      await page.evaluate(() => window.dispatchEvent(new Event('orbit:provider-update')));
    } finally { allowSave(); }
    expect((await saved).ok()).toBe(true);
    await expect(picker).toBeHidden();
    await expect(switchModel).toHaveAccessibleName(/local-preview · 合成兼容服务/);
    await page.reload();
    await expect(switchModel).toHaveAccessibleName(/local-preview · 合成兼容服务/);
    await switchModel.click();
    await expect(modelOption).toHaveAttribute('aria-pressed', 'true');
    await picker.getByRole('link', { name: '管理 API 连接与费用' }).click();
    await expect(page).toHaveURL(base + '/settings/ai'); await page.getByRole('button', { name: /^默认模型/ }).click();
    const selected = page.getByRole('dialog', {name: '选择默认模型'}).getByRole('region', {name: /合成兼容服务/})
      .getByRole('button', {name: /local-preview/});
    await expect(selected).toHaveAttribute('aria-pressed', 'true');
    await expect(selected).toBeEnabled();
    await page.keyboard.press('Escape');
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

test('cURL fills an Anthropic draft and does not persist its secret on cancel', async ({ base, page, context }) => {
  await login(context, base);
  const mutations: string[] = [];
  page.on('request', request => {
    if (request.url().includes('/api/orbit/ai-connections') && request.method() !== 'GET') mutations.push(request.method());
  });
  await page.goto(base + '/settings/ai'); await page.getByRole('button', { name: /^其他 API 连接/ }).click();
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

for (const [width, height] of [[390, 844], [430, 932], [768, 1024], [1440, 900]]) for (const theme of ['light', 'dark']) {
  test(`AI 成本账本 ${width}×${height} ${theme}`, async ({ base, context, page }) => {
    test.setTimeout(75_000);
    const headers = await login(context, base, theme, 'byok-cost-isolated');
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const get = async (route: string) => {
      const response = await context.request.get(base + '/api/orbit/' + route, { headers });
      expect(response.ok()).toBe(true);
      return response.json();
    };
    expect((await get('ai-usage/events?limit=50')).events).toHaveLength(0);
    const { connections } = await get('ai-pricing');
    const connection = connections.find((item: { name: string }) => item.name === '合成兼容服务');
    const model = connection.defaultModel as string;
    expect(model.length).toBeGreaterThan(100);
    const routing = await context.request.put(base + '/api/orbit/ai-routing', { headers, data: {
      default: { connectionId: connection.id, modelId: model }, overrides: {},
    } });
    expect(routing.ok()).toBe(true);
    const openUsage = async () => {
      await page.goto(base + '/settings/ai#ai-usage-pricing');
      for (const name of [/^用量统计/, /^价格与汇率/]) {
        const trigger = page.getByRole('button',{name});
        await expect(trigger).toBeVisible();
        if (await trigger.getAttribute('aria-expanded') === 'false') await trigger.click();
      }
    };
    const usage = page.locator('#ai-usage-pricing');
    const form = usage.getByRole('form', { name: '模型定价' });
    const row = usage.getByRole('article', { name: '合成兼容服务 ' + model, exact: true });
    const savePrice = async (input: string, output: string) => {
      await form.getByRole('spinbutton', { name: '输入单价', exact: true }).fill(input);
      await form.getByRole('spinbutton', { name: '输出单价', exact: true }).fill(output);
      await form.getByRole('button', { name: '保存价格', exact: true }).click();
      await expect(form).toBeHidden();
    };
    const eventRows = async () => (await get('ai-usage/events?limit=50')).events;
    const invoke = async (prompt: string, count: number) => {
      await page.goto(base + '/assistant');
      await expect(page.locator('.orbit-model-name')).toHaveText(new RegExp(model));
      await page.getByRole('textbox', { name: 'AI 助手输入框' }).fill(prompt);
      await page.getByRole('button', { name: '发送', exact: true }).click();
      const replies = page.getByText('来自隔离 BYOK 服务的合成回复。', { exact: true });
      await expect(replies).toHaveCount(count, { timeout: 20_000 });
      await expect(replies.last()).toBeVisible();
      // Assert against the exact ledger response that satisfied the poll.
      let events: Awaited<ReturnType<typeof eventRows>>;
      await expect.poll(async () => {
        events = await eventRows();
        return events.length;
      }, { timeout: 20_000 }).toBe(count);
      return events!;
    };
    await openUsage();
    await usage.getByRole('button', { name: '配置模型价格' }).click();
    await form.getByRole('combobox', { name: '定价连接' }).click();
    await page.getByRole('option', { name: '合成兼容服务 · OpenAI 兼容服务', exact: true }).click();
    await expect(form.getByLabel('模型 ID')).toHaveValue(model);
    await form.getByRole('combobox', { name: '定价方式' }).click();
    await page.getByRole('option', { name: '自定义单价', exact: true }).click();
    for (const name of ['定价连接', '定价方式', '定价币种']) {
      const field = page.getByRole('combobox', { name, exact: true });
      await expect(form.locator('label').filter({ has: field })).toContainText(name);
    }
    const pricingFields = width < 768 ? form.locator('.settings-control-pair').first() : form;
    await pricingFields.evaluate(element => element.scrollIntoView({ block: 'center' }));
    await diagnosticScreenshot(page, { path: test.info().outputPath('phase-f-price-form.png'), animations: 'disabled' });
    await savePrice('2', '8');
    const [first] = await invoke('你好，请简短回应。', 1);
    expect(first).toMatchObject({ feature: 'chat', costStatus: 'provider_reported', providerReportedCost: .00021,
      pricingSnapshot: { inputPer1m: 2, outputPer1m: 8 }, inputTokens: 120, outputTokens: 42 });
    expect(first.estimatedCost).toBeCloseTo(.000576, 10);
    await openUsage();
    await expect(row).toContainText('$0.000576');
    await expect(row).toContainText('$0.00021');
    await row.getByRole('button', { name: '配置价格', exact: true }).click();
    await expect(form.getByRole('spinbutton', { name: '输入单价', exact: true })).toHaveValue('2');
    await savePrice('10', '30');
    expect(await eventRows()).toEqual([first]);
    await invoke('你好，请再简短回应一次。', 2);
    const final = await invoke('你好，请用一句话回应：缺少输出用量。', 3);
    expect(final).toContainEqual(first);
    expect(final.find((event: { id: string; costStatus: string }) => event.id !== first.id && event.costStatus === 'provider_reported'))
      .toMatchObject({ pricingSnapshot: { inputPer1m: 10, outputPer1m: 30 }, estimatedCurrency: 'USD' });
    expect(final.find((event: { costStatus: string }) => event.costStatus === 'unknown')).toMatchObject({
      costStatus: 'unknown', outputTokens: null, estimatedCost: null, providerReportedCost: null,
      pricingSnapshot: { inputPer1m: 10, outputPer1m: 30, gap: 'missing_tokens' } });
    const summary = await get('ai-usage');
    expect(summary.summary.estimated.USD).toBeCloseTo(.003036, 10);
    expect(summary.summary.providerReported.USD).toBeCloseTo(.00042, 10);
    expect(summary.summary).toMatchObject({ requests: 3, unknownCostRequests: 1, missingTokenRequests: 1 });
    await openUsage();
    const currentMonth = usage.getByLabel('用量月份');
    await expect(currentMonth).toHaveValue(summary.month);
    const previousMonth = new Date(summary.month + '-15T00:00:00Z');
    previousMonth.setUTCMonth(previousMonth.getUTCMonth() - 1);
    await currentMonth.fill(previousMonth.toISOString().slice(0, 7));
    await expect(usage.getByText('该月暂无 AI 调用。', { exact: true })).toBeVisible();
    await currentMonth.fill(summary.month);
    await usage.getByRole('button', {name: /^参考汇率/}).click();
    const rate = usage.getByRole('spinbutton', { name: 'USD 兑 CNY 参考汇率' });
    await rate.fill('7.75');
    await expect(usage.locator('.ai-cost-totals')).toContainText('¥0.023529');
    await usage.getByRole('button', { name: '保存汇率', exact: true }).click();
    await expect.poll(async () => (await get('ai-pricing')).usdToCnyRate).toBe(7.75);
    await expect(usage.locator('.ai-cost-totals')).toContainText('1 次未知');
    await expect(row).toContainText('缺 Token 1 次');
    const badges = row.locator('.settings-ai-badges');
    await expect(badges).toHaveCSS('flex-wrap', 'wrap');
    const badgeWidths = await badges.evaluate(element => ({
      available: element.getBoundingClientRect().width,
      badges: Array.from(element.children, badge => badge.getBoundingClientRect().width),
    }));
    expect(badgeWidths.badges).toHaveLength(2);
    expect(badgeWidths.badges.every(width => width < badgeWidths.available)).toBe(true);
    const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    expect(await fits()).toBe(true);
    await usage.locator('.ai-cost-totals').scrollIntoViewIfNeeded();
    await diagnosticScreenshot(page, { path: test.info().outputPath('phase-e-ledger.png'), animations: 'disabled' });
    await badges.scrollIntoViewIfNeeded();
    await diagnosticScreenshot(page, { path: test.info().outputPath('phase-f-badges.png'), animations: 'disabled' });
    await usage.getByText('最近请求记录', { exact: true }).click();
    const recent = usage.getByText(/预估 未知（Token 未提供）/);
    await expect(recent).toBeVisible();
    const snapshot = usage.getByText('调用时的价格快照', { exact: true }).last();
    await snapshot.click();
    await expect(snapshot.locator('..')).toContainText('$8.00');
    expect(await fits()).toBe(true);
    await recent.scrollIntoViewIfNeeded();
    await diagnosticScreenshot(page, { path: test.info().outputPath('phase-e-events.png'), animations: 'disabled' });

    await usage.getByRole('button',{name:/^参考汇率/}).click();
    await rate.fill('7.750');
    await expect(usage.getByRole('button', { name: '保存汇率', exact: true })).toBeDisabled();
    await page.getByRole('link', { name: '返回设置', exact: true }).click();
    await expect(page).toHaveURL(base + '/settings');

    await page.goto(base + '/project?view=statistics');
    const card = page.getByRole('region', { name: 'AI 用量与预估成本' });
    await expect(card).toContainText('统计月份 ' + summary.month);
    await expect(card).toContainText('3 次');
    await expect(card).toContainText('Token（完整回执）');
    await expect(card).toContainText('324');
    await expect(card).toContainText('$0.003036');
    await expect(card).toContainText('$0.00042');
    await expect(card).toContainText('¥0.023529');
    await expect(card).toContainText('对话');
    await expect(card.getByRole('link', { name: '配置模型单价' })).toHaveAttribute('href', '/settings/ai#ai-usage-pricing');
    expect(await fits()).toBe(true);
    await card.getByRole('heading', { name: 'AI 用量与预估成本' }).scrollIntoViewIfNeeded();
    await diagnosticScreenshot(page, { path: test.info().outputPath('phase-e-statistics.png'), animations: 'disabled' });

    await openUsage();
    await expect(row).toBeVisible();
    const settings = page.locator('#settings-byok');
    await page.getByRole('button', { name: /^其他 API 连接/ }).click();
    await settings.getByRole('button', { name: '更多操作 合成兼容服务', exact: true }).click();
    await page.getByRole('menuitem', { name: '编辑连接', exact: true }).click();
    const edit = settings.getByRole('form', { name: '编辑 API 连接' });
    await edit.getByLabel('连接名称').fill('合成兼容服务已改名');
    await edit.getByRole('button', { name: '保存连接', exact: true }).click();
    await expect(usage.getByRole('article', { name: '合成兼容服务已改名 ' + model, exact: true })).toBeVisible();
    expect(await eventRows()).toContainEqual(first);
  });
}

test('合并旧费用后，使用统计仍按实际功能显示调用次数', async ({ base, page, context }) => {
  await login(context, base);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route(/\/api\/orbit\/ai-usage(?:\?.*)?$/, async route => {
    const response = await route.fetch({ headers: { ...route.request().headers(), Connection: 'close' } });
    expect(response.ok()).toBe(true);
    const bill = await response.json();
    const summary = { ...bill.summary, requests: 3, inputTokens: 100, outputTokens: 20, totalTokens: 120,
      tokenReports: 3, providerReported: { USD: .375, CNY: null } };
    await route.fulfill({ response, json: { ...bill, summary,
      byFeature: [{ feature: 'legacy_unassigned', ...summary }],
      featureRequests: [{ feature: 'weekly_insights', requests: 2 }, { feature: 'home', requests: 1 }],
      legacyReportedOnly: { USD: .375, CNY: null },
    } });
  });
  await page.goto(base + '/project?view=statistics');
  const card = page.getByRole('region', { name: 'AI 用量与预估成本' });
  await expect(card).toContainText('$0.375');
  const rows = card.locator('.activity-ai-features > div');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0).locator('dt')).toHaveText('个人周报');
  await expect(rows.nth(0).locator('dd')).toHaveText('2 次');
  await expect(rows.nth(1).locator('dt')).toHaveText('首页推荐');
  await expect(rows.nth(1).locator('dd')).toHaveText('1 次');
  expect(await card.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await card.scrollIntoViewIfNeeded();
  await diagnosticScreenshot(page, { path: test.info().outputPath('legacy-feature-counts.png'), animations: 'disabled' });
});

for (const [width, height, theme] of [[390, 844, 'light'], [1440, 900, 'dark']] as const) {
  test(`手动套餐不会自动生成首页推荐或接管后台任务 ${width} ${theme}`, async ({ base, context, page }) => {
    await login(context, base, theme);
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const facts = [{ id: 'manual', title: '合成事项', explanation: '按规则推荐', kind: 'todo', source: 'schedule', href: '/today' }];
    const requests: unknown[] = [];
    await page.route('**/api/home', route => route.fulfill({ json: {
      date: '2026-12-05', generatedAt: '2026-12-05T00:00:00.000Z', timezone: 'Asia/Shanghai',
      greeting: '早上好，新的一天开始了', items: facts, aiAvailable: true, aiManualOnly: true,
    } }));
    await page.route('**/api/home/recommendations', route => {
      requests.push(route.request().postDataJSON());
      return route.fulfill({ json: { status: 'ready', items: [{ ...facts[0], title: '手动刷新完成' }] } });
    });
    await page.goto(base + '/');
    const home = page.getByRole('region', { name: '值得关注' });
    const refresh = home.getByRole('button', { name: '用 ChatGPT 刷新首页推荐' });
    await expect(refresh).toBeEnabled();
    await expect(home).toContainText('合成事项');
    expect(requests).toEqual([]);
    await diagnosticScreenshot(page, { path: test.info().outputPath('manual-use-home.png'), animations: 'disabled' });
    await refresh.click();
    await expect(home).toContainText('手动刷新完成');
    expect(requests).toEqual([{ refresh: true }]);
    await page.evaluate(() => window.dispatchEvent(new Event('orbit:data-change')));
    await expect(home).toContainText('合成事项');
    await expect(refresh).toBeEnabled();
    expect(requests).toEqual([{ refresh: true }]);
    const chat = { connectionId: 'chatgpt', modelId: 'manual-demo' };
    let current = chat;
    const changes: string[] = [];
    await page.route('**/api/orbit/ai-routing', route => {
      if (route.request().method() === 'PUT') {
        const update = route.request().postDataJSON();
        expect(update.overrides).toEqual({ proactive: chat });
        current = update.default;
        changes.push(current.modelId);
      }
      return route.fulfill({ json: {
        configured: true, revision: 'synthetic', default: current, overrides: { proactive: chat }, unavailable: [],
      } });
    });
    await page.route('**/api/orbit/ai-connections', async route => {
      const response = await route.fetch({ headers: { ...route.request().headers(), Connection: 'close' } });
      expect(response.ok()).toBe(true);
      const catalog = await response.json();
      for (const item of catalog.connections) if (item.id === 'chatgpt') item.connected = true;
      await route.fulfill({ response, json: catalog });
    });
    await page.route('**/api/orbit/chatgpt', route =>
      route.fulfill({ json: { eligible: true, connected: true, manualOnly: true } }));
    for (const prefix of ['ai-connections/', '']) {
      await page.route('**/api/orbit/' + prefix + 'chatgpt/models', route =>
        route.fulfill({ json: { models: [{ id: 'manual-demo', name: 'manual-demo' }] } }));
    }
    await page.goto(base + '/settings/ai');
    const settings = page.getByRole('button', { name: '功能模型路由' });
    await expect(settings).toContainText('2 项需重选');
    await expect(page.getByRole('button', { name: /^ChatGPT 已连接/ })).toBeVisible();
    await expect(page.getByText('当前连接的模型目录读取失败。')).toHaveCount(0);
    await settings.click();
    await expect(page.getByText('仅在手动刷新时使用 ChatGPT')).toBeVisible();
    await expect(page.getByText('仅在手动生成洞察时使用 ChatGPT')).toBeVisible();
    await expect(page.getByText('邮件导入需要选择其他连接')).toBeVisible();
    const proactive = page.getByRole('button', { name: /^主动提醒 / });
    await expect(proactive).toContainText('请重新选择');
    await proactive.scrollIntoViewIfNeeded();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await diagnosticScreenshot(page, { path: test.info().outputPath('manual-use-routing.png'), animations: 'disabled' });
    await proactive.click();
    const dialog = page.getByRole('dialog', { name: '主动提醒 · 选择模型' });
    await expect(dialog).toContainText('默认的 ChatGPT 仅限手动使用');
    await expect(dialog.getByRole('region', { name: /合成兼容服务/ }).getByRole('button', { name: 'local-preview' })).toBeVisible();
    await expect(dialog.getByRole('region', { name: 'ChatGPT' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(proactive).toBeFocused();
    await page.getByRole('button', { name: '首页推荐 仅在手动刷新时使用 ChatGPT 跟随默认', exact: true }).click();
    await expect(page.getByRole('dialog', { name: '首页推荐 · 选择模型' })
      .getByRole('region', { name: 'ChatGPT' }).getByRole('button', { name: 'manual-demo' })).toBeVisible();
    await page.keyboard.press('Escape');
    const choose = async (model: string) => {
      await page.getByRole('button', { name: /^默认模型/ }).click();
      const picker = page.getByRole('dialog', { name: '选择默认模型' });
      await picker.getByRole('button', { name: model, exact: true }).click();
      await expect(picker).toHaveCount(0);
    };
    await choose('local-preview');
    await expect(settings).toContainText('1 项需重选');
    await expect(page.getByText('邮件导入需要选择其他连接')).toHaveCount(0);
    await expect(proactive).toContainText('请重新选择');
    await choose('manual-demo');
    await expect(settings).toContainText('2 项需重选');
    await expect(page.getByText('仅在手动刷新时使用 ChatGPT')).toBeVisible();
    // Saving the default also refreshes connection catalogs in sibling panels.
    // Let their route.fetch bodies and assertions finish before context teardown.
    await page.unrouteAll({ behavior: 'wait' });
    expect(changes).toEqual(['local-preview', 'manual-demo']);
    expect(requests).toEqual([{ refresh: true }]);
  });
}

test('旧账号没有首页覆盖时展示继承的套餐和实际模型，不创建覆盖', async ({ base, page, context }) => {
  await login(context, base);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const writes: string[] = [];
  const choice = { connectionId: 'chatgpt', modelId: 'manual-demo' };
  await page.route('**/api/orbit/ai-routing', route => {
    if (route.request().method() !== 'GET') writes.push('routing');
    return route.fulfill({ json: { configured: false, revision: 'old', default: choice, overrides: {} } });
  });
  await page.route('**/api/home/preferences', route => {
    if (route.request().method() !== 'GET') writes.push('home');
    return route.fulfill({ json: { enabled: true, useContext: false, selection: null } });
  });
  await page.route('**/api/orbit/chatgpt/models', route =>
    route.fulfill({ json: { models: [{ id: choice.modelId, name: choice.modelId }] } }));
  await page.goto(base + '/settings/ai');
  const homeModel = page.getByRole('button', { name: /^首页推荐模型/ });
  await expect(homeModel).toContainText('manual-demo');
  await homeModel.click();
  await expect(page.getByRole('combobox', { name: '首页模型服务' })).toContainText('ChatGPT');
  await expect(page.getByRole('combobox', { name: '首页推荐模型' })).toContainText('manual-demo');
  await expect(page.getByText('首页默认按规则推荐，仅在手动刷新时使用 ChatGPT。')).toBeVisible();
  expect(writes).toEqual([]);
});

for (const [width, height] of [[390, 844], [1440, 900]]) for (const theme of ['light', 'dark']) {
  test(`ChatGPT 授权和一键配置保护原有选择 ${width} ${theme}`, async ({ base, page, context }) => {
    await login(context, base, theme);
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const gemini = { connectionId: 'gemini-demo', modelId: 'flash' };
    const chat = { connectionId: 'chatgpt', modelId: 'gpt-6-luna' };
    const home = { connectionId: 'home-demo', modelId: 'hy4-flash' };
    const original = { default: gemini, overrides: { home, experience: gemini } };
    let routing: { default: typeof chat; overrides: Record<string, typeof home> } = original;
    let connected = false, imports = 0, writes = 0, revision = 1;
    await page.route('**/api/orbit/chatgpt', route => route.fulfill({ json: { eligible: true, connected, clientId: connected ? 'registered' : undefined } }));
    await page.route('**/api/orbit/chatgpt/import', route => {
      imports++;
      connected = true;
      return route.fulfill({ json: { eligible: true, connected, clientId: 'registered' } });
    });
    const catalog = { enabled: true, connected: true, builtin: false, baseUrl: '', configuredModels: [], defaultModel: '' };
    await page.route('**/api/orbit/ai-connections', route => route.fulfill({ json: { providers: [], connections: [
      { ...catalog, id: 'chatgpt', name: 'ChatGPT', providerType: 'chatgpt', connected, builtin: true, modelCount: connected ? 2 : 0 },
      { ...catalog, id: gemini.connectionId, name: 'Google Gemini', providerType: 'gemini', modelCount: 68 },
      { ...catalog, id: home.connectionId, name: 'hy4 flash', providerType: 'openai_compatible', modelCount: 173 },
    ] satisfies AiConnection[] } }));
    await page.route('**/api/orbit/ai-connections/*/models', route =>
      route.fulfill({ json: { models: [{ id: 'flash', name: 'Gemini Flash' }, { id: home.modelId }] } }));
    await page.route('**/api/orbit/chatgpt/models', route => route.fulfill({ json: { models: [
      { id: 'gpt-custom', name: '自选模型' }, { id: chat.modelId, name: 'GPT-6-Luna' },
    ] } }));
    await page.route('**/api/orbit/ai-routing', route => {
      if (route.request().method() === 'PUT') {
        const body = route.request().postDataJSON();
        if (body.expectedRevision !== String(revision)) return route.fulfill({ status: 409, json: { error: 'conflict' } });
        writes++; revision++;
        routing = { default: body.default, overrides: body.overrides };
      }
      return route.fulfill({ json: { ...routing, configured: true, revision: String(revision) } });
    });
    await page.goto(base + '/settings/ai');
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const dialog = page.getByRole('dialog', { name: '确认模型范围' });
    await button('连接指南').click();
    const auth = page.getByRole('dialog', { name: '连接 ChatGPT' });
    await expect(auth).toContainText('npm run chatgpt:connect');
    await diagnosticScreenshot(page, { path: test.info().outputPath('guide.png'), animations: 'disabled' });
    await button('已有授权文件').click();
    const picker = auth.locator('input[type=file]');
    await picker.setInputFiles({ name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('invalid-demo') });
    await expect(auth.getByRole('alert')).toContainText('无法解析');
    await expect(auth).not.toContainText('invalid-demo');
    expect(imports).toBe(0);
    await page.route('**/api/orbit/chatgpt/import', route =>
      route.fulfill({ status: 400, json: { error: '无法核对授权签名 fixture-only' } }), { times: 1 });
    await picker.setInputFiles({ name: 'mock.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({
      access_token: 'fixture', id_token: 'fixture', refresh_token: 'fixture', client_id: 'registered',
    })) });
    await expect(auth.getByRole('alert')).toContainText('服务器到授权服务');
    await expect(auth).not.toContainText('fixture-only');
    expect(writes).toBe(0);
    await picker.setInputFiles({ name: 'mock.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({
      access_token: 'fixture', id_token: 'fixture', refresh_token: 'fixture', client_id: 'registered',
    })) });
    await expect(dialog).toContainText('第 3 步');
    await expect(dialog).toContainText('原默认模型为 Google Gemini · Gemini Flash');
    expect(imports).toBe(1);
    await dialog.getByRole('button', { name: '取消' }).click();
    expect(writes).toBe(0);
    await diagnosticScreenshot(page, { path: test.info().outputPath('setup.png'), animations: 'disabled' });
    await button('一键配置').click();
    await expect(button('应用推荐配置')).toBeEnabled();
    await diagnosticScreenshot(page, { path: test.info().outputPath('review.png'), animations: 'disabled' });
    revision++;
    await button('应用推荐配置').click();
    await expect(dialog.getByRole('alert')).toContainText('配置已变化');
    expect(writes).toBe(0);
    await button('重新读取').click();
    await button('应用推荐配置').click();
    await expect(button('撤销配置')).toBeEnabled();
    expect(routing.default).toEqual(chat);
    expect(routing.overrides).toEqual({ home, experience: gemini, email_import: gemini, proactive: gemini,
      prompt_optimize: gemini, weekly_insights: gemini, ai_import: gemini });
    await button('撤销配置').click();
    await expect(button('一键配置')).toBeEnabled();
    expect(routing).toEqual(original);
    routing = { default: { ...chat, modelId: 'gpt-custom' }, overrides: { home, experience: gemini, email_import: gemini,
      ai_import: gemini, proactive: gemini, weekly_insights: gemini, prompt_optimize: gemini } };
    revision++;
    await page.reload();
    await button('查看配置').click();
    await expect(dialog).toContainText('已配置 ChatGPT · 自选模型');
    await expect(button('应用推荐配置')).toHaveCount(0);
    await button('完成').click();
    await page.getByRole('button', { name: /^ChatGPT 已连接/ }).click();
    await button('重新授权').click();
    await expect(auth).toContainText('--registration');
    await auth.getByRole('button', { name: '取消' }).click();
    await page.getByRole('button', { name: /^ChatGPT 已连接/ }).click();
    await page.getByRole('button', { name: /^其他 API 连接/ }).click();
    await button('更多操作 Google Gemini').click();
    const refresh = page.getByRole('menuitem', { name: '刷新模型' });
    await refresh.hover();
    await diagnosticScreenshot(page, { path: test.info().outputPath('menu.png'), animations: 'disabled' });
    await page.getByRole('menuitem', { name: '删除连接' }).click();
    await expect(page.getByRole('dialog')).toContainText('Google Gemini');
    await page.getByRole('button', { name: '取消', exact: true }).click();
    await expect(button('更多操作 Google Gemini')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    expect(writes).toBe(2);
    expect(imports).toBe(1);
  });
}

for (const mode of ['automatic', 'explicit empty', 'partial read', 'unconfirmed save', 'wrong readback',
  'read interrupted', 'read changed', 'undo conflict', 'manual choice'] as const) {
  test('recommended model setup checks ' + mode, async ({ page, context, base }) => {
    await login(context, base, 'light');
    await page.setViewportSize(mode === 'automatic' || mode === 'read interrupted'
      ? { width: 390, height: 844 } : { width: 1440, height: 900 });
    const chat = { connectionId: 'chatgpt', modelId: 'gpt-6-luna' };
    const original = { configured: mode === 'explicit empty' || mode === 'undo conflict', default: null, overrides: {}, revision: 'before' };
    const writes: unknown[] = [];
    await page.route('**/api/orbit/chatgpt', route => route.fulfill({ json: { eligible: true, connected: true, clientId: 'registered' } }));
    await page.route('**/api/orbit/ai-connections', route => route.fulfill({ json: { connections: [{
      id: 'chatgpt', name: 'ChatGPT', providerType: 'chatgpt', builtin: true, enabled: true, connected: true,
      modelCount: 1, baseUrl: '', configuredModels: [], defaultModel: '',
    }] satisfies AiConnection[] } }));
    await page.route('**/api/orbit/chatgpt/models', route => route.fulfill({ json: { models: [
      { id: chat.modelId, name: 'Luna' },
      ...(mode === 'manual choice' ? [{ id: 'gpt-custom', name: '手动改选' }] : []),
    ] } }));
    let current: { configured: boolean; default: typeof chat | null; overrides: {}; revision: string } = original;
    let reviewing = false;
    let failNextRead = false;
    await page.route('**/api/orbit/ai-routing', route => {
      const request = route.request();
      if (request.method() === 'GET') {
        if (failNextRead) {
          failNextRead = false;
          return route.fulfill({ status: 503, json: {} });
        }
        return route.fulfill({ status: reviewing && mode === 'partial read' ? 206 : 200, json: current });
      }
      const body = request.postDataJSON();
      writes.push(body);
      if (request.method() !== 'PUT' || body.expectedRevision !== current.revision) return route.fulfill({ status: 409, json: {} });
      failNextRead = mode === 'read interrupted' || mode === 'read changed';
      current = body.undoSetup ? original : {
        default: body.default, overrides: body.overrides, configured: mode !== 'wrong readback', revision: 'after-' + writes.length,
      };
      const receipt = { default: current.default, overrides: current.overrides };
      return route.fulfill({ json: mode === 'unconfirmed save' ? { ...receipt, success: false } : receipt });
    });
    await page.goto(base + '/settings/ai');
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const model = page.locator('#ai-chat-model');
    const priorLabel = original.configured ? '未选择' : 'Luna';
    await expect(model).toContainText(priorLabel);
    await expect(button('一键配置')).toBeEnabled();
    reviewing = true;
    await button('一键配置').click();
    const dialog = page.getByRole('dialog', { name: '确认模型范围' });
    if (mode === 'partial read') {
      await expect(dialog.getByRole('alert')).toContainText('重新读取');
      await expect(button('应用推荐配置')).toHaveCount(0);
      expect(writes).toEqual([]);
      return;
    }
    await button('应用推荐配置').click();
    if (mode === 'unconfirmed save' || mode === 'wrong readback') {
      await expect(dialog.getByRole('alert')).toContainText(/核实|核对/);
      await expect(button('撤销配置')).toHaveCount(0);
      await expect(page.getByText(/已应用推荐配置/)).toHaveCount(0);
      expect(writes).toHaveLength(1);
      return;
    }
    if (mode === 'read interrupted' || mode === 'read changed') {
      await expect(dialog.getByRole('alert')).toContainText('可能已生效');
      await expect(button('撤销配置')).toHaveCount(0);
      await expect(page.getByText(/已应用推荐配置/)).toHaveCount(0);
      await expect(button('重新核对')).toBeEnabled();
      await diagnosticScreenshot(page, { path: test.info().outputPath('setup-check.png'), animations: 'disabled' });
      if (mode === 'read changed') current = { ...current, default: null, revision: 'other' };
      await button('重新核对').click();
      if (mode === 'read changed') {
        await expect(dialog.getByRole('alert')).toContainText(/无法核实|配置已变化/);
        await expect(button('撤销配置')).toHaveCount(0);
        await expect(button('重新核对')).toHaveCount(0);
        await expect(page.getByText(/已应用推荐配置/)).toHaveCount(0);
        expect(writes).toHaveLength(1);
        return;
      }
    }
    await expect(button('撤销配置')).toBeEnabled();
    expect(writes).toEqual([{ default: chat, overrides: {}, expectedRevision: 'before' }]);
    if (mode === 'manual choice') {
      await page.getByRole('button', { name: /^默认模型/ }).click();
      const picker = page.getByRole('dialog', { name: '选择默认模型' });
      await picker.getByRole('button', { name: '手动改选', exact: true }).click();
      await expect(picker).toHaveCount(0);
      await expect(model).toContainText('手动改选');
      await expect(button('撤销配置')).toHaveCount(0);
      await expect(page.getByText(/已应用推荐配置/)).toHaveCount(0);
      expect(writes[1]).toEqual({ default: { ...chat, modelId: 'gpt-custom' }, overrides: {}, expectedRevision: 'after-1' });
      expect(writes).toHaveLength(2);
      return;
    }
    if (mode === 'undo conflict') current = { ...current, revision: 'external' };
    await button('撤销配置').click();
    if (mode === 'undo conflict') {
      await expect(page.getByText(/配置已变化/)).toBeVisible();
      await expect(button('撤销配置')).toHaveCount(0);
      await expect(page.getByText(/已恢复之前/)).toHaveCount(0);
      expect(writes[1]).toEqual({ default: null, overrides: {}, expectedRevision: 'after-1' });
      expect(current).toEqual({ default: chat, overrides: {}, configured: true, revision: 'external' });
      expect(writes).toHaveLength(2);
      return;
    }
    if (mode === 'read interrupted') {
      await expect(page.getByRole('alert').filter({ hasText: '可能已生效' })).toBeVisible();
      await expect(page.getByText(/已恢复之前/)).toHaveCount(0);
      await expect(button('撤销配置')).toHaveCount(0);
      await expect(button('重新核对')).toBeEnabled();
      await diagnosticScreenshot(page, { path: test.info().outputPath('undo-check.png'), animations: 'disabled' });
      await button('重新核对').click();
    }
    await expect(button('一键配置')).toBeEnabled();
    await expect(page.getByText('已恢复之前的模型配置。')).toBeVisible();
    expect(current.configured).toBe(original.configured);
    expect(current.default).toBeNull();
    expect(writes).toHaveLength(2);
    expect(writes[1]).toEqual(original.configured ? { default: null, overrides: {}, expectedRevision: 'after-1' }
      : { undoSetup: { revision: 'before', default: null, overrides: {} }, expectedRevision: 'after-1' });
    await page.reload();
    await expect(model).toContainText(priorLabel);
    await expect(button('一键配置')).toBeEnabled();
    expect(writes).toHaveLength(2);
  });
}
