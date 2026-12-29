import { test, expect, type BrowserContext, type Request } from '@playwright/test';
import fs from 'node:fs';
import { fixtureToken } from './auth-fixture';
import { checkVisual, diagnosticScreenshot } from './visual-check';
const base = 'http://127.0.0.1:4187';
const visualPolicy = JSON.parse(fs.readFileSync(new URL('./visual-policy.json', import.meta.url), 'utf8')) as { settingsApproved?: boolean };
test.describe.configure({ retries: 0 });
async function login(context: BrowserContext, actor = 'preview-settings') {
  const token = await fixtureToken(context, actor + '@example.invalid');
  await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  await context.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
  return { Authorization: `Bearer ${token}` };
}
const categories = [['notifications', '通知与提醒'], ['ai', 'AI 与模型'], ['reports', '日报'], ['statistics', '使用统计'], ['library', '知识库'], ['integrations', '同步与集成'], ['data', '数据与备份'], ['advanced', '高级']] as const;
for (const [width, height] of [[390, 844], [430, 932], [768, 1024], [1440, 900]]) for (const theme of ['light', 'dark']) {
  test(`settings ${width} ${theme}: all categories use real pages and responsive controls`, async ({ context, page }) => {
    // Visual fixtures own their saved state; parallel functional cases mutate other accounts.
    await login(context);
    await page.clock.setFixedTime(new Date('2026-12-07T12:00:00Z'));
    await page.setViewportSize({ width, height }); await context.addInitScript(value => localStorage.setItem('theme', value), theme);
    const errors: string[] = []; page.on('pageerror', error => errors.push(error.message)); page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    const capture = async (name: string) => {
      // Sidebar clicks can scroll a short viewport before the destination renders.
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
      await checkVisual(page, name, !!visualPolicy.settingsApproved);
    };
    await page.goto(base + '/settings/account');
    const topbar = page.locator('.secondary-page-header'), back = page.getByRole('link', { name: '返回设置', exact: true });
    await expect(back).toBeVisible(); await expect(back).toHaveText('');
    const backBox = (await back.boundingBox())!;
    const titleBox = (await topbar.getByRole('heading', { level: 1 }).boundingBox())!;
    expect(Math.abs(backBox.y + backBox.height / 2 - titleBox.y - titleBox.height / 2)).toBeLessThanOrEqual(1);
    expect(backBox.x + backBox.width).toBeLessThan(titleBox.x);
    await expect(page.locator('.settings-workspace-main > :not(.secondary-page-header)').getByRole('combobox', { name: '搜索设置', exact: true })).toHaveCount(0);
    await expect(page.locator('.settings-workspace-brand,[data-account-menu-trigger]')).toHaveCount(0);
    if (width < 768) {
      const trigger = topbar.getByRole('button', { name: '搜索设置', exact: true });
      await expect(trigger).toBeVisible(); await expect(topbar.getByRole('combobox', { name: '搜索设置', exact: true })).toHaveCount(0);
      expect(backBox.height).toBeGreaterThanOrEqual(44); expect((await trigger.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    } else await expect(topbar.getByRole('combobox', { name: '搜索设置', exact: true })).toBeVisible();
    await diagnosticScreenshot(page, { path: test.info().outputPath('account.png') });
    await page.getByRole('tab', { name: '个人资料', exact: true }).click();
    await expect(page.getByRole('heading', { name: '个人资料', level: 1 })).toBeVisible();
    await page.getByRole('button', { name: /^个人背景/ }).click(); await expect(page.getByLabel('职业背景', { exact: true })).toBeVisible();
    await expect(page.locator('.context-form .oui-setting-disclosure')).toHaveCount(8);
    await expect(page.getByRole('region', {name:'背景',exact:true})).toBeVisible();
    await diagnosticScreenshot(page, { path: test.info().outputPath('profile.png') });
    for (const [category, title] of categories) {
      if (width < 768) { await page.getByRole('link', { name: '返回设置', exact: true }).filter({ visible: true }).click(); await page.getByRole('navigation', { name: '设置入口' }).getByRole('link', { name: new RegExp('^' + title) }).click(); }
      else await page.getByRole('navigation', { name: '设置分类' }).getByRole('link', { name: title, exact: true }).click();
      await expect(page.getByRole('heading', { level: 1, name: title, exact: true })).toBeVisible(); await page.waitForLoadState('networkidle');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      expect(await page.locator('.product-nav, .orbit-product-nav').count()).toBe(0);
      const invalidControls = await page.locator('input, button, [role=switch], [role=combobox]').evaluateAll(elements => elements.filter(element => element.getClientRects().length && getComputedStyle(element).fontSize === '0px').length);
      expect(invalidControls).toBe(0);
      const fieldWidths = await page.locator('.oui-setting-control .oui-input').evaluateAll(elements => elements.map(element => element.getBoundingClientRect().width));
      expect(Math.max(0, ...fieldWidths)).toBeLessThanOrEqual(421);
      if (category === 'statistics') {
        await expect(page.locator('.settings-workspace-main').getByRole('link', {name: /^已保存报告/})).toHaveCount(0);
        await diagnosticScreenshot(page, { path: test.info().outputPath('statistics.png') });
        await page.getByRole('tab', { name: '已保存报告', exact: true }).click();
        await expect(page.getByRole('tab', { name: '已保存报告', exact: true })).toHaveAttribute('aria-selected', 'true');
        await diagnosticScreenshot(page, { path: test.info().outputPath('statistics-history.png') });
      } else {
        if (category === 'ai') {
          const usage = page.getByRole('button', {name:/^用量统计/});
          await usage.click();
          await expect(page.getByText('该月暂无 AI 调用。', {exact:true})).toBeVisible();
          await usage.click();
        }
        if (category === 'library') {
          const card = page.locator('#setting-library-16152wn');
          await expect(card.getByRole('status')).toContainText('尚未生成');
          await expect(card.getByRole('button', { name: '生成令牌', exact: true })).toBeEnabled();
        }
        if (category === 'integrations') {
          const status = page.getByRole('button', {name:/^同步状态/});
          await status.click();
          await expect(status.getByText('已暂停', {exact:true})).toBeVisible();
          await expect(page.locator('#settings-caldav').getByText(/^(自动同步)?已暂停$/)).toHaveCount(1);
          await status.click();
          await expect(page.locator('#settings-guides .oui-badge--mono')).toContainText('ai-linkage-');
        }
        await capture(`settings-${category}-${width}-${theme}.png`);
      }
      if (category === 'notifications') await checkVisual(page, `settings-header-${width}-${theme}.png`, !!visualPolicy.settingsApproved, false);
      if (category === 'reports') {
        const mailTab = page.getByRole('tab', { name: '接收与邮件', exact: true });
        await mailTab.click();
        await expect(mailTab).toHaveAttribute('aria-selected', 'true');
        await page.getByRole('button', { name: /^外部工具授权/ }).click(); await expect(page.getByRole('button', { name: '生成令牌', exact: true })).toBeEnabled();
        await expect(page.getByRole('switch', { name: '接收并转发本地日报', exact: true })).toBeEnabled();
        await expect(page.getByRole('switch', { name: '日报邮件', exact: true })).toBeEnabled();
        await page.getByRole('button', { name: /^邮箱账号/ }).click(); await expect(page.getByRole('switch', { name: '启用日报读取', exact: true })).toBeEnabled();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await page.getByRole('button',{name:/^外部工具授权/}).click();
        await page.getByRole('button',{name:/^邮箱账号/}).click();
        await capture(`settings-reports-functional-${width}-${theme}.png`);
      }
    }
    await page.goto(base + '/help'); await expect(page.getByRole('heading', { level: 1, name: 'Orbit 使用指南', exact: true })).toBeVisible();
    await expect(page.locator('.orbit-help-page footer')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true); await capture(`help-${width}-${theme}.png`);
    expect(errors).toEqual([]);
  });
}
test('Cloud domains share one version, preserve cross-page drafts and stop on a 409', async ({ context, page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const headers = await login(context, 'preview-context');
  const seed = { profile: { background: { career_context: 'saved profile' }, extension: { keep: true } }, preferences: { target_reading_time_minutes: 12 }, future: { keep: ['unknown'] } };
  expect((await context.request.put(base + '/api/daily-report/cloud-context', { headers, data: { context: seed, expectedVersion: 0 } })).status()).toBe(200);
  await page.goto(base + '/settings/account/profile'); await page.getByRole('button', { name: /^个人背景/ }).click(); await page.getByRole('button', { name: '编辑职业背景', exact: true }).click();
  await page.getByRole('dialog').getByRole('textbox', { name:'职业背景' }).fill('draft profile');
  await page.getByRole('button', { name:'保存到草稿' }).click();
  await page.getByRole('navigation', { name: '设置分类' }).getByRole('link', { name: '日报', exact: true }).click();
  await page.getByRole('button', { name: /^阅读时长/ }).click();
  const minutes = page.getByLabel('目标阅读时长（分钟）', {exact: true});
  await expect(minutes).toHaveValue('12');
  const preset = page.getByRole('button', {name: '15 分钟', exact: true});
  await preset.press('Enter');
  await expect(preset).toHaveAttribute('aria-pressed', 'true');
  await expect(minutes).toHaveCount(0);
  await page.getByRole('button', {name: '自定义时长'}).click();
  await expect(minutes).toHaveValue('15');
  await minutes.fill('18');
  await page.getByRole('button', { name: '保存', exact: true }).click(); await expect(page.getByText('已保存，下一次 Cloud 日报读取时生效。', { exact: true }).filter({visible:true})).toBeVisible();
  let saved = (await (await context.request.get(base + '/api/daily-report/cloud-context', { headers })).json()).context;
  expect(saved.context.profile.background.career_context).toBe('saved profile'); expect(saved.context.preferences.target_reading_time_minutes).toBe(18); expect(saved.context.future).toEqual(seed.future);
  await page.getByRole('navigation', { name: '设置分类' }).getByRole('link', { name: '账户与安全', exact: true }).click(); await page.getByRole('tab', { name: '个人资料', exact: true }).click();
  await page.getByRole('button', { name: /^个人背景/ }).click(); await expect(page.getByLabel('职业背景', { exact: true })).toHaveText('draft profile'); await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(page.getByRole('button', { name: '保存', exact: true })).toHaveCount(0);
  saved = (await (await context.request.get(base + '/api/daily-report/cloud-context', { headers })).json()).context; expect(saved.version).toBe(3); expect(saved.context.profile.extension.keep).toBe(true);
  await page.getByRole('button', { name: '编辑职业背景', exact: true }).click();
  await page.getByRole('dialog').getByRole('textbox', { name:'职业背景' }).fill('conflicting draft');
  await page.getByRole('button', { name:'保存到草稿' }).click();
  await context.request.put(base + '/api/daily-report/cloud-context', { headers, data: { context: { ...saved.context, future: { keep: ['external update'] } }, expectedVersion: saved.version } });
  await page.getByRole('button', { name: '保存', exact: true }).click(); await expect(page.getByRole('button', { name: '核对新版' })).toBeVisible();
  await expect(page.getByLabel('职业背景', { exact: true })).toHaveText('conflicting draft'); await expect(page.getByRole('button', { name: '保存', exact: true })).toBeDisabled();
  await diagnosticScreenshot(page, { path: test.info().outputPath('settings-conflict-1440-light.png'), fullPage: true });
});

test('model test choices load automatically and ignore a slower previous service', async ({ context, page }) => {
  await login(context);
  await page.route('**/api/orbit/ai-connections', route => route.fulfill({ json: { providers: [], connections:
    ['openai', 'gemini'].map(provider => ({
      id: 'fixture-' + provider, providerType: provider, legacySlot: provider, enabled: true, connected: true, builtin: false,
      name: provider === 'openai' ? 'OpenAI API' : 'Google Gemini', baseUrl: '', configuredModels: [], defaultModel: '', modelCount: 0,
    })) } }));

  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/orbit/byok/openai/models', async route => {
    await hold;
    await route.fulfill({ json: { models: [{ id: 'old-preview-model', name: '慢服务的模型' }] } });
  });
  await page.route('**/api/orbit/byok/gemini/models', route => route.fulfill({ json: { models: [{ id: 'fresh-preview-model', name: '新服务的模型' }] } }));
  await page.goto(base + '/settings/ai'); await page.getByRole('button', { name: /^模型能力测试/ }).click();
  const service = page.getByRole('combobox', { name: '测试服务', exact: true });
  const model = page.getByRole('combobox', { name: '测试模型', exact: true });
  await expect(model).toBeDisabled();
  await expect(service).toBeEnabled();
  await service.click();
  const slow = page.waitForRequest('**/api/orbit/byok/openai/models');
  await page.getByRole('option', { name: /^OpenAI API/, exact: false }).click();
  await slow;
  await service.click();
  await page.getByRole('option', { name: /^Google Gemini/, exact: false }).click();
  await expect(model).toHaveText('新服务的模型');
  release();
  await expect(model).toHaveText('新服务的模型');
  await expect(page.getByRole('button', { name: '测试图片', exact: true })).toBeEnabled();
});
for (const width of [390, 1440]) test(`header search ${width}: keyboard, empty results, deep link focus and return stay usable`, async ({ context, page }) => {
  await login(context); await page.setViewportSize({ width, height: 900 });
  await context.addInitScript(() => localStorage.setItem('theme', 'dark'));
  await page.goto(base + '/library/settings');
  const topbar = page.locator('.secondary-page-header'), trigger = topbar.getByRole('button', { name: '搜索设置', exact: true }), input = topbar.getByRole('combobox', { name: '搜索设置', exact: true });
  if (width < 768) { await trigger.click(); await expect(input).toBeFocused(); }
  await input.fill('没有这个设置的合成关键词'); await expect(page.getByRole('status').filter({ hasText: '没有匹配的设置项' })).toBeVisible();
  await input.fill('备份密码'); await expect(page.getByRole('listbox', { name: '设置搜索结果', exact: true })).toBeVisible();
  await expect(input).toHaveAttribute('inputmode', 'search');
  await input.evaluate(element => element.blur());
  if (width < 768) {
    await expect(input).toHaveValue('备份密码');
    await expect(page.getByRole('listbox', { name: '设置搜索结果', exact: true })).toBeVisible();
    expect(await page.evaluate(() => window.__orbitHandleBack?.('system'))).toBe('handled');
    await expect(input).toHaveCount(0);
    await expect(page).toHaveURL(base + '/settings/library');
    await trigger.click();
    await expect(input).toBeFocused();
    await expect(input).toHaveValue('备份密码');
  } else {
    await expect(page.getByRole('listbox', { name: '设置搜索结果', exact: true })).toHaveCount(0);
    await input.focus();
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  // The search list can open before the library card behind it finishes loading.
  const libraryStatus = page.locator('#setting-library-16152wn').getByRole('status');
  await expect(libraryStatus).toBeVisible();
  await expect(libraryStatus).toHaveText('尚未生成');
  await checkVisual(page, `settings-header-search-${width}-dark.png`, !!visualPolicy.settingsApproved, false);
  await input.press('Escape');
  if (width < 768) { await expect(trigger).toBeFocused(); await expect(input).toHaveCount(0); await trigger.click(); }
  else { await expect(input).toBeFocused(); await expect(page.getByRole('listbox', { name: '设置搜索结果', exact: true })).toHaveCount(0); }
  await input.clear(); await input.fill('备份密码'); await input.press('Enter'); await expect(page).toHaveURL(/\/settings\/data\?settings=/);
  const id = new URL(page.url()).searchParams.get('settings')!;
  await expect(page.locator(`[id="${id}"]`)).toBeFocused();
  if (width < 768) await expect(input).toHaveCount(0);
  await page.getByRole('link', { name: '返回设置', exact: true }).click(); await expect(page).toHaveURL(base + '/settings');
});
test('report email automatic save preserves the cross-page email draft and only writes its own toggle', async ({ context, page }) => {
  const headers = await login(context, 'preview-notifications');
  await page.goto(base + '/settings/reports/delivery');
  const report = page.getByRole('region', { name: '邮件通知', exact: true });
  const edit = report.getByRole('link', { name: /^编辑共享收件邮箱/ });
  await edit.click();
  const row = page.locator('#setting-notifications-x4nqrq');
  await expect(row).toBeFocused();
  await row.click();
  await page.getByLabel('提醒收件邮箱', { exact: true }).fill('draft@example.invalid');
  await page.goBack();
  await expect(page).toHaveURL(base + '/settings/reports/delivery');
  const reportSwitch = report.getByRole('switch', { name: '日报邮件', exact: true });
  await expect(reportSwitch).toBeEnabled();
  if (await reportSwitch.getAttribute('aria-checked') !== 'true') await reportSwitch.click();
  await expect(reportSwitch).toBeEnabled();
  const read = async () => (await (await context.request.get(base + '/api/notification-preferences', { headers })).json()).preference;
  let preference = await read();
  expect(preference.reminderEmail).not.toBe('draft@example.invalid');
  expect(preference.reportEmailEnabled).toBe(true);
  await edit.click(); await row.click();
  const email = page.getByLabel('提醒收件邮箱', { exact: true });
  await expect(email).toHaveValue('draft@example.invalid');
  await page.getByRole('button', { name: '保存邮箱', exact: true }).click();
  await expect(row).toContainText('draft@example.invalid');
  preference = await read();
  expect(preference.reminderEmail).toBe('draft@example.invalid');
  expect(preference.reportEmailEnabled).toBe(true);
});

test('a notification deep link focuses the requested row when its settings finish loading', async ({ context, page }) => {
  await login(context);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/notification-preferences', async route => { await gate; await route.continue(); });
  await page.goto(base + '/settings/notifications?settings=setting-notifications-x4nqrq');
  const receiver = page.locator('#setting-notifications-x4nqrq');
  await expect(receiver).toBeDisabled();
  release();
  await expect(receiver).toBeFocused();
});

test('notification switch saves immediately and rolls back only the failed write', async ({ context, page }) => {
  const headers = await login(context, 'preview-notifications');
  const endpoint = '**/api/notification-preferences';
  const read = async () => (await (await context.request.get(base + '/api/notification-preferences', { headers })).json()).preference;
  const before = await read();
  await page.goto(base + '/settings/notifications');
  const toggle = page.getByRole('switch', { name: '开启每日提醒' });
  await expect(toggle).toBeEnabled();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const writes: unknown[] = [];
  await page.route(endpoint, async route => {
    if (route.request().method() !== 'PUT') return route.continue();
    writes.push(route.request().postDataJSON());
    await gate;
    return route.fulfill({ status: 503, json: { error: '这次提醒设置保存失败' } });
  });
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', String(!before.enabled));
  await expect(toggle).toBeDisabled();
  release();
  await expect(toggle).toHaveAttribute('aria-checked', String(before.enabled));
  await expect(page.getByText('这次提醒设置保存失败', { exact: true }).first()).toBeVisible();
  expect((await read()).enabled).toBe(before.enabled);
  expect(writes).toEqual([{ enabled: !before.enabled }]);
  await page.unroute(endpoint);
  await toggle.click();
  await expect(toggle).toBeEnabled();
  expect((await read()).enabled).toBe(!before.enabled);
  await toggle.click(); await expect(toggle).toBeEnabled();
});

const city = { name: '石家庄市', admin1: '河北省', country: '中国', latitude: 38.04, longitude: 114.5, timezone: 'Asia/Shanghai' };

test('notification disclosures validate the address, preserve failed edits, and search, retry and clear a city', async ({ context, page }) => {
  const headers = await login(context, 'preview-context');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(base + '/settings/notifications');
  const recipient = page.locator('#setting-notifications-x4nqrq'), place = page.locator('#setting-notifications-jguncx');
  const get = async () => (await (await context.request.get(base + '/api/notification-preferences', { headers })).json()).preference;
  const before = await get();
  await expect(recipient).toBeEnabled();
  for (const label of ['提醒收件邮箱', '每日提醒时间', '搜索常驻城市']) await expect(page.getByLabel(label, { exact: true })).toHaveCount(0);
  for (const name of ['保存邮箱', '保存提醒时间', '保存通知设置', '取消未保存修改', '保存周报设置']) await expect(page.getByRole('button', { name, exact: true })).toHaveCount(0);
  await recipient.click();
  const dialog = page.getByRole('dialog', { name: '编辑接收邮箱' });
  const input = dialog.getByLabel('提醒收件邮箱');
  await input.fill('invalid');
  await dialog.getByRole('button', { name: '保存邮箱' }).click();
  await expect(dialog.getByRole('alert')).toContainText('有效的邮箱');
  expect((await get()).reminderEmail).toBe(before.reminderEmail);
  await input.fill('retry@example.invalid');
  await page.route('**/api/notification-preferences', route => route.request().method() === 'PUT'
    ? route.fulfill({ status: 503, json: { error: '邮件保存暂不可用' } }) : route.continue());
  await dialog.getByRole('button', { name: '保存邮箱' }).click();
  await expect(dialog.getByRole('alert')).toContainText('邮件保存暂不可用');
  await expect(input).toHaveValue('retry@example.invalid');
  await dialog.getByRole('button', { name: '取消' }).click();
  await expect(recipient).toBeFocused();
  await page.unroute('**/api/notification-preferences');
  await recipient.click();
  await expect(input).not.toHaveValue('retry@example.invalid');
  await input.fill('changed@example.invalid');
  await dialog.getByRole('button', { name: '保存邮箱' }).click();
  await expect(recipient).toContainText('changed@example.invalid');
  await recipient.click(); await input.clear();
  await page.route('**/api/notification-preferences', route => route.request().method() === 'PUT'
    ? route.fulfill({ status: 503, json: { error: '暂时无法恢复默认邮箱' } }) : route.continue());
  await dialog.getByRole('button', { name: '保存邮箱' }).click();
  await expect(dialog.getByRole('alert')).toContainText('暂时无法恢复默认邮箱');
  await expect(input).toBeEmpty();
  await page.unroute('**/api/notification-preferences');
  await dialog.getByRole('button', { name: '保存邮箱' }).click();
  await expect(recipient).toContainText('默认使用注册邮箱');
  expect((await get()).reminderEmail).toBe('preview-context@example.invalid');

  let searches = 0, emailQueries = 0;
  await page.route('**/api/weather/locations?*', route => {
    const q = new URL(route.request().url()).searchParams.get('q');
    if (q?.includes('@')) emailQueries++;
    if (q === '石家庄' && ++searches === 1) return route.fulfill({ status: 502, json: { error: 'synthetic unavailable' } });
    return route.fulfill({ json: { locations: q === '石家庄' ? [city] : [] } });
  });
  await place.click();
  const chooser = page.getByRole('dialog', { name: '常驻城市', exact: true });
  const search = chooser.getByRole('searchbox');
  await search.fill('sample@example.invalid');
  await expect(chooser.getByText('没有匹配的结果')).toBeVisible();
  expect(emailQueries).toBe(0);
  await search.fill('无匹配地点');
  await expect(chooser.getByText('没有匹配的结果')).toBeVisible();
  await search.fill('石家庄');
  await expect(chooser.getByRole('alert')).toContainText('搜索失败');
  expect(emailQueries).toBe(0);
  await chooser.getByRole('button', { name: '重试搜索' }).click();
  await chooser.getByRole('option', { name: /石家庄市/ }).click();
  await expect(place).toContainText('石家庄市');
  await expect(place).toBeEnabled();
  expect((await get()).homeLocation).toEqual(city);
  await place.click();
  await expect(chooser.getByText(/石家庄市.*河北省/)).toBeVisible();
  await chooser.getByRole('button', { name: '清除选择' }).click();
  await expect(place).toContainText('未设置');
  await expect(place).toBeEnabled();
  expect((await get()).homeLocation).toBeNull();
});

test('weekly preferences disclose after enabling and each change reaches the existing API', async ({ context, page }) => {
  const headers = await login(context, 'preview-context');
  const endpoint = base + '/api/orbit/weekly/preferences';
  const read = async () => (await context.request.get(endpoint, { headers })).json();
  await page.goto(base + '/settings/notifications');
  const toggle = page.getByRole('switch', { name: '开启自动周报' });
  const day = page.getByRole('button', { name: /^发送星期/ });
  const time = page.getByRole('button', { name: /^发送时间/ });
  await expect(toggle).toBeEnabled();
  await expect(day).toHaveCount(0);
  await expect(time).toHaveCount(0);
  await toggle.click();
  await expect(day).toBeEnabled();
  expect((await read()).enabled).toBe(true);
  await day.click();
  const weekdays = page.getByRole('dialog', { name: '周报星期' });
  await weekdays.getByRole('option', { name: '周三', exact: true }).click();
  await expect(day).toContainText('周三'); await expect(day).toBeEnabled();
  expect((await read()).weekday).toBe(3);
  await time.click();
  const clock = page.getByRole('dialog', { name: '周报时间选择' });
  await clock.getByRole('listbox', { name: /小时/ }).press('Home');
  await clock.getByRole('listbox', { name: /分钟/ }).press('End');
  await clock.getByRole('button', { name: '确定' }).click();
  await expect(time).toBeEnabled(); await expect(time).toContainText('00:59');
  expect(await read()).toMatchObject({ enabled: true, weekday: 3, hour: 0, minute: 59 });
  await toggle.click();
  await expect(day).toHaveCount(0); await expect(time).toHaveCount(0);
  await expect(toggle).toBeEnabled();
  expect((await read()).enabled).toBe(false);
});

for (const [width, height] of [[390, 844], [430, 932], [768, 1024], [1440, 900]]) for (const theme of ['light', 'dark']) {
  test(`W2 notification screenshots ${width} ${theme}`, async ({ page, context }) => {
    await login(context);
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await context.addInitScript(value => localStorage.setItem('theme', value), theme);
    await page.route('**/api/notification-preferences', route => route.request().method() === 'GET'
      ? route.fulfill({ json: { preference: { enabled: true, hour: 8, minute: 0, reminderEmail: 'preview-settings@example.invalid', homeLocation: city, quietHoursEnabled: true, quietStart: '22:00', quietEnd: '08:00' } } })
      : route.continue());
    await page.route('**/api/weather/locations?*', route => route.fulfill({ json: { locations: [city] } }));
    await page.goto(base + '/settings/notifications');
    const clock = page.locator('#setting-notifications-1fhsl');
    await expect(clock).toBeEnabled();
    await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /\bdark\b/ : /^(?!.*\bdark\b).*$/);
    const shot = (state: string) => checkVisual(page, `w2-notifications-${state}-${width}-${theme}.png`, false, false);
    await shot('main');
    await clock.click();
    await expect(page.getByRole('dialog', { name: '每日提醒时间选择' })).toBeInViewport({ ratio: 1 });
    await shot('time'); await page.keyboard.press('Escape');
    await page.locator('#setting-notifications-x4nqrq').click();
    await expect(page.getByRole('dialog', { name: '编辑接收邮箱' })).toBeInViewport({ ratio: 1 });
    await shot('email'); await page.keyboard.press('Escape');
    await page.locator('#setting-notifications-jguncx').click();
    await page.getByRole('searchbox', { name: '搜索常驻城市' }).fill('石家庄');
    await expect(page.getByRole('option', { name: /石家庄市/ })).toBeVisible();
    await expect(page.getByRole('dialog', { name: '常驻城市', exact: true })).toBeInViewport({ ratio: 1 });
    await shot('city'); await page.keyboard.press('Escape');
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await expect(page.getByText('当前设备：Web', { exact: true })).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await shot('bottom');
  });
}

test('legacy URLs, global setting search, unknown targets and forbidden targets stay explicit', async ({ context, page }) => {
  await login(context);
  for (const [legacy, canonical] of [['/reports/settings', '/settings/reports'], ['/library/settings', '/settings/library'], ['/settings/profile', '/settings/account/profile'], ['/library/preferences', '/settings/reports'], ['/assistant?settings=setting-ai-1l45kwl', '/settings/ai?settings=setting-ai-1l45kwl']]) {
    await page.goto(base + legacy); await expect(page).toHaveURL(base + canonical);
    if (legacy === '/reports/settings' || legacy === '/library/settings') await expect(page.getByRole('link', { name: '返回设置', exact: true })).toHaveAttribute('href', '/settings');
  }
  await page.goto(base + '/library/settings');
  await page.getByRole('navigation', { name: '设置分类' }).getByRole('link', { name: '账户与安全', exact: true }).click();
  await page.getByRole('tab', { name: '个人资料', exact: true }).click();
  await expect(page.getByRole('link', { name: '返回设置', exact: true })).toHaveAttribute('href', '/settings');
  await page.goto(base + '/reports/settings?settings=settings-report-personalization');
  await expect(page).toHaveURL(base + '/settings/reports?settings=settings-report-personalization');
  await expect(page.getByRole('tab', { name: '个性化', exact: true })).toHaveAttribute('aria-selected', 'true');
  const search = page.getByRole('combobox', { name: '搜索设置', exact: true }); await search.fill('备份密码'); await search.press('Enter'); await expect(page).toHaveURL(/\/settings\/data\?settings=/);
  await page.goto(base + '/settings?settings=not-a-real-setting'); await expect(page.getByText('设置项不存在', { exact: true })).toBeVisible();
  await page.goto(base + '/settings/advanced?settings=settings-admin'); await expect(page.getByText('无权访问此设置项', { exact: true })).toBeVisible(); await expect(page.getByRole('button', { name: '打开管理面板' })).toHaveCount(0);
});
test('leaving Settings protects ordinary drafts; returning to an AI category clears its secret input', async ({ context, page }) => {
  await login(context, 'preview-guards'); await page.goto(base + '/settings/account/profile'); await page.getByRole('button', { name: /^个人背景/ }).click(); await page.getByRole('button', { name: '编辑职业背景', exact: true }).click();
  await page.getByRole('dialog').getByRole('textbox', { name:'职业背景' }).fill('unsaved profile');
  await page.getByRole('button', { name:'保存到草稿' }).click();
  await page.getByRole('link', { name: '返回设置', exact: true }).click();
  await page.getByRole('link', { name: '返回主应用', exact: true }).click(); await expect(page.getByRole('button',{name:'继续编辑'})).toBeFocused(); await page.getByRole('button',{name:'继续编辑'}).click();
  await expect(page).toHaveURL(base + '/settings');
  await page.getByRole('navigation', { name: '设置分类' }).getByRole('link', { name: '个人资料', exact: true }).click();
  await expect(page).toHaveURL(base + '/settings/account/profile');
  await expect(page.getByLabel('职业背景', { exact: true })).toHaveText('unsaved profile');
  await page.getByRole('navigation', { name: '设置分类' }).getByRole('link', { name: 'AI 与模型', exact: true }).click();
  await page.getByRole('button', { name: /^WorkBuddy/ }).click(); await page.getByRole('button', { name: '配置 API Key', exact: true }).click(); await page.getByLabel('API Key（必填）', { exact: true }).fill('synthetic-secret-input-only');
  await page.getByRole('navigation', { name: '设置分类' }).getByRole('link', { name: '账户与安全', exact: true }).click();
  await expect(page.getByRole('button',{name:'继续编辑'})).toBeFocused();
  await page.getByRole('button',{name:'放弃修改'}).click(); await page.getByRole('navigation', { name: '设置分类' }).getByRole('link', { name: 'AI 与模型', exact: true }).click();
  await expect(page.getByLabel('API Key（必填）', { exact: true })).toHaveValue('');
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]).includes('synthetic-secret-input-only'))).toBe(false);
});
test('help only appends a controlled question to the existing conversation and never sends it', async ({ context, page }) => {
  await login(context); await page.goto(base + '/assistant'); const input = page.getByLabel('AI 助手输入框', { exact: true }); await input.fill('existing draft'); await expect(page).toHaveURL(/conversation=/);
  let sends = 0; page.on('request', request => { if (request.method() === 'POST' && /\/api\/(?:ai-chat|orbit\/requests|orbit\/conversations\/[^/]+\/requests)$/.test(request.url())) sends++; });
  await page.getByRole('button', { name: '个人菜单', exact: true }).click(); await page.getByRole('menuitem', { name: '使用指南', exact: true }).or(page.getByRole('dialog', {name:'个人菜单',exact:true}).getByRole('button', { name: '使用指南', exact: true })).click();
  await page.getByRole('button', { name: '询问 AI：提醒与通知', exact: true }).click();
  await expect(input).toHaveValue(/^existing draft\n\nOrbit 的邮件/); expect(sends).toBe(0); await page.reload(); await expect(input).toHaveValue(/^existing draft\n\nOrbit 的邮件/); expect(sends).toBe(0);
});
test('report tabs retain ordinary mail drafts and clear the authorization code on tab exit', async ({ context, page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await login(context, 'preview-guards'); await page.goto(base + '/settings/reports');
  await page.getByRole('tab', { name: '接收与邮件', exact: true }).click();
  await page.getByRole('button', { name: /^邮箱账号/ }).click(); await page.getByLabel('QQ 邮箱账号', { exact: true }).fill('synthetic-draft@qq.com');
  await page.getByLabel('客户端授权码', { exact: true }).fill('synthetic-code-only');
  await page.getByRole('tab', { name: '个性化', exact: true }).click();
  await expect(page.getByRole('button',{name:'继续编辑'})).toBeFocused();
  await page.getByRole('button',{name:'放弃修改'}).click(); await page.getByRole('tab', { name: '接收与邮件', exact: true }).click();
  await expect(page.getByLabel('QQ 邮箱账号', { exact: true })).toHaveValue('synthetic-draft@qq.com');
  await expect(page.getByLabel('客户端授权码', { exact: true })).toHaveValue('');
  await diagnosticScreenshot(page, { path: test.info().outputPath('settings-reports-draft-1440-light.png'), fullPage: true });
});
test('a different account never inherits the previous Settings workspace drafts', async ({ context, page }) => {
  await login(context, 'preview-guards'); await page.goto(base + '/settings/account/profile'); await page.getByRole('button', { name: /^个人背景/ }).click();
  await page.getByRole('button', { name: '编辑职业背景', exact: true }).click();
  await page.getByRole('dialog').getByRole('textbox', { name:'职业背景' }).fill('account private draft');
  await page.getByRole('button', { name:'保存到草稿' }).click();
  const other = await context.newPage(); await other.goto(base + '/settings/account');
  const token = await fixtureToken(context, 'preview-settings@example.invalid');
  await other.evaluate(value => localStorage.setItem('aicalendar_token', value), token);
  await expect(page.getByLabel('职业背景', { exact: true })).toHaveText('未填写');
  await page.getByRole('navigation', { name: '设置分类' }).getByRole('link', { name: '账户与安全', exact: true }).click();
  const email = page.getByRole('region', { name: '账号信息' }).locator('summary');
  await expect(email).toHaveText('previe…@example.invalid');
  await expect(page.getByText('preview-settings@example.invalid', { exact: true })).toBeHidden();
  await email.click();
  await expect(page.getByText('preview-settings@example.invalid', { exact: true })).toBeVisible();
});
test('opening help before login resumes help after a real login', async ({ context, page }) => {
  const authPreview = 'http://127.0.0.1:4188';
  await context.route('**/*', route => new URL(route.request().url()).origin === authPreview ? route.continue() : route.abort());
  await page.goto(authPreview + '/help');
  await page.getByPlaceholder('请输入邮箱地址').fill('empty@example.invalid');
  await page.getByPlaceholder('请输入密码', { exact: true }).fill('OrbitPreview123!');
  const loginResponse = page.waitForResponse(response =>
    response.url() === authPreview + '/api/auth/login' && response.request().method() === 'POST');
  await page.locator('form').getByRole('button', { name: /^登\s*录$/ }).click();
  expect((await loginResponse).status()).toBe(200);
  await expect(page).toHaveURL(authPreview + '/help');
  await expect(page.getByRole('heading', { level: 1, name: 'Orbit 使用指南', exact: true })).toBeVisible();
});

test('Android advanced settings show extensions without the retired server selector', async ({ context, page }) => {
  await login(context);
  await context.addInitScript(() => { window.OrbitNative = { postMessage() {} }; });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(base + '/settings/advanced');
  await expect(page.getByRole('link', { name: '打开邮箱导入' })).toBeVisible();
  await expect(page.getByText('服务器设置', { exact: true })).toHaveCount(0);
  await expect(page.getByText('选择服务器', { exact: true })).toHaveCount(0);
});

test('desktop popup retries a failed acknowledgment without replaying the notification', async ({ context, page }) => {
  await login(context);
  await context.addInitScript(() => {
    class MockNotification {
      static permission = 'granted';
      constructor(title: string) { document.documentElement.setAttribute('data-test-popup', (document.documentElement.getAttribute('data-test-popup') || '') + title); }
    }
    Object.defineProperty(window, 'Notification', { value: MockNotification });
  });
  let acknowledged = 0;
  await page.route('**/api/notifications?popup=1', route => route.fulfill({
    json: { popups: acknowledged < 2 ? [{ id: 'fixture-popup', title: '新提醒', body: '示例' }] : [] },
  }));
  await page.route('**/api/notifications/fixture-popup/read', route => route.fulfill({ status: ++acknowledged === 1 ? 503 : 200, json: {} }));
  await page.goto(base + '/today');
  await expect.poll(() => acknowledged).toBe(1);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect.poll(() => acknowledged).toBe(2);
  await expect(page.locator('html')).toHaveAttribute('data-test-popup', '新提醒');
});

test('integrations guide uses collapsed accordions, icon-only copy isolation and toggle-all without question icons', async ({ context, page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await login(context);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text: string) => { (window as any).__copiedText = text; } },
    });
  });
  await page.goto(base + '/settings/integrations');
  const guide = page.locator('#settings-guides');
  await expect(guide.getByRole('heading', { name: '接入与联动指南', exact: true })).toBeVisible();
  await expect(guide.locator('.oui-badge--mono')).toBeHidden();
  await expect(guide.getByRole('button', {name: '复制全部规则'})).toHaveCount(0);
  await guide.getByRole('button', {name: /^指南工具/}).click();
  await expect(guide.locator('.oui-badge--mono')).toBeVisible();
  await expect(guide.locator('.oui-badge--mono')).toContainText('ai-linkage-');
  await expect(guide.locator('.oui-help-trigger')).toHaveCount(0);

  const triggers = guide.locator('.oui-accordion-trigger');
  const count = await triggers.count();
  expect(count).toBeGreaterThanOrEqual(21);
  for (let i = 0; i < count; i++) {
    await expect(triggers.nth(i)).toHaveAttribute('aria-expanded', 'false');
  }

  // Clicking row quick-copy must not expand the accordion and must show copied state + toast.
  const copyFirst = guide.getByRole('button', { name: '复制 CodeBuddy API Key 与 Base URL 配置', exact: true });
  await page.getByRole('button', { name: /^外部服务接入/ }).click(); await copyFirst.click();
  await expect(copyFirst).toHaveAttribute('data-copied', 'true');
  await expect(triggers.first()).toHaveAttribute('aria-expanded', 'false');
  expect(await page.evaluate(() => (window as any).__copiedText)).toContain('CodeBuddy API Key 与 Base URL');

  // Keyboard toggle expands the first item and reveals structured details.
  await triggers.first().focus();
  await page.keyboard.press('Enter');
  await expect(triggers.first()).toHaveAttribute('aria-expanded', 'true');
  await expect(guide.locator('.oui-accordion-item').first()).toContainText('权限边界');

  // Toggle all expands and collapses all items cleanly.
  const toggleAll = guide.getByRole('button', { name: '全部展开', exact: true });
  await toggleAll.click();
  for (let i = 0; i < count; i++) {
    await expect(triggers.nth(i)).toHaveAttribute('aria-expanded', 'true');
  }
  await guide.getByRole('button', { name: '全部收起', exact: true }).click();
  for (let i = 0; i < count; i++) {
    await expect(triggers.nth(i)).toHaveAttribute('aria-expanded', 'false');
  }

  // Copy all rules preserves the original concatenation logic.
  const copyAll = guide.locator('.oui-copy-action');
  await expect(copyAll).toHaveText('复制全部规则');
  await copyAll.click();
  await expect(copyAll).toHaveAttribute('data-copied', 'true');
  await expect(copyAll).toHaveText('已复制');
  expect(await page.evaluate(() => (window as any).__copiedText)).toContain('长期记忆的实际边界：');
});

