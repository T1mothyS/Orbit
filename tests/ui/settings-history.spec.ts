import { expect, test, type Page } from '@playwright/test';
import { fixtureToken } from './auth-fixture';

const base = 'http://127.0.0.1:4187';
const draft = 'unsaved profile after a shared link';

// The settings guard now uses an in-app dialog. Keep history assertions
// after the actual user choice, including repeated back/forward jumps.
function draftPrompts(page: Page) {
  const messages: string[] = [];
  const dialog = page.getByRole('dialog', { name: '放弃未保存的修改？', exact: true });
  async function answer(choice: '继续编辑' | '放弃修改') {
    await expect(dialog).toHaveCount(1);
    await expect(dialog).toContainText('个人资料');
    await expect(dialog.getByRole('button', { name: '继续编辑' })).toBeFocused();
    messages.push(await dialog.innerText());
    await dialog.getByRole('button', { name: choice, exact: true }).click();
    await expect(page.locator('.oui-discard')).toHaveCount(0);
  }
  return { messages, dialog, answer };
}

async function editFromHome(page: Page, fragment: boolean) {
  const context = page.context();
  const token = await fixtureToken(context, 'preview-guards@example.invalid');
  await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  await context.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(base + '/');
  const menu = page.getByRole('button', { name: '个人菜单', exact: true });
  await expect(menu).toBeVisible();
  if (fragment) await page.goto(base + '/#today');
  await menu.click();
  await page.getByRole('dialog', { name: '个人菜单' }).getByRole('button', { name: '设置', exact: true }).click();
  await page.getByRole('button', { name: '展开账户与安全', exact: true }).click();
  await page.getByRole('navigation', { name: '设置分类' }).getByRole('link', { name: '个人资料', exact: true }).click();
  await page.getByRole('button', { name: /^个人背景/ }).click();
  await page.getByRole('button', { name: '编辑职业背景', exact: true }).click();
  await page.getByRole('dialog').getByRole('textbox', { name: '职业背景' }).fill(draft);
  await page.getByRole('button', { name: '保存到草稿' }).click();
  await expect(page.getByLabel('职业背景', { exact: true })).toHaveText(draft);
}

for (const [mode, fragment] of [['regular', false], ['fragment', true], ['legacy fragment', true]] as const) {
  test(`browser back cancellation protects a profile draft after a ${mode} visit`, async ({ page }) => {
    if (mode === 'legacy fragment') {
      await page.addInitScript(() => Object.defineProperty(window, 'navigation', { value: undefined }));
    }
    await editFromHome(page, fragment);
    const { messages: prompts, answer } = draftPrompts(page);
    await page.evaluate(() => history.back());
    await expect(page).toHaveURL(base + '/settings');
    await expect(page.locator('.oui-discard')).toHaveCount(0);
    expect(prompts).toEqual([]);
    await page.evaluate(() => history.back());
    await answer('继续编辑');
    await expect.poll(() => prompts.length).toBe(1);
    expect(prompts[0]).toContain('未保存的修改');
    await expect(page).toHaveURL(base + '/settings');
    await page.getByRole('navigation', { name: '设置分类' }).getByRole('link', { name: '个人资料', exact: true }).click();
    await expect(page.getByLabel('职业背景', { exact: true })).toHaveText(draft);
  });
}

for (const legacy of [false, true]) {
  test(`jumping over a fragment restores the exact dirty entry (legacy ${legacy})`, async ({ page }) => {
    if (legacy) await page.addInitScript(() => Object.defineProperty(window, 'navigation', { value: undefined }));
    await editFromHome(page, true);
    const { messages: prompts, answer } = draftPrompts(page);
    const before = await page.evaluate(() => [history.state.key, history.length]);
    await page.evaluate(() => history.go(-3));
    await answer('继续编辑');
    await expect.poll(() => prompts.length).toBe(1);
    await expect(page).toHaveURL(base + '/settings/account/profile');
    await expect(page.getByLabel('职业背景', { exact: true })).toHaveText(draft);
    expect(await page.evaluate(() => [history.state.key, history.length])).toEqual(before);
    await page.evaluate(() => history.go(-2));
    await answer('放弃修改');
    await expect(page).toHaveURL(base + '/#today');
    await expect(page.getByRole('button', { name: '个人菜单', exact: true })).toBeVisible();
    expect(prompts).toHaveLength(2);
    await page.evaluate(() => history.go(2));
    await expect(page).toHaveURL(base + '/settings/account/profile');
    await page.getByRole('button', { name: /^个人背景/ }).click();
    await expect(page.getByLabel('职业背景', { exact: true })).not.toHaveText(draft);
  });
}

