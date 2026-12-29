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

const configured = {
  connectionId: 'example', modelId: 'example', pricingMode: 'preset', currency: 'USD',
  inputPer1m: null, outputPer1m: null, cacheReadPer1m: null, cacheWritePer1m: null, reasoningPer1m: null,
};
const check = (page: Page) => group(page).getByRole('button', { name: '核对定价结果', exact: true });
const saveRate = (page: Page) => group(page).getByRole('button', { name: '保存汇率', exact: true });
const amount = (page: Page) => group(page).getByRole('spinbutton', { name: 'USD 兑 CNY 参考汇率' });
const savePrice = (page: Page) => group(page).getByRole('button', { name: '保存价格', exact: true });
const model = (page: Page) => group(page).getByRole('textbox', { name: '模型 ID' });

async function editRate(page: Page) {
  await page.goto(url);
  await show(page);
  await rate(page).click();
  await amount(page).fill('8.25');
}

for (const [reason, status, result] of [
  ['accepted for processing', 202, { usdToCnyRate: 8.25 }],
  ['missing amount', 200, {}],
  ['different amount', 200, { usdToCnyRate: 7 }],
] as const) {
  test('pricing rate requires confirmation for ' + reason + ' and never replays the save', async ({ page }) => {
    let reads = 0, writes = 0;
    await page.route(endpoint, route => {
      reads++;
      return route.fulfill({ json: pricing });
    });
    await page.route(endpoint + '/rate', route => {
      writes++;
      expect(route.request().method()).toBe('PUT');
      expect(route.request().postDataJSON()).toEqual({ usdToCnyRate: 8.25 });
      return route.fulfill({ status, json: result });
    });
    await editRate(page);
    await saveRate(page).click();
    await expect(check(page)).toBeVisible();
    await expect(amount(page)).toHaveValue('8.25');
    await expect(saveRate(page)).toBeDisabled();
    await expect(group(page).getByText('参考汇率已保存。')).toHaveCount(0);
    await check(page).click();
    await expect(group(page).getByRole('alert')).toContainText('当前汇率为 7.2');
    await expect(amount(page)).toHaveValue('8.25');
    await expect(saveRate(page)).toBeEnabled();
    expect(reads).toBe(2);
    expect(writes).toBe(1);
  });
}

test('pricing confirmation reads again after a dropped save and preserves other drafts', async ({ page }) => {
  let reads = 0, writes = 0;
  await page.route(endpoint, route => {
    reads++;
    if (reads === 2) return route.fulfill({ status: 503, json: {} });
    return route.fulfill({ json: reads > 2 ? { ...pricing, usdToCnyRate: 8.25 } : pricing });
  });
  await page.route(endpoint + '/rate', route => { writes++; return route.abort(); });
  await editRate(page);
  await price(page).click();
  await model(page).fill('another-model');
  await saveRate(page).click();
  await expect(check(page)).toBeEnabled();
  await check(page).click();
  await expect(group(page).getByRole('alert')).toContainText('暂时无法核对');
  await expect(amount(page)).toHaveValue('8.25');
  await expect(savePrice(page)).toBeDisabled();
  await check(page).click();
  await expect(rate(page)).toContainText('8.25');
  await expect(group(page).getByRole('status')).toContainText('已核对');
  await expect(model(page)).toHaveValue('another-model');
  await expect(savePrice(page)).toBeEnabled();
  expect(reads).toBe(3);
  expect(writes).toBe(1);
});

test('pricing keeps the draft when a model receipt identifies another target', async ({ page }) => {
  let reads = 0, writes = 0;
  await page.route(endpoint, route => {
    if (route.request().method() === 'GET') {
      reads++;
      return route.fulfill({ json: pricing });
    }
    writes++;
    expect(route.request().method()).toBe('PUT');
    expect(route.request().postDataJSON().modelId).toBe('example-new');
    return route.fulfill({ json: { pricing: configured } });
  });
  await page.goto(url);
  await show(page);
  await price(page).click();
  await model(page).fill('example-new');
  await savePrice(page).click();
  await expect(check(page)).toBeVisible();
  await expect(savePrice(page)).toBeDisabled();
  await expect(model(page)).toHaveValue('example-new');
  await expect(group(page).getByText(/模型价格已保存/)).toHaveCount(0);
  await check(page).click();
  await expect(group(page).getByRole('alert')).toContainText('未找到相同的模型定价');
  await expect(savePrice(page)).toBeEnabled();
  await expect(model(page)).toHaveValue('example-new');
  expect(reads).toBe(2);
  expect(writes).toBe(1);
});