test('statistics auto-save persists both choices and never submits a failed draft implicitly', async ({page, context}) => {
  await login(context);
  let saved = {taskType: 'all', reportSource: 'all'};
  let writes = 0;
  await page.route('**/api/orbit/preferences', route => {
    if (route.request().method() === 'PATCH') {
      if (++writes === 3) return route.fulfill({status: 503, json: {error: '合成保存失败'}});
      saved = route.request().postDataJSON().statisticsFilters;
    }
    return route.fulfill({json: {statisticsFilters: saved}});
  });
  await page.goto(base + '/settings/statistics');
  const task = page.getByRole('button', {name: /^事项类型/});
  const source = page.getByRole('button', {name: /^日报来源/});
  const choose = (name: string) => page.getByRole('button', {name, exact: true}).click();
  await task.press('Enter');
  await choose('待办');
  await expect(task).toHaveAttribute('aria-expanded', 'false');
  await source.click();
  await choose('Cloud');
  await expect(source).toHaveAttribute('aria-expanded', 'false');
  expect(saved).toEqual({taskType: 'todo', reportSource: 'cloud'});
  await page.reload();
  await expect(task).toContainText('待办');
  await expect(source).toContainText('Cloud');
  await task.click();
  await choose('日程');
  await expect(page.getByRole('alert')).toContainText('合成保存失败');
  await source.click();
  await choose('Local');
  await expect(source).toContainText('Local');
  await choose('取消');
  await expect(task).toContainText('待办');
  await expect(source).toContainText('Cloud');
  expect(writes).toBe(3);
});

