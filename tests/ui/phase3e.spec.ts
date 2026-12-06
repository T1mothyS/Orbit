import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { fixtureToken } from './auth-fixture';

const base = 'http://127.0.0.1:4187';
const recommendations = ['首先核对交付安排', '安排下周事项', '检查本期提醒'].map((title, index) => ({
  id: String(index), title, explanation: '合成推荐条目', kind: 'event', source: 'schedule', href: '/today',
}));

async function authenticate(context: BrowserContext, theme = 'light') {
  const token = await fixtureToken(context, 'preview-checkin@example.invalid');
  await context.addInitScript(({ token, theme }) => {
    localStorage.setItem('aicalendar_token', token);
    localStorage.setItem('theme', theme);
  }, { token, theme });
}

async function mockRecommendations(page: Page) {
  await page.route('**/api/home', route => route.fulfill({ json: {
    date: '2026-12-06', timezone: 'Asia/Shanghai', generatedAt: '2026-12-06T04:00:00Z',
    greeting: '中午好，下午还有安排', items: recommendations, aiAvailable: false,
  } }));
}

async function surface(locator: Locator, property: string, expected: string) {
  await expect.poll(() => locator.evaluate((element, { property, expected }) => {
    const probe = document.createElement('span');
    probe.style.setProperty(property, expected);
    element.append(probe);
    const matches = getComputedStyle(probe).getPropertyValue(property) === getComputedStyle(element).getPropertyValue(property);
    probe.remove();
    return matches;
  }, { property, expected })).toBe(true);
}

async function capture(page: Page, name: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
  await page.screenshot({ path: test.info().outputPath(name + '.png'), animations: 'disabled' });
}

test('Home wheel cancels page scrolling and animates both whole cards through the wrap', async ({ page, context }) => {
  await authenticate(context);
  await mockRecommendations(page);
  await page.goto(base);
  const stage = page.locator('.home-card-stage');
  await expect(stage.getByRole('link')).toHaveText(/首先核对/);
  await surface(stage, 'background-color', 'var(--orbit-floating)');
  await expect(stage).toHaveCSS('border-radius', '24px');
  await expect(stage).toHaveCSS('min-height', '74px');
  await page.addStyleTag({ content: '.home-inner { padding-bottom: 900px; }' });
  await stage.hover();
  const scroll = page.locator('.home-main-scroll');
  const before = await scroll.evaluate(element => element.scrollTop);
  async function wheel(delta: number, direction: string, oldText: string, newText: string) {
    await page.mouse.wheel(0, delta);
    const layers = await stage.evaluate(element => {
      const stageRect = element.getBoundingClientRect();
      return Array.from(element.children).map(layer => {
        const animation = layer.getAnimations()[0];
        if (animation) {
          animation.pause();
          animation.currentTime = 60;
        }
        const card = layer.querySelector('a')!;
        const rect = card.getBoundingClientRect();
        return { text: card.textContent, dy: rect.y - stageRect.y, width: rect.width, stageWidth: stageRect.width,
          duration: animation?.effect?.getComputedTiming().duration };
      });
    });
    expect(layers).toHaveLength(2);
    expect(layers[0].text).toContain(oldText);
    expect(layers[1].text).toContain(newText);
    expect(layers.every(layer => layer.width === layer.stageWidth && layer.duration === 240)).toBe(true);
    expect(Math.sign(layers[0].dy)).toBe(direction === 'next' ? -1 : 1);
    expect(Math.sign(layers[1].dy)).toBe(direction === 'next' ? 1 : -1);
    await expect(stage).toHaveAttribute('data-direction', direction);
    // A second wheel event is still intercepted while the card is animating.
    expect(await stage.evaluate((element, delta) => !element.dispatchEvent(new WheelEvent('wheel', {
      bubbles: true, cancelable: true, deltaY: delta,
    })), delta)).toBe(true);
    await expect(stage.locator('.home-card-leaving')).toHaveCount(0);
    await expect(stage.getByRole('link')).toContainText(newText);
    expect(await scroll.evaluate(element => element.scrollTop)).toBe(before);
  }
  await wheel(-120, 'prev', '首先核对', '检查本期');
  await wheel(120, 'next', '检查本期', '首先核对');

  await page.addStyleTag({ content: '.home-inner { padding-bottom: 32px; }' });
  const edge = page.locator('.home-card-edge:not(.home-card-edge-back)');
  const visiblePixel = await edge.evaluate(element => {
    const bounds = element.getBoundingClientRect();
    return { x: bounds.x + bounds.width / 2, y: bounds.bottom - 3 };
  });
  expect(await edge.evaluate((element, point) => document.elementFromPoint(point.x, point.y) === element, visiblePixel)).toBe(true);
  await page.mouse.click(visiblePixel.x, visiblePixel.y);
  const expanded = page.locator('.home-cards-expanded');
  await expect(expanded.getByRole('link')).toHaveCount(3);
  await surface(expanded, 'background-color', 'var(--orbit-floating)');
  await expect(expanded).toHaveCSS('border-radius', '24px');
  await expect(expanded.getByRole('button', { name: '收起' })).toBeFocused();
  await expanded.getByRole('button', { name: '收起' }).click();
  await expect(page.locator('.home-attention-actions').getByRole('button', { name: '展开全部提醒' })).toBeFocused();
  await expect(stage.getByRole('link')).toHaveCount(1);
});