test('pricing reset requires an explicit receipt or a confirmed absence of the original override', async ({ page }) => {
  let reads = 0, writes = 0;
  await page.route(endpoint, route => {
    if (route.request().method() === 'GET') {
      reads++;
      return route.fulfill({ json: reads === 1 ? { ...pricing, overrides: [configured] } : pricing });
    }
    writes++;
    expect(route.request().method()).toBe('DELETE');
    return route.fulfill({ json: { deleted: false } });
  });
  await page.goto(url);
  await show(page);
  await price(page).click();
  await group(page).getByRole('button', { name: '恢复默认定价' }).click();
  await expect(check(page)).toBeVisible();
  await expect(group(page).getByText(/已清除手动定价/)).toHaveCount(0);
  await check(page).click();
  await expect(group(page).getByRole('status')).toContainText('已核对');
  await expect(model(page)).toHaveCount(0);
  await expect(price(page)).toBeFocused();
  expect(reads).toBe(2);
  expect(writes).toBe(1);
});

test('pricing explicit refusal retains the editable amount and does not request an extra read', async ({ page }) => {
  let reads = 0, writes = 0;
  await page.route(endpoint, route => {
    reads++;
    return route.fulfill({ json: pricing });
  });
  await page.route(endpoint + '/rate', route => {
    writes++;
    return route.fulfill({ status: 400, json: { error: '汇率修改未被接受' } });
  });
  await editRate(page);
  await saveRate(page).click();
  await expect(group(page).getByRole('alert')).toContainText('汇率修改未被接受');
  await expect(check(page)).toHaveCount(0);
  await expect(amount(page)).toHaveValue('8.25');
  await expect(saveRate(page)).toBeEnabled();
  expect(reads).toBe(1);
  expect(writes).toBe(1);
});

test('pricing keeps one write in flight while leaving the category and waits to refresh the confirmed rate', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  let reads = 0, writes = 0;
  let finish!: () => void;
  const wait = new Promise<void>(resolve => { finish = resolve; });
  await page.route(endpoint, route => {
    reads++;
    return route.fulfill({ json: reads > 1 ? { ...pricing, usdToCnyRate: 8.25 } : pricing });
  });
  await page.route(endpoint + '/rate', async route => {
    writes++;
    await wait;
    await route.fulfill({ json: { usdToCnyRate: 8.25 } });
  });
  try {
    await editRate(page);
    await saveRate(page).click();
    await expect.poll(() => writes).toBe(1);
    await expect(saveRate(page)).toBeDisabled();
    const nav = page.getByRole('navigation', { name: '设置分类' });
    await nav.getByRole('link', { name: '账户与安全', exact: true }).click();
    await nav.getByRole('link', { name: 'AI 与模型', exact: true }).click();
    await show(page);
    await expect(amount(page)).toHaveValue('8.25');
    await expect(saveRate(page)).toBeDisabled();
    expect(reads).toBe(1);
    finish();
    await expect(rate(page)).toContainText('8.25');
    await expect(rate(page)).toBeEnabled();
    await expect.poll(() => reads).toBe(2);
    expect(writes).toBe(1);
  } finally { finish(); }
});

for (const early of [true, false]) test(
  'pricing keeps a delayed refusal across refresh ' + (early ? 'before return' : 'after return'), async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  let reads = 0, writes = 0;
  let finish!: () => void;
  const wait = new Promise<void>(resolve => { finish = resolve; });
  await page.route(endpoint, route => {
    reads++;
    return route.fulfill({ json: pricing });
  });
  await page.route(endpoint + '/rate', async route => {
    writes++;
    await wait;
    await route.fulfill({ status: 400, json: { error: '汇率修改未被接受' } });
  });
  try {
    await editRate(page);
    await saveRate(page).click();
    await expect.poll(() => writes).toBe(1);
    await expect(saveRate(page)).toBeDisabled();
    const nav = page.getByRole('navigation', { name: '设置分类' });
    await nav.getByRole('link', { name: '账户与安全', exact: true }).click();
    if (early) {
      const pending = page.waitForResponse('**/api/orbit/ai-pricing/rate');
      finish();
      await (await pending).finished();
    }
    await nav.getByRole('link', { name: 'AI 与模型', exact: true }).click();
    await show(page);
    if (!early) finish();
    await expect.poll(() => reads).toBe(2);
    await expect(saveRate(page)).toBeEnabled();
    await expect(amount(page)).toHaveValue('8.25');
    await expect(group(page).getByRole('alert')).toContainText('汇率修改未被接受');
    await expect(check(page)).toHaveCount(0);
    expect(writes).toBe(1);
  } finally { finish(); }
});