test('system back keeps the profile draft until the user agrees to leave settings', async ({ page }) => {
  await editFromHome(page, true);
  await page.setViewportSize({ width: 390, height: 844 });
  const back = () => page.evaluate(() => window.__orbitHandleBack?.('system'));
  const { messages: prompts, answer } = draftPrompts(page);
  expect(await back()).toBe('handled');
  await expect(page).toHaveURL(base + '/settings');
  await expect(page.getByRole('heading', { name: '设置', exact: true }).first()).toBeVisible();
  await expect(page.locator('.oui-discard')).toHaveCount(0);
  expect(prompts).toHaveLength(0);
  expect(await back()).toBe('handled');
  await answer('继续编辑');
  await expect.poll(() => prompts.length).toBe(1);
  await expect(page).toHaveURL(base + '/settings');
  expect(await back()).toBe('handled');
  await answer('放弃修改');
  await expect(page).toHaveURL(base + '/');
  expect(prompts).toHaveLength(2);
  expect(prompts.every(value => value.includes('未保存的修改'))).toBe(true);
});

for (const legacy of [false, true]) {
  test(`a native fragment inside settings retains a dirty profile (legacy ${legacy})`, async ({ page }) => {
    if (legacy) await page.addInitScript(() => Object.defineProperty(window, 'navigation', { value: undefined }));
    await editFromHome(page, false);
    const { messages: prompts, answer } = draftPrompts(page);
    const url = base + '/settings/account/profile#background';
    await page.goto(url);
    await expect(page).toHaveURL(url);
    const entry = await page.evaluate(() => [history.state, history.length]);
    expect(JSON.stringify(entry)).not.toContain(draft);
    await expect(page.locator('.oui-discard')).toHaveCount(0);
    expect(prompts).toEqual([]);
    await page.evaluate(() => history.go(-3));
    await answer('继续编辑');
    await expect.poll(() => prompts.length).toBe(1);
    await expect(page).toHaveURL(url);
    await expect(page.getByLabel('职业背景', { exact: true })).toHaveText(draft);
    expect(await page.evaluate(() => [history.state, history.length])).toEqual(entry);
    await page.evaluate(() => history.back());
    await expect(page).toHaveURL(base + '/settings/account/profile');
    await page.evaluate(() => history.forward());
    await expect(page).toHaveURL(url);
    await page.evaluate(() => history.go(-3));
    await answer('继续编辑');
    await expect.poll(() => prompts.length).toBe(2);
    await expect(page).toHaveURL(url);
    await expect(page.getByLabel('职业背景', { exact: true })).toHaveText(draft);
  });
}

for (const legacy of [false, true]) {
  test(`replacing a fragment does not add an extra step when restoring drafts (legacy ${legacy})`, async ({ page }) => {
    if (legacy) await page.addInitScript(() => Object.defineProperty(window, 'navigation', { value: undefined }));
    await editFromHome(page, true);
    const { messages: prompts, answer } = draftPrompts(page);
    const length = await page.evaluate(() => history.length);
    await page.evaluate(() => location.replace('#background'));
    const url = base + '/settings/account/profile#background';
    await expect(page).toHaveURL(url);
    expect(await page.evaluate(() => history.length)).toBe(length);
    await page.evaluate(() => history.go(-3));
    await answer('继续编辑');
    await expect.poll(() => prompts.length).toBe(1);
    await expect(page).toHaveURL(url);
    await expect(page.getByLabel('职业背景', { exact: true })).toHaveText(draft);
    expect(await page.evaluate(() => history.length)).toBe(length);
  });
}

for (const action of ['replace', 'push'] as const) {
  test(`legacy ${action} with a forward entry restores the dirty hash and browser stack`, async ({ page }) => {
    await page.addInitScript(() => Object.defineProperty(window, 'navigation', { value: undefined }));
    await editFromHome(page, false);
    const { messages: prompts, answer } = draftPrompts(page);
    const length = await page.evaluate(() => history.length);
    await page.evaluate(() => history.back());
    await expect(page).toHaveURL(base + '/settings');
    await page.evaluate(method => {
      if (method === 'replace') location.replace('#details');
      else location.hash = 'details';
    }, action);
    const url = base + '/settings#details';
    await expect(page).toHaveURL(url);
    expect(await page.evaluate(() => history.length)).toBe(length);
    const entry = await page.evaluate(() => history.state);
    await page.evaluate(() => history.go(-1));
    if (action === 'push') {
      await expect(page).toHaveURL(base + '/settings');
      await expect(page.locator('.oui-discard')).toHaveCount(0);
      expect(prompts).toHaveLength(0);
      await page.evaluate(() => history.forward());
      await expect(page).toHaveURL(url);
      await page.evaluate(() => history.go(-2));
    }
    await answer('继续编辑');
    await expect.poll(() => prompts.length).toBe(1);
    await expect(page).toHaveURL(url);
    expect(await page.evaluate(() => history.state)).toEqual(entry);
    expect(await page.evaluate(() => history.length)).toBe(length);
    if (action === 'replace') {
      await page.evaluate(() => history.forward());
      await expect(page).toHaveURL(base + '/settings/account/profile');
    } else {
      await page.getByRole('navigation', { name: '设置分类' }).getByRole('link', { name: '个人资料', exact: true }).click();
    }
    await expect(page.getByLabel('职业背景', { exact: true })).toHaveText(draft);
    expect(prompts).toHaveLength(1);
  });
}

