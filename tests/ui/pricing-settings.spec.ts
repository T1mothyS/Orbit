import { expect, test, type Page } from '@playwright/test';
import { fixtureToken } from './auth-fixture';
import { diagnosticScreenshot } from './visual-check';

const url = 'http://127.0.0.1:4187/settings/ai#ai-usage-pricing';
const endpoint = '**/api/orbit/ai-pricing';
const connection = { id: 'example', name: '合成连接', providerType: 'gemini', connected: true, defaultModel: 'example' };
const pricing = { connections: [connection], overrides: [], catalog: { asOf: '2026-01-01' }, usdToCnyRate: 7.2 };
const group = (page: Page) => page.locator('#ai-usage-pricing');
const toggle = (page: Page) => group(page).getByRole('button', { name: /^价格与汇率/ });
const price = (page: Page) => group(page).getByRole('button', { name: /^配置模型价格/ });
const rate = (page: Page) => group(page).getByRole('button', { name: /^参考汇率/ });
const retry = (page: Page) => group(page).getByRole('button', { name: '重试价格与汇率' });

async function show(page: Page) {
  const button = toggle(page);
  await expect(button).toBeVisible();
  if (await button.getAttribute('aria-expanded') !== 'true') await button.click();
}

test.beforeEach(async ({ page, context }) => {
  const token = await fixtureToken(context, 'preview-guards@example.invalid');
  await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  await page.setViewportSize({ width: 390, height: 844 });
});

