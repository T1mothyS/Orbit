import { diagnosticScreenshot } from './visual-check';
import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';
import sharp from 'sharp';
import { fixtureToken } from './auth-fixture';

const base = 'http://127.0.0.1:4187';
const noteText = '这是一条用于检查移动记事排版的合成记事。';
const notes = Array.from({ length: 12 }, (_, index) => ({
  id: 'phase-b-note-' + index, content: index === 4 ? noteText.repeat(18) : noteText + (index + 1),
  completed: false, completedAt: null, color: 'slate', linkedScheduleIds: [], images: [],
  createdAt: new Date(Date.UTC(2026, 11, 7, 10, -index)).toISOString(),
  updatedAt: new Date(Date.UTC(2026, 11, 7, 10, -index)).toISOString(),
}));

async function signIn(context: BrowserContext, theme = 'light') {
  const token = await fixtureToken(context, 'preview-guards@example.invalid');
  await context.addInitScript(({ token, theme }) => {
    localStorage.setItem('aicalendar_token', token);
    localStorage.setItem('theme', theme);
  }, { token, theme });
}

async function confirmProfileExit(page: Page, discard: boolean) {
  const guard = page.getByRole('dialog', { name: '放弃未保存的修改？', exact: true });
  await expect(guard).toHaveCount(1);
  await expect(guard).toContainText('返回主应用会丢弃以下未保存的修改：个人资料');
  await expect(guard.getByRole('button', { name:'继续编辑' })).toBeFocused();
  await guard.getByRole('button', { name:discard ? '放弃修改' : '继续编辑', exact:true }).click();
  await expect(guard).toBeHidden();
}

async function withNotes(page: Page, items = notes) {
  await page.route('**/api/note-items', route => route.fulfill({ json: { items } }));
}

const noteToggle = (page: Page) => page.getByRole('button', { name: '打开 AI 记事板', exact: true });
const board = (page: Page) => page.locator('.note-board-drawer');
const back = (page: Page) => page.evaluate(() => window.__orbitHandleBack?.());

async function position(locator: Locator) {
  await expect(locator).toBeVisible();
  return (await locator.boundingBox())!;
}

async function swipe(page: Page, x: number, y: number, dx: number, dy: number, during?: () => Promise<void>) {
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    for (const fraction of [0.35, 0.6, 1]) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + dx * fraction, y: y + dy * fraction }] });
    }
    await during?.();
  } finally {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await cdp.detach();
  }
}

async function trackRelease(surface: Locator, axis: 0 | 1, shade: string, origin = 0, pseudo?: string) {
  // Observe the browser independently, before touchEnd. Measure before finish listeners navigate.
  const handle = await surface.evaluateHandle((element, { axis, shade, origin, pseudo }) => {
    const layer = document.querySelector(shade)!;
    const frames: { offset: number; blur: number }[] = [];
    const measure = () => {
      const rect = element.getBoundingClientRect();
      const offset = (axis === 0 ? rect.x : rect.y) - origin;
      const blur = parseFloat(getComputedStyle(layer, pseudo).backdropFilter.match(/blur\(([^p]+)px\)/)?.[1] ?? '0');
      return { offset, blur };
    };
    const done = new Promise<{ frames: typeof frames; ended: boolean }>(resolve => {
      const before = new Set(element.getAnimations());
      let flight: CSSTransition | undefined;
      let frame: number;
      let settled = false;
      const exiting = () => element.isConnected && element.hasAttribute('data-orbit-exiting');
      const finish = (ended = false) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        cancelAnimationFrame(frame);
        observer.disconnect();
        resolve({ frames, ended });
      };
      const identify = () => {
        if (!exiting()) return;
        const matches = element.getAnimations().filter((a): a is CSSTransition =>
          a instanceof CSSTransition && a.transitionProperty === 'translate' &&
          a.effect instanceof KeyframeEffect && a.effect.target === element && !a.effect.pseudoElement);
        if (matches.length > 1 || (flight && matches.some(a => a !== flight))) return finish();
        if (flight || !matches.length || before.has(matches[0])) return;
        flight = matches[0];
        flight.finished.then(result => {
          if (settled) return;
          if (result !== flight || result.playState !== 'finished' || !exiting() ||
              !(result.effect instanceof KeyframeEffect) || result.effect.target !== element ||
              typeof result.currentTime !== 'number' || result.currentTime + 0.01 < Number(result.effect.getComputedTiming().endTime)) return finish();
          frames.push(measure());
          finish(true);
        }, () => finish());
      };
      const observer = new MutationObserver(() => {
        if (flight && !exiting()) finish();
        else identify();
      });
      observer.observe(element, { attributes: true, attributeFilter: ['data-orbit-exiting'] });
      const timer = window.setTimeout(() => finish(), 1000);
      const sample = () => {
        if (!element.isConnected || (flight && !exiting())) return finish();
        if (exiting()) {
          identify();
          if (settled) return;
          if (flight) frames.push(measure());
        }
        frame = requestAnimationFrame(sample);
      };
      frame = requestAnimationFrame(sample);
    });
    return { done };
  }, { axis, shade, origin, pseudo });
  return async () => {
    try { return await handle.evaluate(result => result.done); }
    finally { await handle.dispose(); }
  };
}