test('returning during the initial mail read unlocks the editor without replacing later drafts', async ({context, page}) => {
  await login(context, 'preview-guards');
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  let reads = 0;
  await page.route('**/api/user-mail-account', async route => {
    if (++reads === 1) await pending;
    await route.fulfill({json: {account: {configured: true, enabled: true, username: 'fixture@example.invalid'}}});
  });
  const tab = (name: string) => page.getByRole('tab', {name, exact: true}).click();
  await page.goto(base + '/settings/reports/delivery');
  await expect.poll(() => reads).toBe(1);
  await tab('个性化');
  release();
  await tab('接收与邮件');
  await page.getByRole('button', {name: /^邮箱账号/}).click();
  const email = page.getByLabel('QQ 邮箱账号', {exact: true});
  const code = page.getByLabel('客户端授权码', {exact: true});
  const toggle = page.getByRole('switch', {name: '启用日报读取'});
  await expect(email).toHaveValue('fixture@example.invalid');
  await expect.poll(() => reads).toBe(2);
  await email.fill('edited@example.invalid');
  await code.fill('fixture-only');
  await toggle.click();
  await tab('个性化');
  await expect(page.getByRole('button', { name: '继续编辑' })).toBeFocused();
  await page.getByRole('button', { name: '放弃修改' }).click();
  await tab('接收与邮件');
  await expect(email).toHaveValue('edited@example.invalid');
  await expect(code).toHaveValue('');
  await expect(toggle).not.toBeChecked();
  expect(reads).toBe(2);
});

