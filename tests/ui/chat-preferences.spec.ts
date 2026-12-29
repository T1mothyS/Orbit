import { test, expect, type Page, type BrowserContext, type Route } from '@playwright/test';
import { fixtureToken } from './auth-fixture';
import { diagnosticScreenshot } from './visual-check';

const base = 'http://127.0.0.1:4187';

async function preferences(context: BrowserContext, page: Page, respond: (route: Route) => Promise<void>, width = 390) {
  const token = await fixtureToken(context, 'preview-guards@example.invalid');
  await context.addInitScript(({ token, theme }) => {
    localStorage.setItem('aicalendar_token', token);
    localStorage.setItem('theme', theme);
  }, { token, theme: width === 320 ? 'dark' : 'light' });
  await context.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
  await page.setViewportSize({ width, height: width < 768 ? 600 : 900 });
  await page.route('**/api/orbit/requests', route => route.abort());
  await page.route('**/api/orbit/preferences', respond);
  await page.goto(base + '/assistant');
  const input = page.getByRole('textbox', { name: 'AI 助手输入框' });
  await expect(input).toBeVisible();
  await input.fill('未发送的草稿');
  const more = page.getByRole('button', { name: '更多功能', exact: true });
  await more.click();
  const menu = page.getByRole('dialog', { name: '更多功能' });
  const option = menu.getByRole('button', { name: /自动检索知识库/ });
  await expect(option).toBeVisible();
  return { input, menu, option, more };
}