function expectContinuous({ frames, ended }: { frames: { offset: number; blur: number }[]; ended: boolean }, releasedAt: number, destination: number) {
  expect(ended, 'translate must finish on the connected, exiting surface').toBe(true);
  expect(frames.length - 1).toBeGreaterThan(2); // Keep three rAF samples in addition to the endpoint.
  expect(frames[0].offset).toBeGreaterThanOrEqual(releasedAt - 1);
  expect(frames.at(-1)!.offset).toBeGreaterThan(destination - 8);
  if (destination === 390) expect(frames.at(-1)!.offset).toBeCloseTo(390, 0);
  expect(frames.at(-1)!.blur).toBeLessThan(0.4);
  for (let index = 1; index < frames.length; index++) {
    expect(frames[index].offset).toBeGreaterThanOrEqual(frames[index - 1].offset - 1);
    expect(frames[index].blur).toBeLessThanOrEqual(frames[index - 1].blur + 0.1);
  }
}

test.describe('Phase G motion', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: 'no-preference' });

  test('keeps Settings follow-through, draft guard and arrival cleanup continuous', async ({ page, context }) => {
    await signIn(context, 'dark');
    await page.goto(base + '/settings');
    const workspace = page.locator('.settings-workspace');
    const glass = page.locator('.orbit-back-depth-glass');
    const header = page.locator('.settings-workspace .secondary-page-header');
    const category = (name: string) => page.getByRole('navigation', { name: '设置入口' }).getByRole('link', { name, exact: true });
    const clean = async () => {
      await expect(workspace).not.toHaveAttribute('data-orbit-arriving', /push|pop/);
      await expect(workspace).toHaveCSS('translate', 'none');
      await expect(workspace).toHaveCSS('filter', 'none');
      await expect(workspace).toHaveCSS('will-change', 'auto');
    };
    await category('AI 与模型').click();
    await expect(workspace).toHaveAttribute('data-orbit-arriving', 'push');
    await clean();
    await swipe(page, 137, 32, 36, 0, async () => {
      await expect(workspace).toHaveCSS('translate', '36px');
      await page.waitForTimeout(100);
    });
    await expect(workspace).toHaveAttribute('data-orbit-returning', '');
    await clean();
    await expect(page).toHaveURL(base + '/settings/ai');

    let samples!: Awaited<ReturnType<typeof trackRelease>>;
    await swipe(page, 139, 32, 105, 0, async () => {
      await expect(workspace).toHaveAttribute('data-orbit-ready', '');
      await expect(glass).toHaveCSS('backdrop-filter', /blur\([5-9]/);
      await diagnosticScreenshot(page, { path: test.info().outputPath('settings-edge-drag-dark.png') });
      samples = await trackRelease(workspace, 0, '.orbit-back-depth-glass');
    });
    expectContinuous(await samples(), 105, 390);
    await expect(page).toHaveURL(base + '/settings');
    await clean();
    await category('日报').click();
    await clean();
    await swipe(page, 138, 33, 112, 0, async () => {
      await expect(workspace).toHaveAttribute('data-orbit-dragging', '');
      samples = await trackRelease(workspace, 0, '.orbit-back-depth-glass');
    });
    expectContinuous(await samples(), 112, 390);
    await expect(page).toHaveURL(base + '/settings');
    await category('日报').click();
    await clean();
    await header.getByRole('link', { name: '返回设置' }).click();
    await expect(workspace).toHaveAttribute('data-orbit-arriving', 'pop');
    await clean();
    await category('账户与安全').click();
    await page.getByRole('tab', { name: '个人资料' }).click();
    await page.getByRole('button', { name: /^个人背景/ }).click();
    const field = page.getByLabel('职业背景', { exact: true });
    await page.getByRole('button',{name:'编辑职业背景'}).click();
    await page.getByRole('dialog').getByRole('textbox',{name:'职业背景'}).fill('Phase G 合成草稿');
    await page.getByRole('button',{name:'保存到草稿'}).click();
    await expect(field).toHaveText('Phase G 合成草稿');
    // A direction change alone can leave the previous push animation running.
    const pop = await workspace.evaluateHandle(node => {
      const motion = { started: false };
      node.addEventListener('animationstart', function onStart(event) {
        if (event.target === node && event instanceof AnimationEvent && event.animationName === 'orbit-route-arrive'
          && node.getAttribute('data-orbit-arriving') === 'pop') {
          motion.started = true;
          node.removeEventListener('animationstart', onStart);
        }
      });
      return motion;
    });
    expect(await back(page)).toBe('handled');
    await expect(workspace).toHaveAttribute('data-orbit-arriving', 'pop');
    await clean();
    expect((await pop.jsonValue()).started).toBe(true);
    await pop.dispose();
    await expect(page).toHaveURL(base + '/settings');
    await swipe(page, 130, 34, 110, 0);
    await confirmProfileExit(page, false);
    await clean();
    await expect(page).toHaveURL(base + '/settings');
    await header.getByRole('button', { name: '搜索设置' }).click();
    await expect(header.getByRole('combobox')).toBeFocused();
    await header.getByRole('combobox').press('Escape');
    await category('账户与安全').click();
    await page.getByRole('tab', { name: '个人资料' }).click();
    await expect(field).toHaveText('Phase G 合成草稿');
  });

  test('slides the note sheet and account drawer out with their glass layers', async ({ page, context }) => {
    await signIn(context);
    await withNotes(page);
    await page.goto(base + '/assistant');
    await noteToggle(page).tap();
    await expect(board(page)).toHaveAttribute('data-phase', 'open');
    const dialog = page.locator('.orbit-note-dialog');
    const blur = () => dialog.evaluate(el => getComputedStyle(el, '::backdrop').backdropFilter);
    expect(await blur()).toBe('blur(8px)');
    const batch = board(page).locator('.note-board-batch > summary').first();
    await expect(board(page).getByRole('button', { name: '全选', exact: true })).toBeHidden();
    await batch.tap();
    const selectAll = board(page).getByRole('button', { name: '全选', exact: true });
    expect((await position(selectAll)).height).toBeGreaterThanOrEqual(40);
    await selectAll.tap();
    await expect(batch).toContainText('已选 12');
    const grip = await position(board(page).locator('.note-board-grip'));
    const noteRect = await position(board(page));
    let samples!: Awaited<ReturnType<typeof trackRelease>>;
    await swipe(page, 195, grip.y + 4, 0, 120, async () => {
      expect(await blur()).not.toBe('blur(8px)');
      samples = await trackRelease(board(page), 1, '.orbit-note-dialog', noteRect.y, '::backdrop');
    });
    expectContinuous(await samples(), 120, noteRect.height);
    await expect(dialog).toBeHidden();
    await expect(noteToggle(page)).toBeFocused();

    await page.getByRole('button', { name: '个人菜单' }).tap();
    const drawer = page.getByRole('dialog', { name: '个人菜单' });
    await expect(drawer).toHaveCSS('transform', 'none');
    const rect = await position(drawer);
    const title = await position(drawer.getByRole('heading', { name: '个人菜单' }));
    await swipe(page, title.x + 10, title.y + 10, 110, 0, async () => {
      await expect(drawer).toHaveAttribute('data-orbit-dragging', '');
      samples = await trackRelease(drawer, 0, '.oui-backdrop[data-open]', rect.x);
    });
    expectContinuous(await samples(), 110, rect.width);
    await expect(drawer).toBeHidden();
    expect(rect.x).toBeGreaterThan(0);
  });
});