test('an unavailable model catalogue in Settings keeps the route error and recovers without a write', async ({ context, page }) => {
  await login(context);
  let recover = false;
  const writes: string[] = [];
  page.on('request', request => {
    if (request.method() !== 'GET' && /\/api\/orbit\/(preferences|ai-routing)$/.test(request.url())) writes.push(request.method());
  });
  await page.route(base + '/api/orbit/ai-connections', route => recover
    ? route.fulfill({ json: { connections: [], providers: [] } })
    : route.fulfill({ status: 405, json: { error: '旧版服务' } }));
  await page.route(base + '/api/orbit/ai-routing', route => recover
    ? route.fulfill({ json: { configured: false, default: null, overrides: {} } })
    : route.fulfill({ status: 401, json: { error: '请核实模型访问权限。' } }));
  await page.goto(base + '/settings/ai');
  const row = page.getByRole('button', { name: /^默认模型/ });
  await expect(row).toContainText('请核实模型访问权限。');
  await row.click();
  const picker = page.getByRole('dialog', { name: '选择默认模型' });
  await expect(picker.getByRole('alert')).toContainText('请核实模型访问权限。');
  recover = true;
  await picker.getByRole('button', { name: '重试读取' }).click();
  await expect(picker.getByRole('alert')).toHaveCount(0);
  await expect(picker.getByRole('button', { name: '刷新模型目录' })).toBeEnabled();
  expect(writes).toEqual([]);
  expect(await page.evaluate(() => !!localStorage.getItem('aicalendar_token'))).toBe(true);
});

test('feature routing keeps the picker open if a 200 reply changed a different choice', async ({ context, page }) => {
  await login(context);
  await page.setViewportSize({ width: 390, height: 844 });
  const earlier = { connectionId: 'workbuddy', modelId: 'original' };
  const target = { connectionId: 'workbuddy', modelId: 'alternative' };
  const snapshot = { configured: true, default: null, overrides: { home: earlier }, revision: 'snapshot-1' };
  const requests: unknown[] = [];
  await page.route(base + '/api/orbit/ai-connections', route => route.fulfill({ json: { providers: [], connections: [{
    id: 'workbuddy', providerType: 'workbuddy', name: 'WorkBuddy', builtin: true, enabled: true, connected: true,
    baseUrl: '', configuredModels: [], modelCount: 1, defaultModel: 'alternative',
  }] } }));
  await page.route(base + '/api/orbit/ai-connections/workbuddy/models', route =>
    route.fulfill({ json: { models: [{ id: 'alternative', name: '合成备选' }] } }));
  await page.route(base + '/api/orbit/ai-routing', route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: snapshot });
    requests.push(route.request().postDataJSON());
    return route.fulfill({ json: { default: null, overrides: { ai_import: target } } });
  });
  await page.goto(base + '/settings/ai');
  await page.getByRole('button', { name: '功能模型路由' }).click();
  const row = page.locator('.settings-route-fields').getByRole('button', { name: /^AI 导入/ });
  await row.click();
  const picker = page.getByRole('dialog', { name: 'AI 导入 · 选择模型' });
  await picker.getByRole('button', { name: '合成备选' }).click();
  await expect(picker.getByRole('alert')).toContainText('核对', { timeout: 3500 });
  await expect(picker.getByRole('button', { name: '跟随全局默认' })).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await expect(row).toContainText('跟随默认');
  await expect(page.getByText('AI 导入的模型路由已保存。')).toHaveCount(0);
  expect(requests).toEqual([{ default: null, overrides: { home: earlier, ai_import: target }, expectedRevision: 'snapshot-1' }]);
});

test('home switches reject a 200 reply that silently dropped the existing selection', async ({ context, page }) => {
  await login(context);
  const current = { enabled: false, useContext: false, selection: { provider: 'workbuddy', models: { workbuddy: 'saved' } } };
  const writes: unknown[] = [];
  await page.route(base + '/api/home/preferences', route => {
    if (route.request().method() === 'GET') {
      return route.fulfill({ json: current, headers: { 'X-Orbit-Home-Revision': 'home-v1' } });
    }
    writes.push(route.request().postDataJSON());
    return route.fulfill({ json: { enabled: true, useContext: false, selection: null } });
  });
  await page.goto(base + '/settings/ai');
  const toggle = page.getByRole('switch', { name: '开启首页智能推荐' });
  await toggle.click();
  await expect(page.getByRole('alert').filter({ hasText: '首页推荐设置' })).toContainText('核对', { timeout: 3500 });
  await expect(toggle).not.toBeChecked();
  await expect(page.getByText('首页推荐设置已保存')).toHaveCount(0);
  expect(writes).toEqual([{ ...current, enabled: true, expectedRevision: 'home-v1' }]);
});

test('capability probes require an explicit verification before showing success', async ({ context, page }) => {
  await login(context);
  await page.setViewportSize({ width: 320, height: 740 });
  const attempts: unknown[] = [];
  await page.route(base + '/api/models', route => route.fulfill({ json: { models: [{ id: 'synthetic' }] } }));
  await page.route(base + '/api/orbit/providers/probe', route => {
    attempts.push(route.request().postDataJSON());
    return route.fulfill({ json: { verified: attempts.length === 2 } });
  });
  await page.goto(base + '/settings/ai');
  await page.getByRole('button', { name: /^模型能力测试/ }).click();
  await page.getByRole('combobox', { name: '测试服务' }).click();
  await page.getByRole('option', { name: /^WorkBuddy/ }).click();
  const probe = page.getByRole('button', { name: '测试图片', exact: true });
  await probe.click();
  await expect(page.getByText('测试未通过，可以换个模型再试。')).toBeVisible({ timeout: 3500 });
  await expect(page.getByText('已确认支持图片。')).toHaveCount(0);
  const body = { connectionId: 'workbuddy', model: 'synthetic', capability: 'images' };
  expect(attempts).toEqual([body]);
  await probe.click();
  await expect(page.getByText('已确认支持图片。')).toBeVisible();
  expect(attempts).toEqual([body, body]);
});

test('home routing failures do not offer the legacy model picker or request an old catalogue', async ({ context, page }) => {
  await login(context);
  let fail = true;
  let reads = 0;
  await page.route(base + '/api/orbit/ai-routing', route => fail
    ? route.fulfill({ status: 503, json: { error: '合成路由故障' } })
    : route.fulfill({ json: { default: null, overrides: {}, revision: 'new', configured: true } }));
  await page.route(base + '/api/home/preferences', route =>
    route.fulfill({ json: { enabled: true, useContext: false, selection: { provider: 'gemini', models: { gemini: 'model' } } } }));
  await page.route(base + '/api/orbit/byok/gemini/models', route => {
    reads++;
    return route.fulfill({ json: { models: [{ id: 'model' }] } });
  });
  await page.goto(base + '/settings/ai');
  const row = page.getByRole('button', { name: /^首页推荐模型/ });
  await expect(row).toContainText('读取失败', { timeout: 3500 });
  await row.click();
  await expect(page.getByRole('combobox', { name: '首页模型服务' })).toHaveCount(0);
  fail = false;
  await page.getByRole('button', { name: '重试读取首页模型路由' }).click();
  await expect(row).toContainText('按功能路由');
  await expect(page.getByText(/首页使用全局默认模型/)).toBeVisible();
  expect(reads).toBe(0);
});

test('a replacement connection cannot inherit the in-flight probe of the same legacy service', async ({ context, page }) => {
  await login(context);
  let replaced = false;
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const seen: string[] = [];
  await page.route(base + '/api/orbit/ai-connections', route => route.fulfill({ json: { providers: [], connections: [{
    id: replaced ? 'second' : 'first', name: replaced ? '更新连接' : '原始连接', legacySlot: 'gemini',
    providerType: 'gemini', enabled: true, connected: true, builtin: false, configuredModels: [],
    baseUrl: '', defaultModel: '', modelCount: 0,
  }] } }));
  await page.route(base + '/api/orbit/byok/gemini/models', route => route.fulfill({ json: { models: [{ id: 'test-model' }] } }));
  await page.route(base + '/api/orbit/providers/probe', async route => {
    seen.push(route.request().postDataJSON().connectionId);
    await waiting;
    await route.fulfill({ json: { verified: true } });
  });
  await page.goto(base + '/settings/ai');
  await page.getByRole('button', { name: /^模型能力测试/ }).click();
  const service = page.getByRole('combobox', { name: '测试服务' });
  const probe = page.getByRole('button', { name: '测试工具', exact: true });
  await service.click();
  await page.getByRole('option', { name: /^原始连接/ }).click();
  try {
    await Promise.all([
      page.waitForRequest(req => req.url() === base + '/api/orbit/providers/probe' && req.method() === 'POST'),
      probe.click(),
    ]);
    replaced = true;
    const listed = page.waitForResponse(res => res.url() === base + '/api/orbit/ai-connections');
    await page.evaluate(() => window.dispatchEvent(new Event('orbit:provider-update')));
    await listed;
  } finally { release(); }
  await expect(service).toBeEnabled();
  await expect(probe).toBeDisabled({ timeout: 3500 });
  await expect(page.getByText('已确认支持工具。')).toHaveCount(0);
  await service.click();
  await page.getByRole('option', { name: /^更新连接/ }).click();
  await expect(probe).toBeEnabled();
  expect(seen).toEqual(['first']);
});