test('legacy empty fragment still protects the profile on a multi-entry jump', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, 'navigation', { value: undefined }));
  await editFromHome(page, false);
  const { messages: prompts, answer } = draftPrompts(page);
  const url = base + '/settings/account/profile#';
  await page.evaluate(() => location.assign('#'));
  await expect.poll(() => page.evaluate(() => location.href)).toBe(url);
  await page.evaluate(() => history.go(-3));
  await answer('继续编辑');
  await expect.poll(() => prompts.length).toBe(1);
  await expect.poll(() => page.evaluate(() => location.href)).toBe(url);
  await expect(page.getByLabel('职业背景', { exact: true })).toHaveText(draft);
});

test('legacy replace must not alias the next non-settings page on forward', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, 'navigation', { value: undefined }));
  await editFromHome(page, false);
  const { messages: prompts, answer } = draftPrompts(page);
  await page.evaluate(() => new Promise<void>(resolve => {
    history.pushState({ key: 'next-help', idx: history.state.idx + 1 }, '', '/help');
    window.addEventListener('popstate', () => resolve(), { once: true });
    history.back();
  }));
  await page.evaluate(() => location.replace('#details'));
  const url = base + '/settings/account/profile#details';
  await expect(page).toHaveURL(url);
  await page.evaluate(() => history.forward());
  await answer('继续编辑');
  await expect.poll(() => prompts.length).toBe(1);
  await expect(page).toHaveURL(url);
  await expect(page.getByLabel('职业背景', { exact: true })).toHaveText(draft);
});

for (const legacy of [false, true]) {
  test(`a full browser stack restores the dirty fragment after index eviction (legacy ${legacy})`, async ({ page }) => {
    await page.addInitScript(hideNavigation => {
      if (hideNavigation) Object.defineProperty(window, 'navigation', { value: undefined });
      if (window.top === window && location.pathname === '/') {
        for (let i = 0; i < 55; ++i) history.pushState({ idx: i, key: 'earlier-' + i }, '');
      }
    }, legacy);
    await editFromHome(page, false);
    const { messages: prompts, answer } = draftPrompts(page);
    await page.evaluate(() => location.assign('#details'));
    const url = base + '/settings/account/profile#details';
    await expect(page).toHaveURL(url);
    const before = await page.evaluate(() => [history.length, history.state]);
    await page.evaluate(() => history.go(-3));
    await answer('继续编辑');
    await expect.poll(() => prompts.length).toBe(1);
    await expect(page).toHaveURL(url);
    await expect(page.getByLabel('职业背景', { exact: true })).toHaveText(draft);
    expect(await page.evaluate(() => [history.length, history.state])).toEqual(before);
  });
}

test('a full browser stack also protects ordinary Settings pushes', async ({ page }) => {
  await page.addInitScript(() => {
    if (window.top === window && location.pathname === '/') {
      for (let i = 0; i < 55; ++i) history.pushState({ idx: i, key: 'before-' + i }, '');
    }
  });
  await editFromHome(page, false);
  const { messages: prompts, answer } = draftPrompts(page);
  await page.getByRole('navigation', { name: '设置分类' }).getByRole('link', { name: '账户与安全', exact: true }).click();
  await expect(page).toHaveURL(base + '/settings/account');
  const before = await page.evaluate(() => [history.length, history.state.key]);
  await page.evaluate(() => history.go(-3));
  await answer('继续编辑');
  await expect.poll(() => prompts.length).toBe(1);
  await expect(page).toHaveURL(base + '/settings/account');
  expect(await page.evaluate(() => [history.length, history.state.key])).toEqual(before);
  await page.getByRole('navigation', { name: '设置分类' }).getByRole('link', { name: '个人资料', exact: true }).click();
  await expect(page.getByLabel('职业背景', { exact: true })).toHaveText(draft);
});