for (const [width, height] of [[390, 844], [430, 932], [768, 1024], [1440, 900]]) {
  for (const theme of ['light', 'dark']) {
    test(`Phase B candidates ${width}x${height} ${theme}`, async ({ page, context }) => {
      await signIn(context, theme);
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.goto(base + '/settings');
      await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /dark/ : /^(?!.*\bdark\b)/);
      const header = page.locator('.secondary-page-header');
      await expect(header).toHaveCount(1);
      await expect(header.getByRole('heading', { name: '设置', exact: true })).toBeVisible();
      await expect(page.locator('.settings-workspace-brand,[data-account-menu-trigger],.settings-content-navigation')).toHaveCount(0);
      await expect(page.getByRole('link', { name: '返回主应用', exact: true })).toHaveAttribute('href', '/');
      const capture = (surface: string) => diagnosticScreenshot(page, { path: test.info().outputPath(`${surface}-${width}x${height}-${theme}.png`), animations: 'disabled' });
      await capture('settings-home');

      await page.getByRole('navigation', { name: '设置入口' }).getByRole('link', { name: /^账户与安全/ }).click();
      await page.getByRole('tab', { name: '个人资料', exact: true }).click();
      await expect(header.getByRole('heading', { name: '个人资料', exact: true })).toBeVisible();
      await expect(header.getByRole('link', { name: '返回设置', exact: true })).toHaveAttribute('href', '/settings');
      await capture('settings-profile');
      const input = header.getByRole('combobox', { name: '搜索设置' });
      if (width < 768) {
        const before = await position(header);
        await header.getByRole('button', { name: '搜索设置', exact: true }).click();
        await expect(input).toBeFocused();
        const box = await position(input);
        expect(box.y).toBeGreaterThanOrEqual(before.y);
        expect(box.y + box.height).toBeLessThanOrEqual(before.y + before.height);
        expect((await position(header)).height).toBe(before.height);
      } else {
        const box = await position(input);
        expect(box.width).toBeGreaterThanOrEqual(320);
        expect(box.width).toBeLessThanOrEqual(420);
      }
      await input.fill('通知');
      await expect(header.getByRole('listbox')).toBeVisible();
      await capture('settings-search');
      await input.press('Escape');
      if (width < 768) await expect(header.getByRole('button', { name: '搜索设置', exact: true })).toBeFocused();

      await withNotes(page);
      await page.goto(base + '/assistant');
      const toggle = noteToggle(page);
      await expect(toggle).toBeVisible();
      if (!await board(page).isVisible()) await toggle.click();
      await expect(board(page)).toHaveAttribute('data-phase', 'open');
      await expect(board(page).locator('.note-board-list article')).toHaveCount(notes.length);
      if (width < 768) {
        await expect(page.locator('dialog.orbit-note-dialog')).toHaveAttribute('data-sheet', 'true');
        expect((await position(board(page))).width).toBe(width);
        const first = board(page).locator('.note-board-list article').first();
        await first.getByRole('button', { name: /^编辑记事/ }).click();
        await expect(first.getByRole('textbox', { name: '编辑记事正文' })).toBeFocused();
        await capture('note-edit');
        await first.getByRole('button', { name: /^取消编辑记事/ }).click();
      } else if (width <= 1100) {
        await expect(page.locator('dialog.orbit-note-dialog')).toBeVisible();
        await expect(page.locator('dialog.orbit-note-dialog')).not.toHaveAttribute('data-sheet', 'true');
      } else await expect(page.locator('.orbit-note-column')).toBeVisible();
      await capture('note-board');
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    });
  }
}