for (const upgraded of [true, false]) {
  test('a legacy default picker checks for ' + (upgraded ? 'an upgraded route' : 'a newer remembered model') + ' before saving',
    async ({ context, page }) => {
      await login(context);
      const writes: unknown[] = [];
      let changed = false;
      const connection = { id: 'workbuddy', providerType: 'workbuddy', builtin: true, connected: true, enabled: true,
        name: 'WorkBuddy', modelCount: 2, configuredModels: [], baseUrl: '', defaultModel: 'initial' };
      const models = [{ id: 'initial' }, { id: 'alternate' }];
      const choice = { connectionId: 'workbuddy', modelId: 'initial' };
      await page.route(base + '/api/orbit/ai-routing', route => {
        if (route.request().method() !== 'GET') writes.push('routing');
        return upgraded && changed
          ? route.fulfill({ json: { default: choice, overrides: {}, configured: true, revision: 'installed' } })
          : route.fulfill({ status: 404, json: { error: '旧版服务' } });
      });
      await page.route(base + '/api/orbit/ai-connections', route => upgraded && changed
        ? route.fulfill({ json: { connections: [connection] } })
        : route.fulfill({ status: 404, json: { error: '旧版服务' } }));
      await page.route(base + '/api/orbit/providers', route =>
        route.fulfill({ json: { providers: [{ id: 'workbuddy', connected: true }] } }));
      await page.route(base + '/api/orbit/preferences', route => {
        if (route.request().method() === 'GET') {
          return route.fulfill({ json: { aiSelection: {
            provider: 'workbuddy', models: { workbuddy: 'initial', gemini: changed ? 'recent' : 'older' },
          } } });
        }
        writes.push(route.request().postDataJSON());
        return route.fulfill({ json: { success: true } });
      });
      await page.route(base + '/api/models*', route => route.fulfill({ json: { models } }));
      await page.goto(base + '/settings/ai');
      const row = page.getByRole('button', { name: /^默认模型/ });
      await expect(row).toContainText('initial');
      await row.click();
      const picker = page.getByRole('dialog', { name: '选择默认模型' });
      const alternate = picker.getByRole('button', { name: 'alternate', exact: true });
      await expect(alternate).toBeVisible();
      changed = true;
      await alternate.click();
      if (upgraded) {
        await expect(picker.getByRole('alert')).toContainText('重新读取', { timeout: 3500 });
        await picker.getByRole('button', { name: '重试读取' }).click();
        await expect(picker.getByRole('button', { name: 'initial', exact: true })).toHaveAttribute('aria-pressed', 'true');
        expect(writes).toEqual([]);
      } else {
        await expect(picker).toHaveCount(0);
        await expect(row).toContainText('alternate');
        expect(writes).toEqual([{ aiSelection: { provider: 'workbuddy', models: { workbuddy: 'alternate', gemini: 'recent' } } }]);
      }
    });
}

test('a failed collapsed routing prefetch remains actionable after expansion', async ({context, page}) => {
  await login(context);
  let fail = true;
  await page.route('**/api/orbit/ai-routing', route => fail
    ? route.fulfill({status: 503, json: {error: '合成路由读取失败'}})
    : route.continue());
  await page.goto(base + '/settings/ai');
  const row = page.getByRole('button', {name: '功能模型路由', exact: true});
  await expect(row).toContainText('读取失败');
  await row.click();
  const error = page.getByRole('alert').filter({hasText: '合成路由读取失败'});
  await expect(error).toBeVisible();
  const connection = page.getByRole('button', {name: /^AI 导入/});
  await expect(connection).toBeDisabled();
  await row.click();
  await row.press('Enter');
  fail = false;
  await error.getByRole('button', {name: '重试读取'}).click();
  await expect(connection).toBeEnabled();
  await expect(error).toHaveCount(0);
});

for (const width of [320, 768]) test(`focused profile draft remains visible after viewport shrinks at ${width}`, async ({page, context}) => {
  await login(context, 'preview-guards');
  await page.setViewportSize({width, height: 844});
  await page.goto(base + '/settings/account/profile');
  await page.getByRole('button', {name: /^个人背景/}).click();
  await page.getByRole('button', { name: '编辑职业背景', exact: true }).click();
  const field = page.getByRole('dialog').getByRole('textbox', { name:'职业背景' });
  const initial = await field.inputValue();
  const long = '无空格长文本'.repeat(75);
  await field.fill(long);
  await page.setViewportSize({width, height: 302});
  await expect(field).toBeFocused();
  await expect.poll(async () => {
    const rect = await field.boundingBox();
    return !!rect && rect.y >= 56 && rect.y + rect.height <= 302;
  }).toBe(true);
  await expect(field).toHaveValue(long);
  await page.getByRole('button', {name: '取消', exact: true}).click();
  await expect(field).toHaveCount(0);
  await page.getByRole('button', { name: '编辑职业背景', exact: true }).click();
  await expect(field).toHaveValue(initial);
});

for (const width of [320, 390]) test(`mail read failure is distinct from unconfigured and retry is explicit at ${width}`, async ({page, context}) => {
  await login(context);
  await page.setViewportSize({width, height: 800});
  let reads = 0;
  await page.route('**/api/user-mail-account', route => ++reads === 1
    ? route.fulfill({status: 429, json: {error: '请求过于频繁'}})
    : route.fulfill({json: {account: {configured: false, encryptionConfigured: true}}}));
  await page.goto(base + '/settings/reports/delivery');
  const mail = page.locator('#settings-mail');
  const row = mail.getByRole('button', {name: /^邮箱账号/});
  await expect(row).toContainText('读取失败');
  await row.click();
  await expect(mail).not.toContainText('未配置');
  await expect(mail.getByLabel('QQ 邮箱账号', {exact: true})).toBeDisabled();
  const alert = mail.getByRole('alert');
  await expect(alert).toContainText('请求频繁');
  const retry = alert.getByRole('button', {name: '重试邮箱设置'});
  const bounds = await alert.boundingBox();
  const button = await retry.boundingBox();
  expect(button!.width).toBeLessThan(bounds!.width / 2);
  expect(button!.x).toBeGreaterThan(bounds!.x + bounds!.width / 2);
  expect(reads).toBe(1);
  await retry.press('Enter');
  await expect(row).toContainText('未配置');
  await expect(alert).toHaveCount(0);
  await page.getByRole('tab', {name:'个性化'}).click();
  await page.getByRole('tab', {name:'接收与邮件'}).click();
  await expect(row).toContainText('未配置');
  expect(reads).toBe(2);
});

test('mail account without server encryption explicitly blocks saving', async ({page, context}) => {
  await login(context);
  let writes = 0;
  await page.route('**/api/user-mail-account', route => {
    if (route.request().method() !== 'GET') writes++;
    return route.fulfill({json: {account: {configured: false, encryptionConfigured: false}}});
  });
  await page.goto(base + '/settings/reports/delivery');
  const mail = page.locator('#settings-mail');
  await mail.getByRole('button', {name: /^邮箱账号/}).click();
  await expect(mail.getByRole('alert')).toContainText('服务器尚未配置邮箱凭据加密密钥');
  await mail.getByLabel('QQ 邮箱账号', {exact: true}).fill('synthetic@example.invalid');
  await mail.getByLabel('客户端授权码', {exact: true}).fill('synthetic-only');
  await expect(mail.getByRole('button', {name: '保存邮箱配置'})).toBeDisabled();
  expect(writes).toBe(0);
});

test('long capability catalogues filter on model IDs without running a probe', async ({ context, page }) => {
  await login(context);
  await page.setViewportSize({width: 320, height: 680});
  await page.route('**/api/orbit/ai-connections', route => route.fulfill({json: {
    providers: [], connections: [{id:'fixture-gemini', providerType:'gemini', legacySlot:'gemini',
      enabled:true, connected:true, builtin:false, name:'Google Gemini', configuredModels:[]}],
  }}));
  await page.route('**/api/orbit/byok/gemini/models', route => route.fulfill({json: {
    models: Array.from({length:12}, (_, i) => ({id:'sample-' + i, name:'合成模型 ' + i})),
  }}));
  await page.goto(base + '/settings/ai');
  await page.getByRole('button', { name: /^模型能力测试/ }).click();
  await page.getByRole('combobox', { name: '测试服务' }).click();
  await page.getByRole('option', { name: /^Google Gemini/ }).click();
  const trigger = page.getByRole('button', { name: /^测试模型/ });
  await trigger.click();
  const picker = page.getByRole('dialog', { name: '选择测试模型' });
  await picker.getByRole('searchbox').fill('sample-11');
  await expect(picker.getByRole('button', { name: /^合成模型/ })).toHaveCount(1);
  await picker.getByRole('button', {name:'合成模型 11'}).click();
  await expect(trigger).toContainText('合成模型 11');
});

test('reselecting the same pricing connection preserves unsaved model and rates', async ({ context, page }) => {
  await login(context);
  await page.route('**/api/orbit/ai-pricing', route => route.fulfill({json: {
    usdToCnyRate: 7, overrides: [], catalog: {asOf:'2026-01-01'},
    connections: Array.from({length:10}, (_, i) => ({
      id:'local-' + i, providerType:'gemini', name:'合成连接 ' + i, connected:true, defaultModel:'example',
    })),
  }}));
  await page.goto(base + '/settings/ai');
  await page.getByRole('button', { name: /^价格与汇率/ }).click();
  await page.getByRole('button', { name: '配置模型价格' }).click();
  const form = page.getByRole('form', { name:'模型定价' });
  const model = form.getByLabel('模型 ID');
  await model.fill('not-saved');
  await form.getByRole('combobox', { name: '定价方式' }).click();
  await page.getByRole('option', { name:'自定义单价' }).click();
  const rate = form.getByRole('spinbutton', { name:'输入单价', exact:true });
  await rate.fill('3.8');
  await form.getByRole('button', {name:/^定价连接/}).click();
  await page.getByRole('dialog').getByRole('button', {name:/^合成连接 0/}).click();
  await expect(model).toHaveValue('not-saved');
  await expect(rate).toHaveValue('3.8');
});

test('career summary edits multiline drafts, cancels locally and accepts an empty value', async ({ context, page }) => {
  await login(context, 'preview-guards');
  await page.goto(base + '/settings/account/profile');
  await page.getByRole('button', {name:/^个人背景/}).click();
  const edit = page.getByRole('button', {name:'编辑职业背景'});
  const field = page.getByRole('textbox', {name:'职业背景', exact:true});
  await expect(field).toHaveCount(0);
  const multi = '第一段\n第二段\n第三段';
  for (const [value, save] of [[multi, true], ['discard', false], ['', true]] as const) {
    await edit.click();
    if (value !== multi) await expect(field).toHaveValue(multi);
    await field.fill(value);
    await page.getByRole('dialog').getByRole('button', {name:save ? '保存到草稿' : '取消', exact:true}).click();
    await expect(field).toHaveCount(0);
    await expect(page.getByLabel('职业背景', {exact:true})).toHaveText(value ? multi : '未填写');
  }
});

test('external tool disclosure keeps delivery header and row aligned across the scroll threshold', async ({page, context}) => {
  await login(context);
  await page.setViewportSize({width:1024, height:1400});
  await page.goto(base + '/settings/reports/delivery');
  const row = page.getByRole('button',{name:/^外部工具授权/});
  await row.waitFor();
  await page.evaluate(() => document.fonts.ready);
  await expect(page.locator('#settings-mail')).toBeVisible();
  const layout = page.locator('.settings-workspace-layout');
  await page.setViewportSize({width:1024, height:Math.ceil((await layout.boundingBox())!.height)+50});
  const coords = async () => Promise.all([page.locator('h1'), page.locator('#orbit-settings-search'), row, layout].map(async node => {
    const {x,y,width} = (await node.boundingBox())!;
    return {x,y,width};
  }));
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollHeight <= innerHeight)).toBe(true);
  const initial = await coords();
  await row.click();
  await expect(row).toHaveAttribute('aria-expanded','true');
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollHeight > innerHeight)).toBe(true);
  await expect.poll(coords).toEqual(initial);
  await row.click();
  await expect.poll(coords).toEqual(initial);
});

test('delivery gutter is released for personalization and other cached settings routes', async ({page, context}) => {
  await login(context);
  await page.setViewportSize({width:1440, height:900});
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.goto(base + '/settings/library');
  const layout = page.locator('.settings-workspace-layout');
  const root = page.locator('html');
  const delivery = page.locator('#setting-daily-report-16vp9eg');
  const navigate = (name:string) => page.getByRole('navigation', {name:'设置分类'})
    .getByRole('link', {name, exact:true}).click();
  const geometry = () => layout.evaluate(el => {
    const {left, right} = el.getBoundingClientRect();
    return {left, right, gutter:getComputedStyle(document.documentElement).scrollbarGutter};
  });
  await expect(page.getByRole('heading', {name:'知识库', level:1})).toBeVisible();
  const direct = await geometry();
  await navigate('日报');
  await page.getByRole('tab', {name:'接收与邮件'}).click();
  await expect(root).toHaveCSS('scrollbar-gutter','stable');
  await page.getByRole('button', {name:/^外部工具授权/}).click();
  await page.getByRole('tab', {name:'个性化'}).click();
  await expect(delivery).toBeHidden();
  await expect.poll(geometry).toEqual(direct);
  await page.getByRole('tab', {name:'接收与邮件'}).click();
  await expect(root).toHaveCSS('scrollbar-gutter','stable');
  await expect(page.getByRole('button', {name:/^外部工具授权/})).toHaveAttribute('aria-expanded','true');
  for (const title of ['知识库','数据与备份','高级']) {
    await navigate(title);
    await expect(page.getByRole('heading', {name:title, level:1, exact:true})).toBeVisible();
    await expect(delivery).toHaveCount(1);
    await expect(delivery).toBeHidden();
    await expect.poll(geometry).toEqual(direct);
  }
});