for (const [reason, status, initial] of [
  ['incomplete configuration', 200, {}],
  ['partial result', 206, pricing],
  ['invalid rate', 200, { ...pricing, usdToCnyRate: 101 }],
  ['invalid target', 200, { ...pricing, connections: [{ ...connection, id: 'invalid target' }] }],
  ['missing provider label', 200, { ...pricing, connections: [{ ...connection, name: null }] }],
] as const) {
  test('pricing isolates ' + reason + ' and retries only its own GET', async ({ page }) => {
    const errors: string[] = [], writes: string[] = [];
    let reads = 0, summaries = 0;
    page.on('pageerror', error => errors.push(error.name));
    page.on('request', request => {
      const path = new URL(request.url()).pathname;
      if (path === '/api/orbit/ai-usage') summaries++;
      if (path.startsWith('/api/orbit/ai-pricing') && request.method() !== 'GET') writes.push(request.method());
    });
    await page.route(endpoint, route => ++reads === 1 ? route.fulfill({ status, json: initial }) : route.fulfill({ json: pricing }));
    await page.goto(url);
    await show(page);
    await expect(toggle(page)).toContainText('读取失败');
    await expect(group(page).getByRole('alert')).toContainText('价格与汇率');
    await expect(rate(page)).toBeDisabled();
    await expect(price(page)).toBeDisabled();
    await expect(group(page).getByRole('button', { name: /^用量统计/ })).toContainText('次调用');
    const before = summaries;
    await retry(page).focus();
    await expect(retry(page)).toBeInViewport({ ratio: 1 });
    await expect(group(page).getByRole('alert')).toBeInViewport({ ratio: 1 });
    await retry(page).press('Enter');
    await expect(toggle(page)).toBeFocused();
    await expect(rate(page)).toContainText('7.2');
    await expect(price(page)).toBeEnabled();
    await expect(group(page).getByRole('alert')).toHaveCount(0);
    expect(reads).toBe(2);
    expect(summaries).toBe(before);
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
}

test('failed pricing refresh retains both drafts, locks saves and can be retried without submitting', async ({ page }) => {
  let reads = 0;
  const writes: string[] = [];
  await page.setViewportSize({ width: 320, height: 740 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.route('**/api/orbit/ai-pricing**', route => {
    if (route.request().method() !== 'GET') {
      writes.push(route.request().method());
      return route.abort();
    }
    return ++reads === 2 ? route.fulfill({ status: 503, json: {} }) : route.fulfill({ json: pricing });
  });
  await page.goto(url);
  await show(page);
  await rate(page).click();
  const amount = group(page).getByRole('spinbutton', { name: 'USD 兑 CNY 参考汇率' });
  await amount.fill('8.25');
  await price(page).click();
  const model = group(page).getByRole('textbox', { name: '模型 ID' });
  await model.fill('example-new');
  const savePrice = group(page).getByRole('button', { name: '保存价格', exact: true });
  const saveRate = group(page).getByRole('button', { name: '保存汇率', exact: true });
  await expect(savePrice).toBeEnabled();
  await expect(saveRate).toBeEnabled();
  await page.evaluate(() => window.dispatchEvent(new Event('orbit:provider-update')));
  await expect(group(page).getByRole('alert')).toContainText('上次读取于');
  await expect(savePrice).toBeDisabled();
  await expect(saveRate).toBeDisabled();
  await expect(model).toHaveValue('example-new');
  await expect(amount).toHaveValue('8.25');
  await retry(page).focus();
  await expect(retry(page)).toBeInViewport({ ratio: 1 });
  const alert = group(page).getByRole('alert');
  await expect(alert).toBeInViewport({ ratio: 1 });
  expect(await alert.evaluate(node => {
    const { x, y } = node.getBoundingClientRect();
    return node.contains(document.elementFromPoint(x + 2, y + 2));
  })).toBe(true);
  await expect(group(page).getByRole('combobox', { name: '定价连接' })).toBeDisabled();
  await diagnosticScreenshot(page, { path: test.info().outputPath('price-320.png'), animations: 'disabled' });
  await retry(page).press('Enter');
  await expect(savePrice).toBeEnabled();
  await expect(saveRate).toBeEnabled();
  await expect(model).toHaveValue('example-new');
  await expect(amount).toHaveValue('8.25');
  expect(writes).toEqual([]);
  await expect(group(page).getByRole('combobox', { name: '定价连接' })).toBeEnabled();
  expect(reads).toBe(3);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('returning to the category keeps a draft but cannot save a target absent from refreshed pricing', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  let present = true;
  await page.route(endpoint, route => route.fulfill({ json: present ? pricing : { ...pricing, connections: [] } }));
  await page.goto(url);
  await show(page);
  await price(page).click();
  const model = group(page).getByRole('textbox', { name: '模型 ID' });
  await model.fill('example-draft');
  const nav = page.getByRole('navigation', { name: '设置分类' });
  await nav.getByRole('link', { name: '账户与安全', exact: true }).click();
  present = false;
  await nav.getByRole('link', { name: 'AI 与模型', exact: true }).click();
  await show(page);
  await expect(group(page).getByRole('alert')).toContainText('原定价连接已不在列表中');
  await expect(model).toHaveValue('example-draft');
  await expect(group(page).getByRole('button', { name: '保存价格' })).toBeDisabled();
  await group(page).getByRole('form', { name: '模型定价' }).getByRole('button', { name: '取消' }).click();
  await expect(model).toHaveCount(0);
  await expect(toggle(page)).toBeFocused();
});

test('pricing leaves an invalid suggested model empty instead of editing another price', async ({ page }) => {
  const writes: string[] = [];
  await page.route('**/api/orbit/ai-pricing**', route => {
    if (route.request().method() !== 'GET') {
      writes.push(route.request().method());
      return route.abort();
    }
    return route.fulfill({ json: { ...pricing, connections: [{ ...connection, defaultModel: ' example ' }],
      overrides: [{ connectionId: 'example', modelId: 'example', currency: 'CNY', pricingMode: 'custom',
        inputPer1m: 4, outputPer1m: 9, cacheReadPer1m: null, cacheWritePer1m: null, reasoningPer1m: null }] } });
  });
  await page.goto(url);
  await show(page);
  await expect(rate(page)).toContainText('7.2');
  await price(page).click();
  const model = group(page).getByRole('textbox', { name: '模型 ID' });
  const save = group(page).getByRole('button', { name: '保存价格', exact: true });
  await expect(model).toHaveValue('');
  await expect(save).toBeDisabled();
  await model.fill('other');
  await expect(save).toBeEnabled();
  expect(writes).toEqual([]);
});

for (const [width, count] of [[320, 2], [390, 10], [1440, 2], [1440, 10]] as const) {
  test('pricing connection switch protects the edited model at ' + width + ' with ' + count + ' connections', async ({ page }) => {
    const targets = Array.from({ length: count }, (_, index) => ({
      ...connection, id: 'pricing-' + index, name: '示例连接 ' + index, defaultModel: 'example-' + index,
    }));
    const writes: string[] = [];
    await page.setViewportSize({ width, height: width === 320 ? 720 : 860 });
    await page.emulateMedia({ colorScheme: width === 320 || (width === 1440 && count > 8) ? 'dark' : 'light', reducedMotion: 'reduce' });
    await page.route('**/api/orbit/ai-pricing**', route => {
      if (route.request().method() !== 'GET') {
        writes.push(route.request().method());
        return route.abort();
      }
      return route.fulfill({ json: { ...pricing, connections: targets } });
    });
    await page.goto(url);
    await show(page);
    await rate(page).click();
    const amount = group(page).getByRole('spinbutton', { name: 'USD 兑 CNY 参考汇率' });
    await amount.fill('8.25');
    await price(page).click();
    const form = group(page).getByRole('form', { name: '模型定价' });
    const model = form.getByRole('textbox', { name: '模型 ID' });
    async function choose(index: number) {
      if (count > 8) {
        await form.getByRole('button', { name: /^定价连接/ }).click();
        await page.getByRole('dialog').getByRole('button', { name: new RegExp('^示例连接 ' + index) }).click();
      } else {
        await form.getByRole('combobox', { name: '定价连接' }).click();
        await page.getByRole('option', { name: '示例连接 ' + index + ' · Google Gemini', exact: true }).click();
      }
    }
    // A separate rate edit is not lost by changing the pricing connection.
    await model.fill('transient');
    await model.fill('example-0');
    await choose(1);
    await expect(model).toHaveValue('example-1');
    await model.fill('custom-draft');
    await form.getByRole('combobox', { name: '定价方式' }).click();
    await page.getByRole('option', { name: '自定义单价', exact: true }).click();
    const input = form.getByRole('spinbutton', { name: '输入单价', exact: true });
    await input.fill('3.8');
    await choose(0);
    const dialog = page.getByRole('dialog', { name: '切换定价连接？' });
    await expect(dialog).toContainText('示例连接 0');
    const keep = dialog.getByRole('button', { name: '继续编辑' });
    await expect(keep).toBeFocused();
    await expect(keep).toBeInViewport({ ratio: 1 });
    await diagnosticScreenshot(page, { path: test.info().outputPath('switch-' + width + '-' + count + '.png'), animations: 'disabled' });
    if (width === 320) await page.keyboard.press('Escape');
    else await keep.press('Enter');
    await expect(dialog).toHaveCount(0);
    await expect(model).toBeFocused();
    await expect(model).toHaveValue('custom-draft');
    await expect(input).toHaveValue('3.8');
    await choose(0);
    await dialog.getByRole('button', { name: '放弃修改并切换' }).click();
    await expect(model).toHaveValue('example-0');
    await expect(model).toBeFocused();
    await expect(input).toHaveCount(0);
    await expect(amount).toHaveValue('8.25');
    expect(writes).toEqual([]);
  });
}

test('pricing connection switch cancels a stale choice when the catalogue refreshes', async ({ page }) => {
  let reads = 0;
  const writes: string[] = [];
  const other = { ...connection, id: 'optional', name: '备用连接', defaultModel: 'alternate' };
  await page.setViewportSize({ width: 390, height: 820 });
  await page.route('**/api/orbit/ai-pricing**', route => {
    if (route.request().method() !== 'GET') {
      writes.push(route.request().method());
      return route.abort();
    }
    return route.fulfill({ json: ++reads === 1 ? { ...pricing, connections: [connection, other] } : pricing });
  });
  await page.goto(url);
  await show(page);
  await price(page).click();
  const model = group(page).getByRole('textbox', { name: '模型 ID' });
  const target = group(page).getByRole('combobox', { name: '定价连接' });
  await model.fill('draft-example');
  await target.click();
  await page.getByRole('option', { name: /^备用连接/ }).click();
  const dialog = page.getByRole('dialog', { name: '切换定价连接？' });
  await expect(dialog).toContainText('备用连接');
  await page.evaluate(() => window.dispatchEvent(new Event('orbit:provider-update')));
  await expect.poll(() => reads).toBe(2);
  await expect(dialog).toHaveCount(0);
  await expect(target).toBeEnabled();
  await expect(target).toContainText('合成连接');
  await expect(model).toHaveValue('draft-example');
  await expect(model).toBeFocused();
  await expect(group(page).getByRole('button', { name: '保存价格', exact: true })).toBeEnabled();
  expect(writes).toEqual([]);
});

for (const [pricingMode, label] of [['preset', '官方参考预设'], ['free', '标记免费']] as const) {
  test('pricing connection switch ignores inactive rates after restoring ' + pricingMode, async ({ page }) => {
    const saved = {
      connectionId: connection.id, modelId: connection.defaultModel, pricingMode, currency: 'USD',
      inputPer1m: null, outputPer1m: null, cacheReadPer1m: null, cacheWritePer1m: null, reasoningPer1m: null,
    };
    const other = { ...connection, id: 'other', name: '第二连接', defaultModel: 'next-model' };
    const writes: string[] = [];
    await page.setViewportSize({ width: 390, height: 844 });
    await page.route('**/api/orbit/ai-pricing**', route => {
      if (route.request().method() !== 'GET') {
        writes.push(route.request().method());
        return route.abort();
      }
      return route.fulfill({ json: { ...pricing, connections: [connection, other], overrides: [saved] } });
    });
    await page.goto(url);
    await show(page);
    await price(page).click();
    const field = group(page).getByRole('combobox', { name: '定价方式' });
    async function choose(name: string) {
      await field.click();
      await page.getByRole('option', { name, exact: true }).click();
    }
    const input = group(page).getByRole('spinbutton', { name: '输入单价', exact: true });
    await expect(field).toContainText(label);
    await choose('自定义单价');
    await input.fill('3.8');
    await choose(label);
    await expect(input).toHaveCount(0);
    await choose('自定义单价');
    await expect(input).toHaveValue('3.8');
    await choose(label);
    await group(page).getByRole('combobox', { name: '定价连接' }).click();
    await page.getByRole('option', { name: /^第二连接/ }).click();
    await expect(group(page).getByRole('textbox', { name: '模型 ID' })).toHaveValue('next-model');
    await expect(page.getByRole('dialog', { name: '切换定价连接？' })).toHaveCount(0);
    expect(writes).toEqual([]);
  });
}

test('pricing connection switch shows a full unbroken name without horizontal scrolling', async ({ page }) => {
  const name = 'W'.repeat(59) + '2';
  const other = { ...connection, id: 'other', name, defaultModel: 'next-model' };
  await page.setViewportSize({ width: 320, height: 640 });
  await page.route('**/api/orbit/ai-pricing**', route => {
    expect(route.request().method()).toBe('GET');
    return route.fulfill({ json: { ...pricing, connections: [connection, other] } });
  });
  await page.goto(url);
  await show(page);
  await price(page).click();
  const model = group(page).getByRole('textbox', { name: '模型 ID' });
  await model.fill('unsaved');
  await group(page).getByRole('combobox', { name: '定价连接' }).click();
  await page.getByRole('option', { name: /^WWW/ }).click();
  const dialog = page.getByRole('dialog', { name: '切换定价连接？' });
  await expect(dialog.getByText(name, { exact: true })).toBeVisible();
  await expect(dialog.getByRole('button', { name: '继续编辑' })).toBeFocused();
  await diagnosticScreenshot(page, { path: test.info().outputPath('long-switch.png'), animations: 'disabled' });
  const body = dialog.locator('.oui-popup-body');
  expect(await body.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
  await expect(dialog.getByText(name, { exact: true })).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Escape');
  await expect(model).toHaveValue('unsaved');
  await expect(model).toBeFocused();
});
