import { expect, test, type Page } from '@playwright/test';
import { fixtureToken } from './auth-fixture';
import { diagnosticScreenshot } from './visual-check';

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

test('an immediate history jump after fragment replacement keeps the discard decision', async ({ page }) => {
  await editFromHome(page, true);
  const { answer } = draftPrompts(page);
  const length = await page.evaluate(() => {
    const before = history.length;
    location.replace('#background');
    history.go(-3);
    return before;
  });
  await answer('继续编辑');
  await expect(page).toHaveURL(base + '/settings/account/profile#background');
  await expect(page.getByLabel('职业背景', { exact: true })).toHaveText(draft);
  expect(await page.evaluate(() => history.length)).toBe(length);
});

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

for (const [label, path, id, width] of [
  ['知识库导出', '/settings/library', 'library-full-export', 320],
  ['知识库发布设置', '/settings/library', 'setting-library-16152wn', 768],
  ['日报接收设置', '/settings/reports/delivery', 'setting-daily-report-16vp9eg', 1440],
] as const) {
  test('related Settings keep the profile draft and focus the target via ' + label, async ({ page }) => {
    await page.emulateMedia({ colorScheme: width === 768 ? 'dark' : 'light' });
    await editFromHome(page, false);
    await page.setViewportSize({ width, height: 780 });
    const dialog = draftPrompts(page);
    const link = page.getByRole('navigation', { name: '相关设置' }).getByRole('link', { name: label, exact: true });
    await link.focus();
    await page.keyboard.press('Enter');
    await expect(dialog.dialog).toHaveCount(0);
    await expect(page).toHaveURL(base + path + '?settings=' + id);
    await expect(page.locator('#' + id)).toBeInViewport();
    await expect.poll(() => page.evaluate(key => document.activeElement?.closest('#' + key) != null, id)).toBe(true);
    await page.evaluate(() => document.fonts.ready);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await diagnosticScreenshot(page, { path: test.info().outputPath('related-' + width + '.png'), animations: 'disabled' });
    await page.goBack();
    await expect(page).toHaveURL(base + '/settings/account/profile');
    const field = page.getByLabel('职业背景', { exact: true });
    if (!(await field.isVisible())) await page.getByRole('button', { name: /^个人背景/ }).click();
    await expect(field).toHaveText(draft);
    if (width < 768) await page.getByRole('link', { name: '返回设置', exact: true }).filter({ visible: true }).click();
    await page.getByRole('link', { name: '返回主应用', exact: true }).filter({ visible: true }).click();
    await dialog.answer('继续编辑');
    await expect(page).toHaveURL(base + (width < 768 ? '/settings' : '/settings/account/profile'));
    expect(dialog.messages).toHaveLength(1);
  });
}

test('related Settings keep the original main route after refresh and return keyboard focus', async ({ page, context }) => {
  const token = await fixtureToken(context, 'preview-guards@example.invalid');
  await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  await context.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
  await page.setViewportSize({ width: 390, height: 844 });
  const source = base + '/checkin?view=history';
  await page.goto(source);
  const menu = page.getByRole('button', { name: '个人菜单', exact: true });
  await menu.click();
  await page.getByRole('dialog', { name: '个人菜单' }).getByRole('button', { name: '设置', exact: true }).click();
  await page.getByRole('navigation', { name: '设置入口' }).getByRole('link', { name: '日报', exact: true }).click();
  const related = page.getByRole('navigation', { name: '相关设置' });
  await related.getByRole('link', { name: /^编辑个人资料/ }).click();
  await expect(page).toHaveURL(base + '/settings/account/profile');
  await page.reload();
  await related.getByRole('link', { name: '日报接收设置', exact: true }).click();
  await expect(page).toHaveURL(base + '/settings/reports/delivery?settings=setting-daily-report-16vp9eg');
  await page.getByRole('link', { name: '返回设置', exact: true }).filter({ visible: true }).click();
  const exit = page.getByRole('link', { name: '返回主应用', exact: true }).filter({ visible: true });
  await expect(exit).toHaveAttribute('href', '/checkin?view=history');
  await exit.click();
  await expect(page).toHaveURL(source);
  await expect(menu).toBeFocused();
});