test('browser observations retry only missing evidence and preserve the difference between show and click', async ({ context, page }) => {
  await login(context);
  await page.addInitScript(() => {
    class ObservedNotification {
      static permission = 'granted';
      constructor() {
        const root = document.documentElement;
        root.dataset.popupCount = String(Number(root.dataset.popupCount || 0) + 1);
        Object.assign(window, { observedPopup: this });
      }
      close() { document.documentElement.dataset.popupClosed = 'yes'; }
    }
    Object.defineProperty(window, 'Notification', { value: ObservedNotification });
  });
  const seen: { event: string; revision?: string; observationId?: string }[] = [];
  const revision = 'a'.repeat(64);
  const observationId = '00000000-0000-4000-8000-000000000001';
  let offered = true;
  await page.route('**/api/notifications?popup=1', route => route.fulfill({ json: {
    popups: offered ? [{ id: 'fresh', userId: 'preview-settings', title: '示例', body: '提示', browserRevision: revision }] : [],
  } }));
  await page.route('**/api/notifications/fresh/browser', route => {
    const data = route.request().postDataJSON();
    seen.push(data);
    offered = false;
    if (data.event === 'issued' && seen.length === 2) return route.fulfill({ status: 503, json: {} });
    return route.fulfill({ json: data.event === 'received' ? { observationId, validForMs: 60_000 } : { recorded: true } });
  });
  const firstAttempt = page.waitForResponse(r => r.url().endsWith('/fresh/browser') && r.status() === 503);
  await page.goto(base + '/today');
  await (await firstAttempt).finished();
  await expect(page.locator('html')).toHaveAttribute('data-popup-count', '1');
  expect(seen).toEqual([{ event: 'received', revision }, { event: 'issued', observationId }]);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect.poll(() => seen.length).toBe(3);
  expect(seen[2]).toEqual({ event: 'issued', observationId });
  await page.evaluate(() => (window as any).observedPopup.onshow());
  await expect.poll(() => seen.map(r => r.event)).toEqual(['received', 'issued', 'issued', 'displayed']);
  await page.evaluate(() => (window as any).observedPopup.onclick());
  await expect.poll(() => seen.at(-1)).toEqual({ event: 'viewed', observationId });
  await expect(page.locator('html')).toHaveAttribute('data-popup-count', '1');
  await page.evaluate(() => {
    localStorage.removeItem('aicalendar_token');
    window.dispatchEvent(new StorageEvent('storage', { key: 'aicalendar_token' }));
    (window as any).observedPopup.onclick();
  });
  await expect(page.locator('html')).toHaveAttribute('data-popup-closed', 'yes');
  expect(seen).toHaveLength(5);
});

test('desktop suppresses stale offers and makes no display claim when the constructor fails', async ({ context, page }) => {
  await login(context);
  await page.addInitScript(() => {
    Object.defineProperty(window, 'Notification', { value: class {
      static permission = 'granted';
      constructor(title: string) {
        const root = document.documentElement;
        root.dataset.popupTried = (root.dataset.popupTried || '') + title;
        throw new Error('notification unavailable');
      }
    } });
  });
  const offered = ['wrong', 'expired', 'valid'].map(id => ({
    id, title: id, body: '示例', userId: id === 'wrong' ? 'someone-else' : 'preview-settings', browserRevision: 'a'.repeat(64),
  }));
  const seen: string[] = [];
  await page.route('**/api/notifications?popup=1', route => route.fulfill({ json: { popups: offered } }));
  await page.route('**/api/notifications/*/browser', route => {
    const id = new URL(route.request().url()).pathname.split('/').at(-2);
    seen.push(id + '/' + route.request().postDataJSON().event);
    return route.fulfill({ status: id === 'valid' ? 200 : 409, json: { observationId: '00000000-0000-4000-8000-000000000002', validForMs: 60_000 } });
  });
  await page.goto(base + '/today');
  await expect.poll(() => seen).toEqual(['expired/received', 'valid/received', 'valid/error']);
  await expect(page.locator('html')).toHaveAttribute('data-popup-tried', 'valid');
});

test('desktop suppresses a delayed or unbounded grant before constructing a popup', async ({ context, page }) => {
  await login(context);
  await page.clock.install();
  await page.addInitScript(() => {
    Object.defineProperty(window, 'Notification', { value: class {
      static permission = 'granted';
      constructor(title: string) {
        const root = document.documentElement;
        root.dataset.popupTitles = (root.dataset.popupTitles || '') + title;
      }
    } });
  });
  const offered = ['late', 'missing', 'fresh'].map(id => ({
    id, title: id, body: '示例', userId: 'preview-settings', browserRevision: 'a'.repeat(64),
  }));
  const seen: string[] = [];
  await page.route('**/api/notifications?popup=1', route => route.fulfill({ json: { popups: offered } }));
  await page.route('**/api/notifications/*/browser', async route => {
    const id = new URL(route.request().url()).pathname.split('/').at(-2);
    const event = route.request().postDataJSON().event;
    seen.push(id + '/' + event);
    if (event !== 'received') return route.fulfill({ json: { recorded: true } });
    if (id === 'late') await page.clock.fastForward(2_000);
    const validForMs = id === 'late' ? 1_000 : id === 'fresh' ? 60_000 : undefined;
    return route.fulfill({ json: { observationId: '00000000-0000-4000-8000-000000000003', validForMs } });
  });
  await page.goto(base + '/today');
  await expect.poll(() => seen.at(-1)).toBe('fresh/issued');
  expect(seen).toEqual(['late/received', 'missing/received', 'fresh/received', 'fresh/issued']);
  await expect(page.locator('html')).toHaveAttribute('data-popup-titles', 'fresh');
});

for (const width of [390, 1280]) test('API connection return guards real edits only at ' + width, async ({ context, page }) => {
  await login(context, 'preview-guards');
  await page.setViewportSize({ width, height: 844 });
  const native: string[] = [];
  page.on('dialog', d => { native.push(d.type()); void d.dismiss(); });
  for (const value of ['', '草稿']) {
    await page.goto(base + '/settings/ai');
    await page.getByRole('button',{name:/^其他 API 连接/}).click();
    await page.getByRole('button',{name:'新增 API 连接'}).click();
    const name = page.locator('#ai-connection-name');
    await name.fill('修改');
    await name.fill(value);
    if (width < 768) await page.getByRole('link',{name:'返回设置',exact:true}).click();
    const leave = page.getByRole('link',{name:'返回主应用',exact:true});
    await leave.click();
    if (value) {
      const safe = page.getByRole('button',{name:'继续编辑'});
      await expect(safe).toBeFocused();
      await safe.click();
      if (width < 768) await page.getByRole('navigation',{name:'设置入口'}).getByRole('link',{name:'AI 与模型',exact:true}).click();
      await expect(name).toHaveValue(value);
      if (width < 768) await page.getByRole('link',{name:'返回设置',exact:true}).click();
      await leave.click();
      await page.getByRole('button',{name:'放弃修改'}).click();
    }
    await expect(page).toHaveURL(base + '/');
    expect(native).toEqual([]);
  }
});

test('API connection browser back immediately after credential entry protects the field and replays one step', async ({context, page}) => {
  await login(context, 'preview-guards');
  await page.setViewportSize({width:390,height:844});
  await page.goto(base + '/settings');
  await page.getByRole('link', { name: 'AI 与模型', exact: true }).click();
  await page.getByRole('button', { name: /^其他 API 连接/ }).click();
  await page.getByRole('button', { name: '新增 API 连接' }).click();
  const name = page.locator('#ai-connection-name');
  const key = page.locator('#ai-connection-key');
  await name.fill('示例');
  await key.fill('synthetic-input');
  await page.goBack();
  await page.getByRole('button', { name: '继续编辑' }).click();
  await expect(key).toHaveValue('synthetic-input');
  await page.goBack();
  await page.getByRole('button', { name: '放弃修改' }).click();
  await expect(page).toHaveURL(base + '/settings');
  await page.goForward();
  await expect(key).toHaveValue('');
  await expect(name).toHaveValue('示例');
});

for (const status of [503, 200]) test('the home picker rechecks routes before reopening its catalogue after navigation ' + status,
  async ({ context, page }) => {
    await login(context);
    const reads: string[] = [];
    let returning = false;
    await page.route(base + '/api/orbit/ai-connections', route => route.fulfill({ json: { connections: [] } }));
    await page.route(base + '/api/orbit/ai-routing', route => {
      if (returning && status === 503) return route.fulfill({ status, json: { error: '合成路由故障' } });
      return route.fulfill({ json: { default: null, overrides: {}, revision: 'current', configured: returning } });
    });
    await page.route(base + '/api/home/preferences', route =>
      route.fulfill({ json: { enabled: true, useContext: false, selection: { provider: 'gemini', models: { gemini: 'model' } } } }));
    await page.route(base + '/api/orbit/byok/gemini/models', route => {
      reads.push(returning ? 'new' : 'first');
      return route.fulfill({ json: { models: [{ id: 'model' }] } });
    });
    await page.goto(base + '/settings/ai');
    const row = page.getByRole('button', { name: /^首页推荐模型/ });
    await expect(row).toContainText('model');
    await expect.poll(() => reads).toEqual(['first']);
    const menu = page.getByRole('navigation', { name: '设置分类' });
    await menu.getByRole('link', { name: '账户与安全', exact: true }).click();
    await expect(row).toBeHidden();
    returning = true;
    await menu.getByRole('link', { name: 'AI 与模型', exact: true }).click();
    await expect(row).toContainText(status === 503 ? '读取失败' : '按功能路由');
    await row.click();
    await expect(page.getByRole('combobox', { name: '首页模型服务' })).toHaveCount(0);
    expect(reads).toEqual(['first']);
  });

test('a home model picker open during a service removal cannot store that connection', async ({ context, page }) => {
  await login(context);
  let removed = false;
  const writes: unknown[] = [];
  const connection = { id: 'slot', legacySlot: 'gemini', providerType: 'gemini', name: 'Gemini', builtin: false,
    connected: true, enabled: true, configuredModels: ['model'], modelCount: 1, defaultModel: 'model', baseUrl: '' };
  await page.route(base + '/api/orbit/ai-routing', route =>
    route.fulfill({ json: { default: null, overrides: {}, revision: 'first', configured: false } }));
  await page.route(base + '/api/orbit/ai-connections', route =>
    route.fulfill({ json: { connections: removed ? [] : [connection] } }));
  await page.route(base + '/api/orbit/providers', route =>
    route.fulfill({ json: { providers: [{ id: 'gemini', connected: true, name: 'Gemini' }] } }));
  await page.route(base + '/api/home/preferences', route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { enabled: true, useContext: false, selection: null } });
    const value = route.request().postDataJSON();
    writes.push(value);
    return route.fulfill({ json: value });
  });
  await page.route(base + '/api/orbit/byok/gemini/models', route =>
    route.fulfill({ json: { models: [{ id: 'model', name: '合成首页模型' }] } }));
  await page.goto(base + '/settings/ai');
  const row = page.getByRole('button', { name: /^首页推荐模型/ });
  await expect(row).toContainText('未选择');
  await row.click();
  await page.getByRole('combobox', { name: '首页模型服务' }).click();
  await page.getByRole('option', { name: 'Gemini', exact: true }).click();
  await page.getByRole('combobox', { name: '首页推荐模型' }).click();
  const choice = page.getByRole('option', { name: '合成首页模型', exact: true });
  await expect(choice).toBeVisible();
  removed = true;
  await choice.click();
  await expect(page.getByText('模型连接已变化，请重新读取。')).toBeVisible({ timeout: 3500 });
  await expect(row).toContainText('未选择');
  expect(writes).toEqual([]);
});

for (const [label, status, body] of [
  ['missing list', 200, {}], ['partial result', 206, { locations: [city] }],
  ['incomplete mixed list', 200, { locations: [city, { ...city, name: '缺坐标', longitude: null }] }],
  ['invalid timezone', 200, { locations: [{ ...city, timezone: 'No/Such_Place' }] }],
] as const) {
  test('city search rejects a ' + label + ' and recovers without changing the saved city', async ({ page, context }) => {
    await login(context, 'preview-context');
    let requests = 0, writes = 0;
    await page.route('**/api/weather/locations?*', route => {
      const request = route.request();
      expect(request.method()).toBe('GET');
      expect(new URL(request.url()).searchParams.get('q')).toBe('石家庄');
      return ++requests === 1 ? route.fulfill({ status, json: body }) : route.fulfill({ json: { locations: [city] } });
    });
    await page.route('**/api/notification-preferences', route => {
      if (route.request().method() === 'GET') return route.continue();
      writes++;
      return route.abort();
    });
    await page.setViewportSize({ width: 320, height: 610 });
    await page.goto(base + '/settings/notifications');
    const place = page.locator('#setting-notifications-jguncx');
    await expect(place).toBeEnabled();
    const original = await place.textContent();
    await place.press('Enter');
    const picker = page.getByRole('dialog', { name: '常驻城市', exact: true });
    const search = picker.getByRole('searchbox');
    await search.fill('石家庄');
    await expect(picker.getByRole('alert')).toContainText('搜索失败');
    await expect(picker.getByRole('option')).toHaveCount(0);
    await expect(picker.getByText('没有匹配的结果')).toHaveCount(0);
    await expect(search).toBeFocused();
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(picker.getByRole('option', { name: /石家庄市/ })).toBeVisible();
    await expect(search).toBeFocused();
    await expect(search).toHaveValue('石家庄');
    await page.keyboard.press('Escape');
    await expect(picker).toHaveCount(0);
    await expect(place).toBeFocused();
    await expect(place).toHaveText(original!);
    expect([requests, writes]).toEqual([2, 0]);
  });
}