test.describe('native mobile gesture paths', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });

  test('swipes the account drawer closed from a menu button and still allows tapping it', async ({ page, context }) => {
    await signIn(context);
    await page.goto(base + '/');
    const account = page.getByRole('button', { name: '个人菜单', exact: true });
    const drawer = page.getByRole('dialog', { name: '个人菜单', exact: true });
    const today = drawer.getByRole('button', { name: '今日明细', exact: true });

    await account.tap();
    const row = await position(today);
    await swipe(page, row.x + row.width / 2, row.y + row.height / 2, 110, 0);
    await expect(drawer).toBeHidden();
    await expect(page).toHaveURL(base + '/');

    await account.tap();
    await today.tap();
    await expect(page).toHaveURL(base + '/today');
  });

  for (const keyboardOnly of [false, true]) {
    test(`search sheet fits the ${keyboardOnly ? 'smaller visual viewport' : 'first resized layout'}`, async ({ page, context }) => {
      await signIn(context, keyboardOnly ? 'dark' : 'light');
      await page.goto(base + '/');
      await page.getByRole('button', { name: '打开全局搜索', exact: true }).tap();
      const dialog = page.getByRole('dialog', { name: '统一搜索', exact: true });
      const field = dialog.getByRole('searchbox');
      await field.tap();
      await field.fill('导出全库');
      const result = dialog.getByRole('button', { name: /导出全库.*知识库/ }).first();
      await expect(result).toBeVisible();
      // Hold the last reported geometry across a layout resize. The browser
      // can recalculate dvh before delivering visualViewport.resize.
      const height = keyboardOnly ? 364 : 844;
      const top = keyboardOnly ? 36 : 0;
      await dialog.evaluate((element, values) => {
        const overlay = element.closest<HTMLElement>('.oui-overlay--sheet')!;
        overlay.style.setProperty('--orbit-vv-height', values.height + 'px');
        overlay.style.setProperty('--orbit-vv-offset-top', values.top + 'px');
      }, { height, top });
      if (!keyboardOnly) await page.setViewportSize({ width: 390, height: 400 });
      const bounds = await position(dialog);
      expect(bounds.y).toBeGreaterThanOrEqual(top);
      expect(Math.abs(bounds.y + bounds.height - 400)).toBeLessThan(2);
      const input = await position(field);
      expect(input.y).toBeGreaterThan(top);
      const first = await position(result);
      expect(first.y).toBeGreaterThan(input.y);
      expect(first.y + first.height).toBeLessThan(400);
      await expect(field).toBeFocused();
      await diagnosticScreenshot(page, { path: test.info().outputPath('search-keyboard.png') });
    });
  }

  test('drags a sheet, rejects ConfirmDialog swipe, and dismisses the topmost layer first', async ({ page, context }) => {
    await signIn(context);
    await page.goto(base + '/');
    const searchButton = page.getByRole('button', { name: '打开全局搜索', exact: true });
    await searchButton.click();
    const search = page.getByRole('dialog', { name: '统一搜索', exact: true });
    const field = search.getByRole('searchbox');
    await expect(search.getByRole('button', { name: '关闭统一搜索' })).toBeFocused();
    await expect(field).not.toBeFocused();
    await field.tap();
    await expect(field).toBeFocused();
    await expect(field).toHaveAttribute('enterkeyhint', 'search');
    await field.fill('导出全库');
    const firstResult = search.getByRole('button', { name: /导出全库.*知识库/ }).first();
    await expect(firstResult).toBeVisible();
    const viewport = page.viewportSize()!;
    await page.setViewportSize({ ...viewport, height: 400 });
    await expect.poll(async () => (await field.boundingBox())!.y).toBeGreaterThan(0);
    expect((await firstResult.boundingBox())!.y).toBeLessThan(400);
    await page.setViewportSize(viewport);
    await field.clear();
    await expect.poll(() => search.evaluate(el => Math.abs(el.getBoundingClientRect().bottom - innerHeight))).toBeLessThan(2);
    const title = await position(search.getByText('统一搜索', { exact: true }));
    await swipe(page, title.x + 12, title.y + 10, 0, 18, async () => {
      await expect(search).not.toHaveAttribute('data-orbit-dragging', '');
      await expect(search).toHaveCSS('translate', 'none');
    });
    await expect(search).toHaveCSS('translate', 'none');
    await expect(search).toBeVisible();
    await swipe(page, title.x + 12, title.y + 10, 0, 110);
    await expect(search).toBeHidden();
    await expect(searchButton).toBeFocused();

    const account = page.getByRole('button', { name: '个人菜单', exact: true });
    const drawer = page.getByRole('dialog', { name: '个人菜单', exact: true });
    await swipe(page, 354, 150, -120, 0);
    await expect(drawer).toBeHidden();
    await page.reload();
    await expect(account).toBeVisible();
    await swipe(page, 380, 150, -120, 0);
    await expect(drawer).toBeVisible();
    const drawerTitle = await position(drawer.getByText('个人菜单', { exact: true }));
    await swipe(page, drawerTitle.x + 6, drawerTitle.y + 10, 112, 0);
    await expect(drawer).toBeHidden();
    await account.click();
    await drawer.getByRole('button', { name: '退出登录', exact: true }).click();
    const confirm = page.getByRole('dialog', { name: '退出当前登录？', exact: true });
    const prompt = await position(confirm.getByText('退出当前登录？', { exact: true }));
    await swipe(page, prompt.x + 8, prompt.y + 8, 0, 105);
    await expect(confirm).toBeVisible();
    expect(await back(page)).toBe('handled');
    await expect(confirm).toBeHidden();
    await expect(drawer).toBeVisible();
    expect(await back(page)).toBe('handled');
    await expect(drawer).toBeHidden();
    expect(await back(page)).toBe('exit');
  });

  test('keeps primary navigation and horizontal scrolling apart from secondary edge back', async ({ page, context }) => {
    await signIn(context);
    await page.goto(base + '/schedule');
    await page.getByRole('button', { name: '切换到周视图', exact: true }).click();
    const calendar = page.getByRole('region', { name: '可横向滚动的日历' });
    const grid = await position(calendar);
    await swipe(page, Math.max(5, grid.x + 2), grid.y + 40, 118, 0);
    await expect(page).toHaveURL(base + '/schedule');
    const railToggle = page.getByRole('button', { name: '打开日历侧栏', exact: true });
    await railToggle.click();
    const rail = page.locator('.schedule-left-rail');
    const railTitle = await position(rail.getByText('日历导航', { exact: true }));
    await swipe(page, railTitle.x + 145, railTitle.y + 10, -118, 0);
    await expect(rail).toBeHidden();
    await expect(railToggle).toBeFocused();

    await page.goto(base + '/assistant');
    await page.getByRole('button', { name: '历史对话', exact: true }).click();
    const history = page.getByRole('dialog', { name: 'Orbit', exact: true });
    // A visible drawer may still be translated off screen on its first frame.
    await expect(history).toBeInViewport({ ratio: 1 });
    const historyTitle = await position(history.getByRole('heading', { name: 'Orbit', exact: true }));
    await swipe(page, historyTitle.x + 160, historyTitle.y + 10, -118, 0);
    await expect(history).toBeHidden();
    await page.getByRole('button', { name: '更多功能', exact: true }).click();
    const composer = page.getByRole('dialog', { name: '更多功能', exact: true });
    await expect(composer).toBeVisible();
    expect(await back(page)).toBe('handled');
    await expect(composer).toBeHidden();
    await expect(page).toHaveURL(/\/assistant/);
    expect(await back(page)).toBe('handled');
    await expect(page).toHaveURL(base + '/');

    await page.getByRole('link', { name: '今日明细', exact: true }).click();
    await expect(page).toHaveURL(base + '/today');
    // A wide table at the left edge exercises the same native scrolling conflict as reader tables.
    await page.evaluate(() => {
      const table = document.createElement('div');
      table.style.cssText = 'position:fixed;left:0;top:72px;width:240px;height:60px;overflow-x:auto;z-index:5;';
      table.innerHTML = '<table style="width:700px;min-width:700px"><tbody><tr><td>合成横向表格</td></tr></tbody></table>';
      table.id = 'phase-b-wide-table';
      document.querySelector('.app-shell-body')!.append(table);
      table.scrollLeft = 160;
    });
    await swipe(page, 12, 94, 106, 0);
    await expect(page).toHaveURL(base + '/today');
    await expect.poll(() => page.locator('#phase-b-wide-table').evaluate(e => e.scrollLeft)).toBeLessThan(160);
    await page.reload();
    await expect(page.getByRole('link', { name: '返回首页', exact: true })).toBeVisible();
    await swipe(page, 10, 140, 106, 0);
    await expect(page).toHaveURL(base + '/');
  });

  test('routes edge and button exit through the existing Settings draft guard', async ({ page, context }) => {
    await signIn(context);
    await page.goto(base + '/today');
    await page.getByRole('button', { name: '个人菜单', exact: true }).click();
    await page.getByRole('dialog', { name: '个人菜单', exact: true }).getByRole('button', { name: '设置', exact: true }).click();
    await page.getByRole('navigation', { name: '设置入口' }).getByRole('link', { name: /^账户与安全/ }).click();
    await page.getByRole('tab', { name: '个人资料', exact: true }).click();
    await page.getByRole('button', { name: /^个人背景/ }).click();
    const field = page.getByLabel('职业背景', { exact: true });
    await page.getByRole('button',{name:'编辑职业背景'}).click();
    const editor = page.getByRole('dialog').getByRole('textbox',{name:'职业背景'});
    await editor.fill('合成未保存的设置修改');
    const draft = await position(editor);
    await swipe(page, draft.x + 28, draft.y + draft.height / 2, 112, 0);
    await expect(page).toHaveURL(base + '/settings/account/profile');
    await swipe(page, 223, 30, 112, 0);
    await expect(editor).toHaveValue('合成未保存的设置修改');
    await expect(page).toHaveURL(base + '/settings/account/profile');
    await page.getByRole('button',{name:'保存到草稿'}).click();
    await expect(field).toHaveText('合成未保存的设置修改');
    await page.getByRole('heading', { name: '个人资料', exact: true }).tap();
    await swipe(page, 190, 30, 112, 0);
    await expect(page).toHaveURL(base + '/settings');
    await expect(page.getByRole('heading', { name: '设置', exact: true })).toBeFocused();
    await swipe(page, 130, 34, 112, 0);
    await confirmProfileExit(page, false);
    await expect(page).toHaveURL(base + '/settings');
    await page.goBack();
    await expect(field).toHaveText('合成未保存的设置修改');
    await page.getByRole('link', { name: '返回设置', exact: true }).click();
    await page.getByRole('link', { name: '返回主应用', exact: true }).click();
    await confirmProfileExit(page, true);
    await expect(page).toHaveURL(base + '/today');
    await expect(page.getByRole('button', { name: '个人菜单', exact: true })).toBeFocused();
  });

  test('keeps a short note sheet at least half-height and aligns every line while editing', async ({ page, context }) => {
    await signIn(context);
    await withNotes(page, [{ ...notes[0], content: noteText.repeat(2) + '\n第二段  Orbit  末尾' }]);
    await page.goto(base + '/assistant');
    await noteToggle(page).click();
    await expect(board(page)).toHaveAttribute('data-phase', 'open');
    const height = (await position(board(page))).height;
    expect(height).toBeGreaterThanOrEqual(422);

    const row = board(page).locator('article');
    const number = row.locator('.note-board-color-number');
    const read = row.locator('.note-board-text-part');
    const lines = (text: Locator) => text.evaluate(el => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return [...range.getClientRects()].map(({ x, y, width, height }) => [x, y, width, height]);
    });
    const numberPosition = await position(number);
    const readingLines = await lines(read);
    expect(readingLines.length).toBeGreaterThan(2);
    await expect(read).toHaveCSS('font-size', '14px');
    const lineHeight = await read.evaluate(element => getComputedStyle(element).lineHeight);
    await row.getByRole('button', { name: /^编辑记事/ }).click();

    const editor = row.getByRole('textbox', { name: '编辑记事正文' });
    await expect(editor).toBeFocused();
    await expect(editor).toHaveCSS('font-size', '14px');
    await expect(editor).toHaveCSS('line-height', lineHeight);
    await expect(number).toHaveText('1');
    expect(await position(number)).toEqual(numberPosition);
    expect(await lines(editor.locator('p'))).toEqual(readingLines);
    expect((await position(board(page))).height).toBe(height);
  });

  test('keeps a lower note edit stable through keyboard-sized viewport, sheet scroll and discard', async ({ page, context }) => {
    await signIn(context);
    await withNotes(page);
    await page.goto(base + '/assistant');
    await noteToggle(page).click();
    const dialog = page.getByRole('dialog', { name: 'AI 记事板', exact: true });
    const scroller = dialog.locator('.note-board-body');
    const row = dialog.locator('#orbit-note-phase-b-note-4');
    const read = row.locator('.note-board-content-button');
    const readX = (await position(read)).x;
    expect(await row.locator('.note-board-color-number').innerText()).toMatch(/^[4-9]$|^1[0-2]$/);
    await row.getByRole('button', { name: /^编辑记事/ }).click();
    const editor = row.getByRole('textbox', { name: '编辑记事正文' });
    await expect(editor).toBeFocused();
    await expect(editor).toHaveCSS('font-size', '14px');
    await expect(editor).toHaveCSS('line-height', '21.7px');
    expect(Math.abs((await position(editor)).x - readX)).toBeLessThanOrEqual(4);
    await expect(row.locator('.note-board-edit-input')).toHaveCSS('overflow-y', 'visible');
    const before = await position(board(page));
    await page.setViewportSize({ width: 390, height: 480 });
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--orbit-vv-height').trim())).toBe('480px');
    await expect(editor).toBeInViewport();
    await expect(row.getByRole('button', { name: /^保存记事/ })).toBeInViewport({ ratio: 1 });
    await expect(row.getByRole('button', { name: /^取消编辑/ })).toBeInViewport({ ratio: 1 });
    await diagnosticScreenshot(page, { path: test.info().outputPath('note-edit-390x480.png'), animations: 'disabled' });
    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(async () => (await position(board(page))).height).toBe(before.height);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    await editor.press('Home'); await page.keyboard.insertText('未保存的合成草稿 ');
    await expect(editor).toContainText('未保存的合成草稿');
    await scroller.evaluate(el => { el.scrollTop = 180; });
    const body = await position(scroller);
    await swipe(page, body.x + 5, body.y + 34, 0, 115);
    await expect(dialog).toBeVisible();
    await expect(page.getByRole('dialog', { name: '放弃未保存的修改？', exact: true })).toBeHidden();
    expect(await back(page)).toBe('handled');
    const discard = page.getByRole('dialog', { name: '放弃未保存的修改？', exact: true });
    await expect(discard).toBeVisible();
    expect(await back(page)).toBe('handled');
    await expect(discard).toBeHidden();
    await expect(editor).toContainText('未保存的合成草稿');
    const grip = await position(dialog.locator('.note-board-grip'));
    await swipe(page, grip.x + grip.width / 2, grip.y + 5, 0, 120);
    await expect(discard).toBeVisible();
    await discard.getByRole('button', { name: '放弃修改', exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(noteToggle(page)).toBeFocused();
  });
});