async function submitFromBottom(page: Page) {
  await page.goto(url);
  await show(page);
  await price(page).click();
  await group(page).getByRole('combobox', { name: '定价方式' }).click();
  await page.getByRole('option', { name: '自定义单价', exact: true }).click();
  for (const [name, value] of [['输入单价', '1.25'], ['输出单价', '4.5']]) {
    await group(page).getByRole('spinbutton', { name, exact: true }).fill(value);
  }
  await savePrice(page).focus();
  await savePrice(page).press('Enter');
}

test('pricing keyboard user can reach an unconfirmed save from the bottom of a narrow form', async ({ page }) => {
  let reads = 0, writes = 0;
  await page.setViewportSize({ width: 320, height: 670 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await page.route(endpoint, route => {
    if (route.request().method() === 'GET') {
      reads++;
      return route.fulfill({ json: pricing });
    }
    writes++;
    return route.fulfill({ status: 202, json: {} });
  });
  await submitFromBottom(page);
  await expect(check(page)).toBeVisible();
  await diagnosticScreenshot(page, { path: test.info().outputPath('check-320.png'), animations: 'disabled' });
  await expect(check(page)).toBeFocused();
  await expect(check(page)).toBeInViewport({ ratio: 1 });
  await expect(group(page).getByRole('alert')).toBeInViewport({ ratio: 1 });
  const message = await group(page).getByText('保存结果待核对。', { exact: true }).boundingBox();
  const action = await check(page).boundingBox();
  expect(message && action && action.y - (message.y + message.height)).toBeGreaterThanOrEqual(6);
  await check(page).press('Enter');
  await expect(group(page).getByRole('alert')).toContainText('未找到相同的模型定价');
  await expect(toggle(page)).toBeFocused();
  await expect(group(page).getByRole('spinbutton', { name: '输入单价', exact: true })).toHaveValue('1.25');
  expect({ reads, writes }).toEqual({ reads: 2, writes: 1 });
});

for (const [status, title] of [[200, false], [202, false], [200, true]] as const) test(
  'pricing late write feedback respects focus moved outside the form ' + status + (title ? ' heading' : ''), async ({ page }) => {
  let finish!: () => void, writes = 0;
  const held = new Promise<void>(resolve => { finish = resolve; });
  await page.route(endpoint, route => route.fulfill({ json: pricing }));
  await page.route(endpoint + '/rate', async route => {
    writes++;
    await held;
    await route.fulfill({ status, json: { usdToCnyRate: 8.25 } });
  });
  try {
    await editRate(page);
    await saveRate(page).click();
    await expect.poll(() => writes).toBe(1);
    const elsewhere = title ? toggle(page) : group(page).getByRole('button', { name: /^最近请求/ });
    await elsewhere.focus();
    await expect(elsewhere).toBeFocused();
    finish();
    if (status === 200) await expect(rate(page)).toContainText('8.25');
    else await expect(check(page)).toBeVisible();
    await expect(elsewhere).toBeFocused();
    expect(writes).toBe(1);
  } finally { finish(); }
});

test('pricing editor brings a definite refusal into view on a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 670 });
  let writes = 0;
  await page.route(endpoint, route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: pricing });
    writes++;
    return route.fulfill({ status: 400, json: { error: '价格未被接受，请检查输入值。' } });
  });
  await submitFromBottom(page);
  const alert = group(page).getByRole('alert');
  await expect(alert).toContainText('价格未被接受');
  await expect(savePrice(page)).toBeEnabled();
  await expect(check(page)).toHaveCount(0);
  await expect(alert).toBeInViewport({ ratio: 1 });
  await expect(alert).toBeFocused();
  await expect(group(page).getByRole('spinbutton', { name: '输出单价', exact: true })).toHaveValue('4.5');
  expect(writes).toBe(1);
});