test('a vertical touch swipe changes card, reduced motion skips the outgoing layer', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
  try {
    await authenticate(context);
    const page = await context.newPage();
    await mockRecommendations(page);
    await page.goto(base);
    const stage = page.locator('.home-card-stage');
    await expect(stage.getByRole('link')).toContainText(recommendations[0].title);
    const box = (await stage.boundingBox())!;
    const cdp = await context.newCDPSession(page);
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - 45 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(stage.getByRole('link')).toContainText(recommendations[1].title);
    await expect(stage.locator('.home-card-layer')).toHaveCount(1);
    await expect(page).toHaveURL(base + '/');
  } finally { await context.close(); }
});

for (const [width, height] of [[390, 844], [430, 932], [768, 1024], [1440, 900]]) for (const theme of ['light', 'dark']) {
  test(`Phase 3E surfaces ${width}×${height} ${theme}`, async ({ page, context }) => {
    test.setTimeout(45_000);
    await authenticate(context, theme);
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(base);
    const title = `今天15点到16点创建日程，主题为合成复核 ${width} ${theme}`;
    await page.locator('.home-composer input').fill('/schedule ' + title);
    await page.getByRole('button', { name: '发送给 Orbit' }).click();
    const plan = page.locator('.orbit-plan');
    await expect(plan.getByText('待确认', { exact: true })).toBeVisible();
    await surface(plan, 'background-color', 'var(--orbit-field-fill)');
    await expect(plan).toHaveCSS('border-radius', '16px');
    await expect(plan.locator('.orbit-plan-item')).toHaveCSS('border-inline-start-width', '3px');
    await surface(plan.locator('.orbit-plan-item'), 'border-inline-start-color', 'var(--orbit-event-ink)');
    await expect(plan.locator('.ai-plan-edit-button')).toHaveCount(2);
    for (const button of await plan.locator('.ai-plan-edit-button').all()) {
      await expect(button).toHaveCSS('border-top-width', '1px');
      await surface(button, 'background-color', 'var(--orbit-field-fill)');
    }
    for (const name of ['取消', '确认执行']) {
      const action = plan.getByRole('button', { name, exact: true });
      await expect(action.locator('svg')).toHaveCount(1);
      await expect(action).toHaveCSS('border-radius', '9999px');
    }
    await capture(page, 'ai-plan');
    await plan.getByRole('button', { name: '取消', exact: true }).click();

    await page.goto(base + '/assistant');
    const historySwitch = page.locator('.ai-assistant-topbar button[aria-label="历史对话"]');
    const wide = width >= 900;
    if (!wide) await historySwitch.click();
    const history = page.locator('#orbit-history');
    await expect(history.getByRole('button', { name: 'Orbit（主对话）' })).toBeVisible();
    await expect(historySwitch).toHaveAttribute('aria-expanded', 'true');
    const sidebar = wide ? page.locator('.orbit-conversations') : page.getByRole('dialog', { name: 'Orbit', exact: true });
    expect((await sidebar.boundingBox())!.width).toBe(wide ? 248 : 288);
    await page.mouse.move(width - 8, height - 8);
    const newChat = history.locator('.orbit-history-new');
    await expect(newChat).toHaveAccessibleName('新对话');
    await expect(newChat).toHaveCSS('height', wide ? '40px' : '44px');
    await surface(newChat, 'background-color', 'var(--orbit-field-fill)');
    const row = history.locator('.orbit-conversation-row').filter({ hasText: title });
    await expect(row.locator('time')).toHaveText(/^\d+m$/);
    await expect(row.getByRole('button', { name: title, exact: true })).not.toHaveClass(/oui-button/);
    await capture(page, 'conversation-history');
    await row.hover();
    await row.getByRole('button', { name: /对话操作/ }).click();
    const menu = page.getByRole('menu');
    await expect(menu.getByRole('menuitem', { name: '重命名', exact: true })).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: '删除', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    if (wide) await sidebar.getByRole('button', { name: '收起历史对话' }).click();
    else await page.keyboard.press('Escape');
    await expect(historySwitch).toHaveAttribute('aria-expanded', 'false');
    await expect(historySwitch).toBeFocused();
    if (!wide) {
      await historySwitch.click();
      await page.mouse.click(width - 8, 100);
      await expect(historySwitch).toHaveAttribute('aria-expanded', 'false');
      await expect(historySwitch).toBeFocused();
    }

    const more = page.getByRole('button', { name: '更多功能', exact: true });
    await more.click();
    const popup = page.locator('.orbit-composer-menu');
    const frame = (await popup.boundingBox())!;
    expect(frame.width).toBe(width < 768 ? width : 420);
    if (width < 768) {
      expect(frame.x).toBe(0);
      expect(frame.y + frame.height).toBe(height);
    }
    const toolRows = popup.locator('.orbit-composer-tool-row');
    await expect(toolRows).toHaveCount(4);
    for (const row of await toolRows.all()) {
      await expect(row).toHaveCSS('display', 'flex');
      await expect(row).toHaveCSS('white-space', 'nowrap');
    }
    await expect(toolRows).toHaveText(['图片与文件', /自动检索知识库已关闭/, /模型设置/, '通知设置']);
    await capture(page, 'composer-tools');
    await page.keyboard.press('Escape');
    await expect(more).toBeFocused();
    await page.getByRole('button', { name: '记事', exact: true }).click();
    await more.click();
    await expect(toolRows).toHaveText(['插入图片', '通知设置']);

    await page.goto(base + '/checkin');
    await page.getByRole('button', { name: '记录：饮食记录', exact: true }).first().click();
    const sheet = page.getByRole('dialog', { name: '饮食记录', exact: true });
    for (const name of ['选照片', '拍照']) {
      const icon = sheet.getByRole('button', { name, exact: true });
      await expect(icon).toHaveText('');
      await expect(icon.locator('svg')).toHaveCount(1);
      await expect(icon).toHaveCSS('width', '48px');
      await expect(icon).toHaveCSS('height', '44px');
      const chosen = page.waitForEvent('filechooser');
      await icon.click();
      expect(await (await chosen).element().getAttribute('capture')).toBe(name === '拍照' ? 'environment' : null);
    }
    await capture(page, 'checkin-photo-controls');

    await page.goto(base + '/project?view=statistics');
    await expect(page.getByRole('heading', { name: '执行趋势', exact: true })).toBeVisible();
    const canvas = page.locator('.orbit-statistics-page');
    const overview = canvas.locator('.activity-overview-card');
    const metric = overview.locator('.orbit-stat-metric').first();
    await surface(canvas, 'background-color', 'var(--orbit-canvas)');
    for (const section of await canvas.locator('.activity-overview-card, .activity-analysis-grid .activity-module, .activity-insights-section').all()) {
      await surface(section, 'background-color', 'var(--orbit-floating)');
      await surface(section, 'border-radius', 'var(--orbit-radius-panel)');
      await expect(section).toHaveCSS('padding', '20px 24px');
    }
    await surface(metric, 'background-color', theme === 'dark'
      ? 'color-mix(in srgb, white 4%, var(--orbit-field-fill))'
      : 'color-mix(in srgb, var(--orbit-text) 3.5%, var(--orbit-field-fill))');
    await expect(metric).toHaveCSS('padding', '14px 16px');
    await capture(page, 'activity-overview');
    await canvas.getByText('展开数据表', { exact: true }).click();
    const table = canvas.getByRole('region', { name: '每日活动详细数据' });
    await expect(table).toHaveCSS('overflow-x', 'auto');
    await expect(table).toHaveCSS('border-top-width', '1px');
    await surface(table.locator('thead tr'), 'background-color', 'var(--stat-inset-fill)');
    await surface(table.locator('tbody tr:nth-child(2)'), 'background-color', 'var(--stat-stripe)');
    await table.scrollIntoViewIfNeeded();
    await capture(page, 'activity-table');
    const overflow = await table.evaluate(element => {
      element.scrollLeft = element.scrollWidth;
      return { range: element.scrollWidth - element.clientWidth, position: element.scrollLeft };
    });
    expect(overflow.position).toBe(overflow.range);
  });
}