test('a newer search and dismissal own the current city query', async ({ page, context }) => {
  await login(context, 'preview-context');
  const searches: string[] = [];
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/weather/locations?*', async route => {
    const q = new URL(route.request().url()).searchParams.get('q')!;
    searches.push(q);
    if (q === '旧查询') {
      await hold;
      return route.fulfill({ json: { locations: [{ ...city, name: '上一轮结果' }] } });
    }
    return q === '新查询' ? route.fulfill({ json: { locations: [city] } })
      : route.fulfill({ status: 502, json: { error: '合成读取不可用' } });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(base + '/settings/notifications');
  const place = page.locator('#setting-notifications-jguncx');
  await place.click();
  const picker = page.getByRole('dialog', { name: '常驻城市', exact: true });
  const box = picker.getByRole('searchbox');
  let settled = false;
  const observe = (request: Request) => {
    if (new URL(request.url()).searchParams.get('q') === '旧查询') settled = true;
  };
  page.on('requestfinished', observe);
  page.on('requestfailed', observe);
  try {
    await box.fill('旧查询');
    await expect.poll(() => searches).toEqual(['旧查询']);
    await box.fill('新查询');
    await expect(picker.getByRole('option', { name: /石家庄市/ })).toBeVisible();
  } finally { release(); }
  await expect.poll(() => settled).toBe(true);
  await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  await expect(picker.getByRole('option', { name: /石家庄市/ })).toBeVisible();
  await expect(picker.getByRole('option', { name: /上一轮/ })).toHaveCount(0);
  await box.fill('无服务');
  await expect(picker.getByRole('alert')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(picker).toHaveCount(0);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await place.click();
  await expect(picker.getByRole('searchbox')).toHaveValue('');
  await expect(picker.getByText('暂无可选项')).toBeVisible();
  expect(searches).toEqual(['旧查询', '新查询', '无服务']);
});

test('a geocoder result saves the exact six notification fields and accepts the confirmed city', async ({ context, page }) => {
  await login(context, 'preview-context');
  const methods: string[] = [], bodies: unknown[] = [];
  const candidate = { ...city, id: 17, countryCode: 'CN', admin2: '合成市辖区', displayName: '合成展示名' };
  await page.route('**/api/weather/locations?*', route => route.fulfill({ json: { locations: [candidate] } }));
  await page.route('**/api/notification-preferences', route => {
    const request = route.request();
    methods.push(request.method());
    if (request.method() === 'GET') return route.fulfill({
      json: { preference: { enabled: false, hour: 8, minute: 0, homeLocation: bodies.length ? city : null } },
    });
    bodies.push(request.postDataJSON());
    return route.fulfill({ json: { success: true } });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(base + '/settings/notifications');
  const place = page.locator('#setting-notifications-jguncx');
  await expect(place).toBeEnabled();
  await place.click();
  const picker = page.getByRole('dialog', { name: '常驻城市', exact: true });
  await picker.getByRole('searchbox').fill('石家庄');
  await picker.getByRole('option', { name: /石家庄市/ }).click();
  await expect(place).toContainText('石家庄市');
  await expect(place).toBeEnabled();
  expect(methods).toEqual(['GET', 'PUT', 'GET']);
  await expect(page.getByText('通知设置需要核对')).toHaveCount(0);
  await expect(page.getByText('设置已保存并回读确认。', { exact: true })).toBeVisible();
  expect(bodies).toEqual([{ homeLocation: city }]);
});

const preferenceUrl = '**/api/notification-preferences';
const notificationSnapshot = { enabled: true, minute: 5, hour: 8, reportEmailEnabled: false, timezone: 'Pacific/Honolulu' };

test('notification preferences only accept a complete foreground read', async ({ context, page }) => {
  await login(context);
  await page.setViewportSize({ width: 320, height: 610 });
  const methods: string[] = [];
  await page.route(preferenceUrl, route => {
    methods.push(route.request().method());
    return route.fulfill({ status: methods.length === 1 ? 206 : 200, json: { preference: notificationSnapshot } });
  });
  await page.goto(base + '/settings/notifications');
  const toggle = page.getByRole('switch', { name: '开启每日提醒' });
  await expect(page.getByText('通知设置需要核对')).toBeVisible();
  await expect(toggle).toBeDisabled();
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(toggle).toBeEnabled();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  expect(methods).toEqual(['GET', 'GET']);
  await diagnosticScreenshot(page, { path: test.info().outputPath('notification-recovered-320.png'), animations: 'disabled' });
});

for (const report of [true, false]) {
  test(`notification preferences stop ${report ? 'report' : 'daily'} writes while the shared view needs a recheck`, async ({ context, page }) => {
    await login(context);
    await page.setViewportSize({ width: report ? 390 : 1440, height: 840 });
    if (report) await context.addInitScript(() => localStorage.setItem('theme', 'dark'));
    const methods: string[] = [], writes: unknown[] = [];
    const payload = report ? { reportEmailEnabled: true } : { enabled: false };
    await page.route(preferenceUrl, route => {
      methods.push(route.request().method());
      if (route.request().method() === 'PUT') {
        writes.push(route.request().postDataJSON());
        return route.fulfill({ json: { success: true } });
      }
      const preference = writes.length ? { ...notificationSnapshot, ...payload } : notificationSnapshot;
      return route.fulfill({ status: methods.length === 3 ? 206 : 200, json: { preference } });
    });
    await page.goto(base + (report ? '/settings/reports/delivery' : '/settings/notifications'));
    const toggle = page.getByRole('switch', { name: report ? '日报邮件' : '开启每日提醒', exact: true });
    await expect(toggle).toBeEnabled();
    await toggle.focus();
    await toggle.press('Space');
    const retry = page.getByRole('button', { name: report ? '重试邮件设置' : '重新读取', exact: true });
    await expect(retry).toBeVisible();
    await expect(page.getByText(/上次读取于/).first()).toBeVisible();
    await expect(toggle).toBeDisabled();
    await expect(toggle).toHaveAttribute('aria-checked', String(!report));
    if (report) {
      const button = await toggle.boundingBox();
      const warning = await page.getByRole('alert').filter({ hasText: '上次读取于' }).boundingBox();
      expect(warning!.width).toBeGreaterThan(260);
      expect(warning!.y).toBeGreaterThan(button!.y + button!.height);
    }
    await expect(page.getByText('设置已保存并回读确认。')).toHaveCount(0);
    expect(methods).toEqual(['GET', 'PUT', 'GET']);
    await page.evaluate(() => document.fonts.ready);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    await diagnosticScreenshot(page, {
      path: test.info().outputPath(report ? 'notification-recheck-390.png' : 'notification-recheck-1440.png'),
      animations: 'disabled',
    });
    if (report) await retry.press('Enter');
    else {
      await expect(retry).toBeFocused();
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      await expect(toggle).toBeFocused();
    }
    await expect(toggle).toBeEnabled();
    await expect(toggle).toHaveAttribute('aria-checked', String(report));
    await expect(retry).toHaveCount(0);
    expect(methods).toEqual(['GET', 'PUT', 'GET', 'GET']);
    expect(writes).toEqual([payload]);
  });
}

test('notification preferences recheck an interrupted PUT once without undoing the confirmed choice', async ({ context, page }) => {
  await login(context);
  const methods: string[] = [];
  await page.route(preferenceUrl, route => {
    methods.push(route.request().method());
    if (route.request().method() === 'PUT') return route.abort();
    return route.fulfill({ json: { preference: { ...notificationSnapshot, enabled: methods.length === 1 } } });
  });
  await page.goto(base + '/settings/notifications');
  const toggle = page.getByRole('switch', { name: '开启每日提醒' });
  await expect(toggle).toBeEnabled();
  await toggle.click();
  await expect(page.getByText('已重新读取，当前设置与选择一致。')).toBeVisible();
  await expect(toggle).toBeEnabled();
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  expect(methods).toEqual(['GET', 'PUT', 'GET']);
});

test('notification preferences reconnect only while a view is active and retry once on return', async ({ context, page }) => {
  await login(context);
  const methods: string[] = [];
  await page.route(preferenceUrl, route => {
    methods.push(route.request().method());
    return route.fulfill({ json: methods.length === 1 ? { success: false } : { preference: notificationSnapshot } });
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(base + '/settings/notifications');
  await expect(page.getByText('通知设置需要核对')).toBeVisible();
  const nav = page.getByRole('navigation', { name: '设置分类' });
  await nav.getByRole('link', { name: '使用统计', exact: true }).click();
  await expect(page.getByText('通知设置需要核对')).toBeHidden();
  await page.evaluate(async () => {
    window.dispatchEvent(new Event('online'));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  expect(methods).toEqual(['GET']);
  await nav.getByRole('link', { name: '通知与提醒', exact: true }).click();
  await expect(page.getByRole('switch', { name: '开启每日提醒' })).toBeEnabled();
  expect(methods).toEqual(['GET', 'GET']);
});

test('notification preferences keep a manual draft editable and check a failed readback inside the dialog', async ({ context, page }) => {
  await login(context);
  const methods: string[] = [];
  const before = { ...notificationSnapshot, reminderEmail: 'sample@example.invalid' };
  await page.route(preferenceUrl, route => {
    methods.push(route.request().method());
    if (route.request().method() === 'PUT') return route.fulfill({ json: { success: true } });
    if (methods.length === 3) return route.abort();
    return route.fulfill({ json: { preference: before } });
  });
  await page.setViewportSize({ width: 320, height: 600 });
  await page.goto(base + '/settings/notifications');
  await page.locator('#setting-notifications-x4nqrq').click();
  const dialog = page.getByRole('dialog', { name: '编辑接收邮箱' });
  const input = dialog.getByLabel('提醒收件邮箱');
  const submit = dialog.getByRole('button', { name: '保存邮箱' });
  await input.fill('editor@example.invalid');
  await input.press('Enter');
  await expect(dialog.getByRole('alert')).toContainText('上次读取于');
  await expect(submit).toBeDisabled();
  await expect(input).not.toHaveAttribute('aria-invalid', 'true');
  const retry = dialog.getByRole('button', { name: '重新读取通知设置' });
  // The dialog can still be sliding in when the response arrives. Compare
  // both controls only after the final layout, without rounding their positions.
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity)
      .map(a => a.finished.catch(() => {})));
  });
  await expect(retry).toBeVisible();
  await expect(submit).toBeVisible();
  expect((await retry.boundingBox())!.y).toBe((await submit.boundingBox())!.y);
  expect(await dialog.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  await diagnosticScreenshot(page, { path: test.info().outputPath('notification-draft-320.png'), animations: 'disabled' });
  await input.fill('second@example.invalid');
  await input.press('Enter');
  await retry.press('Enter');
  await expect(submit).toBeEnabled();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('second@example.invalid');
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  expect(methods).toEqual(['GET', 'PUT', 'GET', 'GET']);
  await dialog.getByRole('button', { name: '取消' }).click();
  await expect(dialog).toHaveCount(0);
});

for (const action of ['confirm', 'revert', 'default', 'cancel'] as const) {
  test(`notification preferences distinguish a stored address from the latest input on recheck: ${action}`, async ({ context, page }) => {
    await login(context, 'preview-context');
    const previous = 'first@example.invalid';
    const chosen = action === 'default' ? 'preview-context@example.invalid' : 'second@example.invalid';
    const methods: string[] = [];
    const writes: unknown[] = [];
    await page.route(preferenceUrl, route => {
      methods.push(route.request().method());
      if (route.request().method() === 'PUT') {
        writes.push(route.request().postDataJSON());
        return route.fulfill({ json: { success: true } });
      }
      if (methods.length === 3) return route.abort();
      return route.fulfill({ json: { preference: { ...notificationSnapshot, reminderEmail: writes.length ? chosen : previous } } });
    });
    await page.setViewportSize({ width: 390, height: 780 });
    await page.goto(base + '/settings/notifications');
    const recipient = page.locator('#setting-notifications-x4nqrq');
    await recipient.click();
    const dialog = page.getByRole('dialog', { name: '编辑接收邮箱' });
    const input = dialog.getByLabel('提醒收件邮箱');
    const save = dialog.getByRole('button', { name: '保存邮箱' });
    const cancel = dialog.getByRole('button', { name: '取消' });
    await input.fill(action === 'default' ? '' : chosen);
    await input.press('Enter');
    await expect(dialog.getByRole('alert')).toContainText('上次读取于');
    await expect(save).toBeDisabled();
    if (action === 'revert') await input.fill(previous);
    if (action === 'cancel') await cancel.click();
    if (action === 'revert' || action === 'cancel') await page.evaluate(() => window.dispatchEvent(new Event('online')));
    else await dialog.getByRole('button', { name: '重新读取通知设置' }).press('Enter');
    await expect(recipient).toContainText(action === 'default' ? '默认使用注册邮箱' : chosen);
    if (action === 'cancel') await recipient.click();
    await expect(input).toHaveValue(action === 'default' ? '' : action === 'revert' ? previous : chosen);
    if (action === 'revert') await expect(save).toBeEnabled();
    else {
      await expect(save).toBeDisabled();
      await expect(dialog).toContainText('已与当前接收邮箱一致');
      await input.press('Enter');
    }
    await cancel.click();
    await expect(dialog).toHaveCount(0);
    expect(writes).toEqual([{ reminderEmail: chosen }]);
    expect(methods).toEqual(['GET', 'PUT', 'GET', 'GET']);
  });
}

test('notification preferences require the newly edited flag even on a legacy report view', async ({ context, page }) => {
  await login(context);
  const calls: string[] = [], writes: unknown[] = [];
  await page.route(preferenceUrl, route => {
    calls.push(route.request().method());
    if (route.request().method() === 'PUT') {
      writes.push(route.request().postDataJSON());
      return route.abort();
    }
    const actual = calls.length >= 5 ? { reportEmailEnabled: true } : {};
    return route.fulfill({ json: { preference: { enabled: true, minute: 5, ...actual } } });
  });
  await page.goto(base + '/settings/reports/delivery');
  const toggle = page.getByRole('switch', { name: '日报邮件', exact: true });
  const retry = page.getByRole('button', { name: '重试邮件设置' });
  await toggle.click();
  await expect(retry).toBeVisible();
  await expect(toggle).toBeDisabled();
  await retry.press('Enter');
  await expect.poll(() => calls.length).toBe(4);
  await expect(retry).toBeVisible();
  await expect(toggle).toBeDisabled();
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(toggle).toBeEnabled();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await expect(retry).toHaveCount(0);
  expect(calls).toEqual(['GET', 'PUT', 'GET', 'GET', 'GET']);
  expect(writes).toEqual([{ reportEmailEnabled: true }]);
});

for (const changed of [false, true]) {
  test(`notification email departure guard checks the effective default (changed ${changed})`, async ({ context, page }) => {
    await login(context, 'preview-context');
    const methods: string[] = [];
    await page.route(preferenceUrl, route => {
      methods.push(route.request().method());
      return route.fulfill({ json: { preference: { ...notificationSnapshot, reminderEmail: 'preview-context@example.invalid' } } });
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(base + '/settings');
    const nav = page.getByRole('navigation', { name: '设置分类' });
    await nav.getByRole('link', { name: '通知与提醒', exact: true }).click();
    const recipient = page.locator('#setting-notifications-x4nqrq');
    await recipient.click();
    const editor = page.getByRole('dialog', { name: '编辑接收邮箱' });
    const input = editor.getByLabel('提醒收件邮箱');
    await expect(input).toBeEmpty();
    await input.fill('other@example.invalid');
    if (!changed) {
      await input.clear();
      await expect(editor.getByRole('button', { name: '保存邮箱' })).toBeDisabled();
    }
    await page.evaluate(() => history.back());
    await expect(page).toHaveURL(base + '/settings');
    await expect(editor).toHaveCount(0);
    await page.getByRole('link', { name: '返回主应用', exact: true }).click();
    const discard = page.getByRole('dialog', { name: '放弃未保存的修改？', exact: true });
    if (changed) {
      await expect(discard).toContainText('通知设置');
      await discard.getByRole('button', { name: '继续编辑' }).click();
      await nav.getByRole('link', { name: '通知与提醒', exact: true }).click();
      await recipient.click();
      await expect(input).toHaveValue('other@example.invalid');
    } else {
      await expect(page).not.toHaveURL(/\/settings/);
      await expect(discard).toHaveCount(0);
    }
    expect(methods.every(method => method === 'GET')).toBe(true);
  });
}

for (const [timezone, expected, width] of [
  ['Pacific/Honolulu', '按账号时区 Pacific/Honolulu 发送。', 320],
  ['America/Argentina/ComodRivadavia', '按账号时区 America/Argentina/ComodRivadavia 发送。', 390],
  ['Asia/Shanghai', '按北京时间发送。', 768],
  [undefined, '按账号时区发送。', 1440],
] as const) {
  test(`daily reminder time follows the effective account zone with ${timezone ?? 'no legacy zone'}`, async ({ context, page }) => {
    await login(context);
    const methods: string[] = [];
    await page.route(preferenceUrl, route => {
      methods.push(route.request().method());
      return route.fulfill({ json: { preference: { ...notificationSnapshot, timezone } } });
    });
    await page.setViewportSize({ width, height: 780 });
    await context.addInitScript(theme => localStorage.setItem('theme', theme), width === 390 ? 'dark' : 'light');
    await page.goto(base + '/settings/notifications');
    const time = page.locator('#setting-notifications-1fhsl');
    await expect(time).toContainText(expected);
    await expect(time).toContainText('08:05');
    await page.evaluate(() => document.fonts.ready);
    expect(await time.evaluate(row => row.scrollWidth - row.clientWidth)).toBeLessThanOrEqual(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    expect(methods).toEqual(['GET']);
    if (width < 768) await diagnosticScreenshot(page, { path: test.info().outputPath(`digest-${width}.png`), animations: 'disabled' });
  });
}

const quietSnapshot = {
  ...notificationSnapshot, quietHoursEnabled: false, quietStart: '22:00', quietEnd: '07:30',
  emailEnabled: true, inAppEnabled: true,
};

for (const width of [320, 390, 1440]) {
  test('immediate notification feedback stays with a rejected quiet switch at ' + width, async ({ context, page }) => {
    await login(context);
    if (width === 390) await context.addInitScript(() => localStorage.setItem('theme', 'dark'));
    await page.setViewportSize({ width, height: width === 320 ? 610 : 840 });
    const requests: string[] = [];
    const writes: unknown[] = [];
    await page.route(preferenceUrl, route => {
      const method = route.request().method();
      requests.push(method);
      if (method === 'GET') return route.fulfill({ json: { preference: quietSnapshot } });
      writes.push(route.request().postDataJSON());
      return route.fulfill({ status: 422, json: { error: '合成时段暂不可用' } });
    });
    await page.goto(base + '/settings/notifications');
    const group = page.getByRole('region', { name: '提醒渠道与免打扰', exact: true });
    const toggle = group.getByRole('switch', { name: '免打扰时段', exact: true });
    await expect(toggle).toBeEnabled();
    await toggle.press('Space');
    await expect(page.getByRole('alert').filter({ hasText: '合成时段暂不可用' }).first()).toBeVisible();
    await expect(toggle).toBeEnabled();
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await expect(group.getByRole('button', { name: /^开始时间/ })).toHaveCount(0);
    await page.evaluate(() => document.fonts.ready);
    await diagnosticScreenshot(page, { path: test.info().outputPath('quiet-error-' + width + '.png'), animations: 'disabled' });
    expect.soft(await page.getByText('合成时段暂不可用', { exact: true }).count()).toBe(1);
    await expect.soft(page.locator('.oui-toast').filter({ hasText: '合成时段暂不可用' })).toHaveCount(0, { timeout: 700 });
    await expect.soft(toggle).toBeFocused({ timeout: 1500 });
    const warning = group.getByRole('alert');
    await expect(warning).toContainText('合成时段暂不可用');
    await expect(warning).toBeInViewport({ ratio: 1 });
    await expect(toggle).toBeInViewport({ ratio: 1 });
    expect((await warning.boundingBox())!.y).toBeGreaterThan((await toggle.boundingBox())!.y);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    await warning.getByRole('button', { name: '重新读取' }).click();
    await expect(toggle).toBeEnabled();
    await expect(toggle).toBeFocused();
    await expect(warning).toHaveCount(0);
    expect(requests).toEqual(['GET', 'PUT', 'GET']);
    expect(writes).toEqual([{ quietHoursEnabled: true }]);
  });
}

for (const mobile of [false, true]) test('immediate notification feedback exposes dependencies after confirmation without taking focus back, mobile=' + mobile, async ({ context, page }) => {
  await login(context);
  await page.setViewportSize(mobile ? { width: 390, height: 840 } : { width: 1440, height: 900 });
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const requests: string[] = [];
  await page.route(preferenceUrl, async route => {
    requests.push(route.request().method());
    if (requests.length === 2) {
      await held;
      return route.fulfill({ json: { success: true } });
    }
    return route.fulfill({ json: { preference: { ...quietSnapshot, quietHoursEnabled: requests.length > 2 } } });
  });
  await page.goto(base + '/settings/notifications');
  const group = page.getByRole('region', { name: '提醒渠道与免打扰', exact: true });
  const toggle = group.getByRole('switch', { name: '免打扰时段', exact: true });
  const next = mobile ? page.getByRole('link', { name: /^日报偏好/ })
    : page.getByRole('navigation', { name: '设置分类' }).getByRole('link', { name: '使用统计', exact: true });
  try {
    if (mobile) await toggle.press('Space');
    else await toggle.click();
    await expect.poll(() => requests).toEqual(['GET', 'PUT']);
    await expect(toggle).toBeDisabled();
    await expect.soft(group.getByRole('button', { name: /^开始时间/ })).toHaveCount(0, { timeout: 700 });
    const status = group.getByRole('status').filter({ hasText: '正在保存' });
    await expect(status).toBeVisible();
    await expect(status).toBeInViewport({ ratio: 1 });
    await expect(toggle).toBeInViewport({ ratio: 1 });
    await next.focus();
  } finally { release(); }
  await expect(toggle).toBeEnabled();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await expect(group.getByRole('button', { name: /^开始时间/ })).toBeEnabled();
  await expect(next).toBeFocused();
  expect(requests).toEqual(['GET', 'PUT', 'GET']);
});

for (const [daily, off] of [[false, false], [false, true], [true, true]]) {
  test('immediate notification feedback checks the ' + (daily ? 'daily' : 'quiet') + ' time in place and reloads only that outcome, disabled=' + off, async ({ context, page }) => {
    await login(context);
    await page.setViewportSize({ width: 390, height: 780 });
    const requests: string[] = [], payloads: unknown[] = [];
    await page.route(preferenceUrl, route => {
      requests.push(route.request().method());
      if (route.request().method() === 'PUT') {
        payloads.push(route.request().postDataJSON());
        return route.abort();
      }
      if (requests.length === 3) return route.fulfill({ status: 503, json: { error: '暂时不能读取' } });
      const preference = {
        ...quietSnapshot, enabled: !daily || !off || requests.length <= 3,
        quietHoursEnabled: !daily && (!off || requests.length <= 3),
        quietStart: !daily && requests.length > 3 ? '23:37' : '22:00',
      };
      return route.fulfill({ json: { preference } });
    });
    await page.goto(base + '/settings/notifications');
    const group = page.getByRole('region', { name: daily ? '每日摘要' : '提醒渠道与免打扰', exact: true });
    const start = group.getByRole('button', { name: daily ? /^提醒时间/ : /^开始时间/ });
    await start.click();
    const picker = page.getByRole('dialog', { name: daily ? '每日提醒时间选择' : '免打扰开始时间选择' });
    await picker.getByRole('listbox', { name: /小时/ }).getByRole('option', { name: '23', exact: true }).click();
    await picker.getByRole('listbox', { name: /分钟/ }).getByRole('option', { name: '37', exact: true }).click();
    await picker.getByRole('button', { name: '完成', exact: true }).click();
    const retry = group.getByRole('button', { name: '重新读取', exact: true });
    await expect(retry).toBeVisible();
    await expect(retry).toBeFocused();
    await expect(start).toBeDisabled();
    await expect(start).toContainText(daily ? '08:05' : '22:00');
    await expect(group.getByRole('alert')).toContainText('上次读取于');
    await expect(page.locator('.oui-toast')).toHaveCount(0);
    await retry.press('Enter');
    if (off) {
      if (daily) await expect(start).toBeDisabled();
      else await expect(start).toHaveCount(0);
      const toggle = group.getByRole('switch', { name: daily ? '开启每日提醒' : '免打扰时段', exact: true });
      await expect(toggle).toHaveAttribute('aria-checked', 'false');
      await expect(toggle).toBeFocused();
    } else {
      await expect(start).toBeEnabled();
      await expect(start).toContainText('23:37');
      await expect(start).toBeFocused();
    }
    expect(payloads).toEqual([daily ? { hour: 23, minute: 37 } : { quietStart: '23:37' }]);
    expect(requests).toEqual(['GET', 'PUT', 'GET', 'GET']);
  });
}

test('retrying a default model save refreshes feature routes and remembers the confirmed selection', async ({ context, page }) => {
  await login(context);
  const original = { connectionId: 'workbuddy', modelId: 'original' };
  const choice = { connectionId: 'chatgpt', modelId: 'gpt-6-luna' };
  const catalog = { enabled: true, connected: true, builtin: true, baseUrl: '', configuredModels: [], defaultModel: '', modelCount: 1 };
  await page.route(base + '/api/orbit/ai-connections', route => route.fulfill({ json: { connections: [
    { ...catalog, id: 'workbuddy', providerType: 'workbuddy', name: 'WorkBuddy' },
    { ...catalog, id: 'chatgpt', providerType: 'chatgpt', name: 'ChatGPT' },
  ] } }));
  await page.route(base + '/api/models', route => route.fulfill({ json: { models: [{ id: original.modelId, name: '原有选项' }] } }));
  await page.route(base + '/api/orbit/chatgpt/models', route =>
    route.fulfill({ json: { models: [{ id: choice.modelId, name: '合成备选' }] } }));
  const writes: unknown[] = [];
  let saved = false;
  await page.route(base + '/api/orbit/ai-routing', route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: {
      configured: true, default: saved ? choice : original, overrides: {}, revision: saved ? 'updated' : 'previous',
    } });
    writes.push(route.request().postDataJSON());
    if (writes.length === 1) return route.fulfill({ status: 503, json: { error: '暂不可用' } });
    saved = true;
    return route.fulfill({ json: { default: choice, overrides: {} } });
  });
  await page.goto(base + '/settings/ai');
  const feature = page.getByRole('button', { name: '功能模型路由' });
  const model = page.getByRole('button', { name: /^默认模型/ });
  const picker = page.getByRole('dialog', { name: '选择默认模型' });
  const alternative = picker.getByRole('button', { name: '合成备选', exact: true });
  await expect(feature).toContainText('跟随全局默认');
  await expect(model).toContainText('原有选项');
  await model.click();
  await alternative.click();
  const retry = picker.getByRole('button', { name: '重试保存', exact: true });
  await expect(retry).toBeEnabled();
  expect(writes).toEqual([{ default: choice, overrides: {}, expectedRevision: 'previous' }]);
  await retry.click();
  await expect(retry).toHaveCount(0);
  await expect.poll(() => writes.length).toBe(2);
  await expect(alternative).toBeEnabled();
  await expect(alternative).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await expect(picker).toHaveCount(0);
  await expect(model).toContainText('合成备选');
  await expect(feature).toContainText('2 项需重选');
  await model.click();
  await expect(alternative).toHaveAttribute('aria-pressed', 'true');
  await alternative.click();
  await expect(picker).toHaveCount(0);
  expect(writes).toEqual(Array(2).fill({ default: choice, overrides: {}, expectedRevision: 'previous' }));
});