for (const [width, height] of [[390, 844], [430, 932], [1440, 900]]) {
  for (const theme of ['light', 'dark']) {
    test(`W4 note typography ${width}×${height} ${theme}`, async ({ page, context }) => {
      await signIn(context, theme);
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ reducedMotion: 'reduce' });
      const image = await sharp({ create: { width: 120, height: 75, channels: 3, background: '#93b9af' } }).png().toBuffer();
      const title = '周三项目记录';
      const paragraph = '确认会议资料后，补齐本周安排和需要回访的事项。'.repeat(4);
      const link = 'https://example.invalid/notes';
      const body = [title, paragraph, '资料链接 ' + link].join('\n');
      const featured = { ...notes[0], content: body,
        images: [{ id: 'w4-note-preview', name: '资料示意图.png', mime: 'image/png', size: image.length }] };
      await withNotes(page, [featured, { ...notes[1], content: '明天带充电器。' }, { ...notes[2], content: '下一次会议前检查清单。' }]);
      await page.route('**/api/note-items/images/w4-note-preview', route => route.fulfill({ contentType: 'image/png', body: image }));
      await page.goto(base + '/assistant');
      const toggle = noteToggle(page);
      if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
      await expect(board(page)).toHaveAttribute('data-phase', 'open');
      await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /\bdark\b/ : /^(?!.*\bdark\b)/);
      const row = board(page).locator('#orbit-note-' + featured.id);
      const read = row.locator('.note-board-content-button');
      const font = width < 768 ? '14px' : '12px';
      await expect(read).toHaveCSS('font-size', font);
      const lineHeight = await read.evaluate(element => getComputedStyle(element).lineHeight);
      await expect(read.getByRole('link', { name: link })).toHaveAttribute('href', link);
      await expect(read.getByRole('img', { name: '资料示意图.png' })).toHaveJSProperty('naturalWidth', 120);
      await expect(board(page)).toContainText('明天带充电器。');
      const readPosition = await position(read);
      await diagnosticScreenshot(page, { path: test.info().outputPath('w4-note-list.png'), animations: 'disabled' });

      await row.getByRole('button', { name: /^编辑记事/ }).click();
      const editor = row.getByRole('textbox', { name: '编辑记事正文' });
      await expect(editor).toBeFocused();
      await expect(editor).toHaveCSS('font-size', font);
      await expect(editor).toHaveCSS('line-height', lineHeight);
      await expect(editor).toContainText(paragraph);
      await expect(editor).toContainText(link);
      await expect(editor.getByRole('img', { name: '资料示意图.png' })).toHaveJSProperty('naturalWidth', 120);
      const editPosition = await position(editor);
      expect(Math.abs(editPosition.x - readPosition.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(editPosition.width - readPosition.width)).toBeLessThanOrEqual(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await diagnosticScreenshot(page, { path: test.info().outputPath('w4-note-editor.png'), animations: 'disabled' });
      await row.getByRole('button', { name: /^取消编辑/ }).click();
      await expect(read).toHaveCSS('font-size', font);
      await expect(read.getByRole('link', { name: link })).toBeVisible();
      expect((await position(read)).width).toBe(readPosition.width);
    });
  }
}