test('the phone history drawer creates, renames and confirms deletion of a recent conversation', async ({ page, context }) => {
  await authenticate(context);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(base + '/assistant');
  const drawer = page.getByRole('dialog', { name: 'Orbit', exact: true });
  const toggle = page.getByRole('button', { name: '历史对话', exact: true });
  await toggle.click();
  await expect(drawer.getByRole('button', { name: 'Orbit（主对话）' })).toBeVisible();
  const creation = page.waitForResponse(result => result.request().method() === 'POST' && result.url().endsWith('/api/orbit/conversations'));
  await drawer.locator('.orbit-history-new').click();
  const created = (await (await creation).json()).conversation;
  await expect(page).toHaveURL(base + '/assistant?conversation=' + created.id);
  await expect(drawer).toBeHidden();

  await toggle.click();
  const active = drawer.locator('.orbit-conversation-row[data-active]');
  await active.getByRole('button', { name: '对话操作：新对话' }).click();
  await page.getByRole('menuitem', { name: '重命名' }).click();
  const name = page.getByRole('textbox', { name: '对话名称' });
  await expect(name).toBeVisible();
  await name.fill('合成历史改名');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await expect(name).toBeHidden();

  await toggle.click();
  await active.getByRole('button', { name: '对话操作：合成历史改名' }).click();
  await page.getByRole('menuitem', { name: '删除', exact: true }).click();
  const confirmation = page.getByRole('dialog', { name: '删除对话？' });
  await confirmation.getByRole('button', { name: '取消' }).click();
  await expect(active.getByRole('button', { name: '合成历史改名', exact: true })).toBeVisible();
  await active.getByRole('button', { name: '对话操作：合成历史改名' }).click();
  await page.getByRole('menuitem', { name: '删除', exact: true }).click();
  await confirmation.getByRole('button', { name: '删除对话', exact: true }).click();
  await expect(drawer.getByRole('button', { name: '合成历史改名', exact: true })).toHaveCount(0);
  await expect(drawer.getByRole('button', { name: 'Orbit（主对话）' })).toHaveAttribute('aria-current', 'true');
});

test('the inline Home check-in labels yesterday and the next day relative to the account timezone', async ({ page, context }) => {
  await authenticate(context);
  await page.route('**/api/checkin/day', async route => {
    const response = await route.fetch();
    const day = await response.json();
    const sample = day.instances[0];
    const instances = ['2026-12-05T15:50:00Z', '2026-12-06T16:15:00Z'].map((startsAt, index) => ({
      ...sample, instanceId: 'cross-day-' + index, startsAt, state: 'open', record: null,
      config: { ...sample.config, name: '跨午夜样本' },
    }));
    await route.fulfill({ json: { ...day, timezone: 'Asia/Shanghai', today: '2026-12-06', instances } });
  });
  await page.goto(base);
  const field = page.locator('.home-composer input');
  await field.fill('/checkin 跨午夜');
  await field.press('Enter');
  const checkin = page.getByRole('article', { name: '今日可打卡' });
  await expect(checkin.getByText('跨午夜样本 · 昨日 23:50')).toBeVisible();
  await expect(checkin.getByText('跨午夜样本 · 次日 00:15')).toBeVisible();
});