for (const legacy of [false, true]) {
  test(`a second back within Settings retires the blocked jump and keeps the profile draft (legacy ${legacy})`, async ({ page }) => {
    if (legacy) await page.addInitScript(() => Object.defineProperty(window, 'navigation', { value: undefined }));
    await editFromHome(page, true);
    const before = await page.evaluate(() => [history.state.key, history.length]);
    const { dialog, answer } = draftPrompts(page);
    await page.evaluate(() => history.go(-2));
    await expect(dialog.getByRole('button', { name: '继续编辑' })).toBeFocused();
    await expect(page).toHaveURL(base + '/settings/account/profile');

    // The user chose a different destination while the earlier dialog was open.
    await page.evaluate(() => history.back());
    await expect(page).toHaveURL(base + '/settings');
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('heading', { name: '设置', exact: true }).first()).toBeFocused();
    await page.evaluate(() => history.forward());
    await expect(page).toHaveURL(base + '/settings/account/profile');
    await expect(page.getByLabel('职业背景', { exact: true })).toHaveText(draft);
    expect(await page.evaluate(() => [history.state.key, history.length])).toEqual(before);

    // A subsequent request to leave has its own confirmation and destination.
    await page.evaluate(() => history.go(-2));
    await answer('放弃修改');
    await expect(page).toHaveURL(base + '/#today');
  });

  test(`a forward within Settings also retires an earlier leave confirmation (legacy ${legacy})`, async ({ page }) => {
    if (legacy) await page.addInitScript(() => Object.defineProperty(window, 'navigation', { value: undefined }));
    await editFromHome(page, false);
    const { dialog, answer } = draftPrompts(page);
    await page.evaluate(() => history.back());
    await expect(page).toHaveURL(base + '/settings');
    await page.evaluate(() => history.back());
    await expect(dialog.getByRole('button', { name: '继续编辑' })).toBeFocused();
    await page.evaluate(() => history.forward());
    await expect(page).toHaveURL(base + '/settings/account/profile');
    await expect(dialog).toHaveCount(0);
    await expect(page.getByLabel('职业背景', { exact: true })).toHaveText(draft);
    await page.evaluate(() => history.go(-2));
    await answer('继续编辑');
    await expect(page).toHaveURL(base + '/settings/account/profile');
    await expect(page.getByLabel('职业背景', { exact: true })).toHaveText(draft);
  });
}

test('a second blocked jump keeps the current leave confirmation and can be cancelled', async ({ page }) => {
  await editFromHome(page, false);
  await page.setViewportSize({ width: 390, height: 844 });
  const { dialog, answer } = draftPrompts(page);
  await page.evaluate(() => history.go(-2));
  await expect(dialog.getByRole('button', { name: '继续编辑' })).toBeFocused();
  const second = page.waitForEvent('framenavigated', frame => frame === page.mainFrame() && frame.url() === base + '/');
  await page.evaluate(() => history.go(-2));
  await second;
  await expect(page).toHaveURL(base + '/settings/account/profile');
  await diagnosticScreenshot(page, { path: test.info().outputPath('repeated-leave.png'), animations: 'disabled' });
  await answer('继续编辑');
  await expect(page.getByLabel('职业背景', { exact: true })).toHaveText(draft);
});

for (const width of [390, 1440]) {
  test('statistics search focuses the requested tab and keeps other drafts at ' + width, async ({ page }) => {
    await page.emulateMedia({ colorScheme: width === 390 ? 'dark' : 'light' });
    await editFromHome(page, false);
    await page.setViewportSize({ width, height: 780 });
    const prompt = draftPrompts(page);
    for (const [label, path, id] of [
      ['默认统计筛选', '/settings/statistics', 'statistics-filters'],
      ['已保存报告', '/settings/statistics/history', 'statistics-history'],
    ]) {
      if (width < 768) await page.getByRole('button', { name: '搜索设置', exact: true }).click();
      const search = page.getByRole('combobox', { name: '搜索设置' });
      await search.fill(label);
      await expect(page.getByRole('option').first()).toContainText(label);
      await search.press('Enter');
      await expect(page).toHaveURL(base + path + '?settings=' + id);
      await expect(prompt.dialog).toHaveCount(0);
      const target = page.locator('#' + id);
      await expect(target).toBeFocused();
      await expect(target).toBeInViewport();
      await expect(target).toHaveRole('region');
      if (id === 'statistics-history') {
        await expect(page.getByText('正在读取报告…')).toHaveCount(0);
        await expect(target).toBeFocused();
        await page.evaluate(() => document.fonts.ready);
        await diagnosticScreenshot(page, { path: test.info().outputPath('statistics-search-' + width + '.png'), animations: 'disabled' });
      }
    }
    await page.goBack();
    await expect(page.locator('#statistics-filters')).toBeFocused();
    await page.goBack();
    await expect(page).toHaveURL(base + '/settings/account/profile');
    const field = page.getByLabel('职业背景', { exact: true });
    if (!(await field.isVisible())) await page.getByRole('button', { name: /^个人背景/ }).click();
    await expect(field).toHaveText(draft);
  });
}