test('a failed knowledge preference never reports off and recovers by GET alone', async ({ context, page }) => {
  let available = false;
  const writes: unknown[] = [];
  const { menu, input, option } = await preferences(context, page, route => {
    if (route.request().method() !== 'GET') {
      writes.push(route.request().postDataJSON());
      return route.abort();
    }
    return route.fulfill({ json: available ? { autoKnowledge: true } : { autoKnowledge: false, success: false } });
  }, 320);
  await expect(option).toBeDisabled();
  await expect(option).not.toContainText('已关闭');
  await expect(option).not.toHaveAttribute('aria-pressed', 'false');
  await expect(menu.getByRole('button', { name: '重试', exact: true })).toBeVisible();
  await expect(menu.getByRole('button', { name: /图片与文件/ })).toBeEnabled();
  expect(await menu.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await diagnosticScreenshot(page, { path: test.info().outputPath('knowledge-read-320.png'), animations: 'disabled' });
  available = true;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(option).toHaveAttribute('aria-pressed', 'true');
  await expect(option).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(input).toHaveValue('未发送的草稿');
  expect(writes).toEqual([]);
});

test('an incomplete preference receipt cannot claim enabled or invite an immediate second write', async ({ context, page }) => {
  let retry = false;
  const writes: unknown[] = [];
  const { menu, option } = await preferences(context, page, route => {
    if (route.request().method() === 'PATCH') {
      writes.push(route.request().postDataJSON());
      return route.fulfill({ json: { success: false } });
    }
    return route.fulfill({ status: writes.length && !retry ? 206 : 200, json: { autoKnowledge: !!writes.length } });
  });
  await expect(option).toHaveAttribute('aria-pressed', 'false');
  await option.press('Enter');
  const reload = menu.getByRole('button', { name: '重试', exact: true });
  await expect(reload).toBeVisible();
  await expect(option).toBeDisabled();
  await expect(option).not.toContainText('已开启');
  await expect(menu).toContainText('上次读取于');
  retry = true;
  await reload.press('Enter');
  await expect(option).toHaveAttribute('aria-pressed', 'true');
  await expect(option).toBeEnabled();
  expect(writes).toEqual([{ autoKnowledge: true }]);
});

test('a late first preference cannot be changed before it has loaded', async ({ context, page }) => {
  let finish!: () => void;
  const gate = new Promise<void>(resolve => { finish = resolve; });
  const writes: unknown[] = [];
  try {
    const { option } = await preferences(context, page, async route => {
      if (route.request().method() === 'GET') {
        await gate;
        return route.fulfill({ json: { autoKnowledge: true } });
      }
      writes.push(route.request().postDataJSON());
      return route.fulfill({ json: { success: true } });
    }, 1440);
    await expect(option).toBeDisabled();
    await expect(option).not.toContainText('已关闭');
    finish();
    await expect(option).toHaveAttribute('aria-pressed', 'true');
    await expect(option).toBeEnabled();
    expect(writes).toEqual([]);
  } finally {
    finish();
  }
});

for (const width of [320, 1440]) {
  test(`composer verifies the same preference from menu and chip, even with held keys at ${width}`, async ({ context, page }) => {
    const writes: unknown[] = [];
    let stored = false, reads = 0;
    const { input, menu, option } = await preferences(context, page, route => {
      if (route.request().method() === 'GET') {
        reads++;
        return route.fulfill({ json: { aiSelection: null, autoKnowledge: stored } });
      }
      expect(route.request().method()).toBe('PATCH');
      const body = route.request().postDataJSON();
      writes.push(body);
      stored = body.autoKnowledge;
      return route.fulfill({ json: { success: true } });
    }, width);
    await expect(option).toHaveAttribute('aria-pressed', 'false');
    const before = reads;
    await option.focus();
    try {
      await page.keyboard.down('Enter');
      await expect(option).toHaveAttribute('aria-pressed', 'true');
      await expect(option).toBeEnabled();
      await page.keyboard.down('Enter');
    } finally { await page.keyboard.up('Enter'); }
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    const chip = page.getByRole('button', { name: '关闭自动检索知识库' });
    await expect(chip).toBeInViewport({ ratio: 1 });
    await expect(chip).toContainText('知识库已开启');
    await page.evaluate(() => document.fonts.ready);
    const box = (await chip.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    await diagnosticScreenshot(page, { path: test.info().outputPath(`chip-${width}.png`), animations: 'disabled' });
    expect(writes).toEqual([{ autoKnowledge: true }]);
    expect(reads).toBeGreaterThan(before);
    const enabledReads = reads;
    await chip.press('Enter');
    await expect(chip).toHaveCount(0);
    // During verification the chip stays visible with a different accessible name.
    await expect(page.locator('.orbit-knowledge-chip')).toHaveCount(0);
    await expect(input).toHaveValue('未发送的草稿');
    expect(writes).toEqual([{ autoKnowledge: true }, { autoKnowledge: false }]);
    expect(reads).toBeGreaterThan(enabledReads);
    await page.getByRole('button', { name: '更多功能', exact: true }).click();
    await expect(option).toHaveAttribute('aria-pressed', 'false');
    await expect(option).toBeEnabled();
  });
}

test('composer discloses a mismatched readback without losing the draft or disabling attachments', async ({ context, page }) => {
  const writes: unknown[] = [];
  const { input, menu, option } = await preferences(context, page, route => {
    if (route.request().method() === 'GET') {
      return route.fulfill({ json: { aiSelection: null, autoKnowledge: false } });
    }
    writes.push(route.request().postDataJSON());
    return route.fulfill({ json: { success: true } });
  }, 320);
  await expect(option).toHaveAttribute('aria-pressed', 'false');
  await option.press('Enter');
  await expect(menu.getByRole('alert')).toContainText('当前设置与选择不同');
  await expect(option).toHaveAttribute('aria-pressed', 'false');
  await expect(menu.getByRole('button', { name: /图片与文件/ })).toBeEnabled();
  expect(await menu.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(input).toHaveValue('未发送的草稿');
  await expect(page.getByText(/当前设置与选择不同/)).toBeVisible();
  expect(writes).toEqual([{ autoKnowledge: true }]);
});

for (const control of ['menu', 'chip'] as const) {
  test(`a pending preference readback has no stale pressed state or action name in the ${control}`, async ({ context, page }) => {
    let written = false, writes = 0;
    let release!: () => void;
    const wait = new Promise<void>(resolve => { release = resolve; });
    try {
      const { option, menu, input } = await preferences(context, page, async route => {
        if (route.request().method() === 'PATCH') {
          written = true;
          writes++;
          expect(route.request().postDataJSON()).toEqual({ autoKnowledge: false });
          return route.fulfill({ json: { success: true } });
        }
        if (written) await wait;
        return route.fulfill({ json: { aiSelection: null, autoKnowledge: !written } });
      }, 320);
      await expect(option).toHaveAttribute('aria-pressed', 'true');
      const chip = page.getByRole('button', { name: '关闭自动检索知识库' });
      const readback = page.waitForRequest(req => written && req.method() === 'GET' && req.url() === base + '/api/orbit/preferences');
      if (control === 'chip') {
        await page.keyboard.press('Escape');
        await expect(menu).toHaveCount(0);
        await chip.press('Enter');
      } else await option.press('Enter');
      await readback;
      if (control === 'chip') {
        await expect(chip).toHaveCount(0);
        await expect(page.getByRole('button', { name: '核对检索设置', exact: true })).toBeDisabled();
      } else {
        await expect(option).toBeDisabled();
        await expect(option).toContainText('核对中');
        expect(await option.getAttribute('aria-pressed')).toBeNull();
      }
      release();
      if (control === 'menu') {
        await expect(option).toHaveAttribute('aria-pressed', 'false');
        await page.keyboard.press('Escape');
        await expect(menu).toHaveCount(0);
      }
      await expect(page.locator('.orbit-knowledge-chip')).toHaveCount(0);
      await expect(input).toHaveValue('未发送的草稿');
      expect(writes).toBe(1);
    } finally { release(); }
  });
}