test('sixth batch tab indicator follows selection and reduced motion keeps the active state', async ({ page, context }) => {
  await signIn(context);
  await page.setViewportSize({width:390, height:844});
  await page.emulateMedia({ reducedMotion:'no-preference' });
  await page.goto(base + '/checkin');
  const list = page.locator('.checkin-inner .oui-tabs');
  const line = list.locator('.oui-tab-indicator');
  const active = list.locator('[aria-selected=true]');
  const aligned = async () => {
    await expect(line).toBeVisible();
    await expect.poll(async () => {
      const tab = (await active.boundingBox())!;
      const mark = (await line.boundingBox())!;
      return Math.max(Math.abs(tab.x-mark.x), Math.abs(tab.width-mark.width), Math.abs(tab.y+tab.height-mark.y-mark.height));
    }).toBeLessThan(2);
  };
  await aligned();
  await expect(line).toHaveCSS('transition-property', 'transform');
  await expect(line).toHaveCSS('transition-duration', '0.12s');
  await list.getByRole('tab', {name:'统计'}).click();
  await expect(active).toHaveText('统计');
  await active.press('ArrowRight');
  await expect(active).toHaveText('历史');
  await aligned();
  await page.emulateMedia({reducedMotion:'reduce'});
  await active.press('ArrowRight');
  await expect(active).toHaveText('项目');
  await aligned();
  await expect(line).toHaveCSS('transition-duration', '0s');
  await expect(page.locator('.orbit-dock-item[aria-current] svg').first()).toHaveCSS('animation-name','none');
});