for (const [legacy, expected, origin, width] of [
  ['/reports/settings', '/settings/reports', '/reports', 390],
  ['/library/settings', '/settings/library', '/library', 1440],
  ['/library/preferences', '/settings/reports', '/reports', 390],
  ['/reports/settings/', '/settings/reports', '/reports', 320],
  ['/library/settings/', '/settings/library', '/library', 768],
  ['/library/preferences/', '/settings/reports', '/reports', 390],
  ['/Library/Settings', '/settings/library', '/library', 1440],
  ['/library/preferences/?settings=statistics-filters', '/settings/statistics?settings=statistics-filters', '/reports', 390],
  ['/library/%70references?settings=statistics-filters', '/settings/statistics?settings=statistics-filters', '/reports', 390],
  ['/reports/settings/?settings=settings-report-personalization', '/settings/reports?settings=settings-report-personalization', '/reports', 1440],
] as const) {
  test('a saved module link still returns to the application from ' + legacy, async ({ page, context }) => {
    const token = await fixtureToken(context, 'preview-guards@example.invalid');
    await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
    await context.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
    await page.setViewportSize({ width, height: 780 });
    await page.goto(base + legacy);
    await expect(page).toHaveURL(base + expected);
    const back = page.getByRole('link', { name: '返回设置', exact: true }).filter({ visible: true });
    await back.click();
    await expect(page).toHaveURL(base + '/settings');
    const exit = page.getByRole('link', { name: '返回主应用', exact: true }).filter({ visible: true });
    await expect(exit).toHaveAttribute('href', origin, { timeout: 2500 });
    await exit.click();
    await expect(page).toHaveURL(base + origin);
    await expect(page.getByRole('button', { name: '个人菜单', exact: true })).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  });
}

test.describe('settings tab navigation', () => {
  test.use({ hasTouch: true });

  for (const [from, first, to, second] of [
    ['/settings/account', '账号管理', '/settings/account/profile', '个人资料'],
    ['/settings/reports', '个性化', '/settings/reports/delivery', '接收与邮件'],
    ['/settings/statistics', '默认筛选', '/settings/statistics/history', '已保存报告'],
  ] as const) {
    for (const [gesture, width] of [['click', 1440], ['tap', 390], ['arrow', 768]] as const) {
      test(gesture + ' opens ' + second + ' in one history step', async ({ page, context }) => {
        const token = await fixtureToken(context, 'preview-guards@example.invalid');
        await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
        await context.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
        await page.setViewportSize({ width, height: 900 });
        await page.goto(base + from);
        const tab = (name: string) => page.getByRole('tab', { name, exact: true });
        const position = () => page.evaluate(() => ({ key: history.state.key, index: history.state.idx }));
        await expect(tab(first)).toHaveAttribute('aria-selected', 'true');
        const initial = await position();
        if (gesture === 'arrow') await tab(first).press('ArrowRight');
        else if (gesture === 'tap') await tab(second).tap();
        else await tab(second).click();
        await expect(page).toHaveURL(base + to);
        await expect(tab(second)).toHaveAttribute('aria-selected', 'true');
        const target = await position();
        expect.soft(target.index).toBe(initial.index + 1);
        await page.evaluate(() => history.back());
        await expect(page).toHaveURL(base + from, { timeout: 2500 });
        await expect(tab(first)).toHaveAttribute('aria-selected', 'true');
        expect(await position()).toEqual(initial);
        await page.evaluate(() => history.forward());
        await expect(page).toHaveURL(base + to);
        await expect(tab(second)).toHaveAttribute('aria-selected', 'true');
        expect(await position()).toEqual(target);
      });
    }
  }
});
