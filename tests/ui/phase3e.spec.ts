import { diagnosticScreenshot } from './visual-check';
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
  return { Authorization: 'Bearer ' + token };
}

async function mockRecommendations(page: Page, items = recommendations) {
  await page.route('**/api/daily-reports?limit=1&*', route => route.fulfill({ json: { reports: [] } }));
  await page.route('**/api/home', route => route.fulfill({ json: {
    date: '2026-12-06', timezone: 'Asia/Shanghai', generatedAt: '2026-12-06T04:00:00Z',
    greeting: '中午好，下午还有安排', items, aiAvailable: false,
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
  await diagnosticScreenshot(page, { path: test.info().outputPath(name + '.png'), animations: 'disabled' });
}

test('Home physically drags the entire card, promotes the next one and rebounds below the threshold', async ({ page, context }) => {
  await authenticate(context);
  await mockRecommendations(page);
  await page.goto(base);
  const deck = page.locator('.home-card-deck');
  const top = deck.locator('[data-depth="0"]');
  const second = deck.locator('[data-depth="1"]');
  const third = deck.locator('[data-depth="2"]');
  const number = page.locator('.home-card-number');
  await expect(deck.locator('.home-deck-card')).toHaveCount(3);
  for (const [index, card] of [top, second, third].entries()) {
    await expect(card).toContainText(recommendations[index].title);
    await expect(card.locator('svg')).toHaveCount(2);
    await surface(card, 'border-radius', 'var(--orbit-radius-overlay)');
    await expect(card).toHaveCSS('border-top-width', '1px');
    await surface(card, 'background-color', 'var(--orbit-floating)');
  }
  await expect(deck).toHaveCSS('overflow', 'visible');
  await expect(deck).toHaveCSS('perspective', '920px');
  await expect(top).toHaveCSS('filter', 'none');
  await expect(top).toHaveCSS('will-change', 'auto');
  await expect(deck).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(deck).toHaveCSS('box-shadow', 'none');

  const bounds = (await top.boundingBox())!;
  const appearance = (card: Locator) => card.evaluate(el => {
    const { borderRadius, boxShadow, borderTopWidth } = getComputedStyle(el);
    const box = el.getBoundingClientRect(), icon = el.querySelector('svg')!.getBoundingClientRect();
    return { borderRadius, boxShadow, borderTopWidth, y: box.y, width: box.width, iconY: icon.y };
  });
  const original = await appearance(top);
  const underneath = await appearance(second);
  const lowest = await appearance(third);
  const nextCard = await second.elementHandle();
  await page.screenshot({ path: test.info().outputPath('01-initial.png') });
  const x = bounds.x + bounds.width / 2, y = bounds.y + bounds.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - 4);
  expect((await appearance(top)).y).toBeCloseTo(original.y, 0);
  await page.mouse.move(x, y - 30, { steps: 8 });
  await expect(deck).toHaveAttribute('data-motion', 'dragging');
  const dragged = await appearance(top);
  expect(dragged.y - original.y).toBeLessThan(-30);
  expect(dragged.iconY - original.iconY).toBeLessThan(-30);
  expect(dragged.width).toBeLessThan(original.width);
  expect(await top.evaluate(el => new DOMMatrix(getComputedStyle(el).transform).m23)).toBeGreaterThan(.1);
  expect(await top.evaluate(el => Number(getComputedStyle(el).zIndex))).toBeGreaterThan(await second.evaluate(el => Number(getComputedStyle(el).zIndex)));
  expect(dragged).toMatchObject({ borderRadius: original.borderRadius, boxShadow: original.boxShadow, borderTopWidth: '1px' });
  expect((await appearance(second)).width).toBeGreaterThan(underneath.width);
  expect((await appearance(second)).y).toBeLessThan(underneath.y);
  expect((await appearance(third)).width).toBeGreaterThan(lowest.width);
  await page.screenshot({ path: test.info().outputPath('02-dragging.png') });

  await page.mouse.move(x, y - 60, { steps: 8 });
  expect(await top.evaluate(el => Number(getComputedStyle(el).zIndex))).toBeLessThan(await third.evaluate(el => Number(getComputedStyle(el).zIndex)));
  expect(await top.evaluate(el => Number(getComputedStyle(el).opacity))).toBeGreaterThan(.5);
  await page.screenshot({ path: test.info().outputPath('02-arc-behind.png') });
  await page.mouse.up();
  await expect(deck).toHaveAttribute('data-motion', 'leaving');
  await expect(number).toHaveText('2 / 3');
  expect(await top.evaluate((element, previous) => element === previous, nextCard)).toBe(true);
  await expect(page).toHaveURL(base + '/');
  await page.screenshot({ path: test.info().outputPath('03-switched.png') });

  const current = (await top.boundingBox())!;
  const cx = current.x + current.width / 2, cy = current.y + current.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx, cy - 22, { steps: 8 });
  await expect(deck).toHaveAttribute('data-motion', 'dragging');
  // A held, short drag has no release velocity.
  await page.waitForTimeout(110);
  await page.mouse.up();
  await expect(deck).toHaveAttribute('data-motion', 'returning');
  await expect(deck).not.toHaveAttribute('data-motion', 'returning');
  expect((await top.boundingBox())!.y).toBeCloseTo(current.y, 0);
  await expect(number).toHaveText('2 / 3');
  await page.screenshot({ path: test.info().outputPath('04-rebounded.png') });
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 60, cy + 4, { steps: 6 });
  await page.mouse.up();
  await expect(number).toHaveText('2 / 3');
  await expect(page).toHaveURL(base + '/');
  await top.click();
  await expect(page).toHaveURL(base + '/today');
});

test('Home wheel intercepts outer scrolling, reuses the settling deck and wraps in both directions', async ({ page, context }) => {
  await authenticate(context);
  await mockRecommendations(page);
  await page.goto(base);
  const deck = page.locator('.home-card-deck');
  await expect(deck.getByRole('link')).toContainText(recommendations[0].title);
  await page.addStyleTag({ content: '.home-inner { padding-bottom: 900px; }' });
  await deck.hover();
  const scroll = page.locator('.home-main-scroll');
  const before = await scroll.evaluate(element => element.scrollTop);
  const wheel = async (delta: number, direction: string, title: string) => {
    await page.mouse.wheel(0, delta);
    await expect(deck).toHaveAttribute('data-motion', 'leaving');
    await expect(deck).toHaveAttribute('data-direction', direction);
    expect(await deck.evaluate((element, delta) => !element.dispatchEvent(new WheelEvent('wheel', {
      bubbles: true, cancelable: true, deltaY: delta,
    })), delta)).toBe(true);
    await expect(deck.getByRole('link')).toContainText(title);
    expect(await scroll.evaluate(element => element.scrollTop)).toBe(before);
  };
  await wheel(-120, 'prev', recommendations[2].title);
  // Wait for a new wheel gesture after the previous burst.
  await page.waitForTimeout(30);
  await wheel(120, 'next', recommendations[0].title);
  await page.locator('.home-card-number').click();
  await expect(deck.getByRole('link')).toContainText(recommendations[1].title);

  await page.addStyleTag({ content: '.home-inner { padding-bottom: 32px; }' });
  const edge = deck.locator('[data-depth="1"]');
  const visiblePixel = await edge.evaluate(element => {
    const bounds = element.getBoundingClientRect();
    return { x: bounds.x + bounds.width / 2, y: bounds.bottom - 2 };
  });
  expect(await edge.evaluate((element, point) => element.contains(document.elementFromPoint(point.x, point.y)), visiblePixel)).toBe(true);
  await page.mouse.click(visiblePixel.x, visiblePixel.y);
  const expanded = page.locator('.home-cards-expanded');
  await expect(expanded.getByRole('link')).toHaveCount(3);
  await surface(expanded, 'background-color', 'var(--orbit-floating)');
  await surface(expanded, 'border-radius', 'var(--orbit-radius-overlay)');
  await expect(expanded.getByRole('button', { name: '收起' })).toBeFocused();
  await expanded.getByRole('button', { name: '收起' }).click();
  await expect(page.locator('.home-attention-actions').getByRole('button', { name: '展开全部提醒' })).toBeFocused();
  await expect(deck.getByRole('link')).toHaveCount(1);
});

test('two cards arc behind and return from the same bottom layer', async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await authenticate(context);
  await mockRecommendations(page, recommendations.slice(0, 2));
  await page.goto(base);
  const deck = page.locator('.home-card-deck');
  const top = deck.locator('[data-depth="0"]');
  const back = deck.locator('[data-depth="1"]');
  await expect(top).toContainText(recommendations[0].title);
  const drag = async (delta: number) => {
    const box = (await top.boundingBox())!;
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + Math.sign(delta) * (delta < 0 ? 50 : 55), { steps: 4 });
    await expect(deck).toHaveAttribute('data-motion', 'dragging');
    const moving = delta < 0 ? top : back;
    expect(await moving.evaluate(el => new DOMMatrix(getComputedStyle(el).transform).m23)).toBeGreaterThan(.1);
    await expect(moving).toHaveCSS('opacity', '1');
    const pose = await moving.evaluate(el => {
      const subtitle = document.querySelector('.home-greeting p')!;
      const text = document.createRange();
      text.selectNodeContents(subtitle);
      return {
        rise: -new DOMMatrix(getComputedStyle(el).transform).m42,
        subtitleGap: el.getBoundingClientRect().top - text.getBoundingClientRect().bottom,
      };
    });
    expect(pose.rise).toBeGreaterThan(42);
    expect(pose.rise).toBeLessThanOrEqual(56);
    expect(pose.subtitleGap).toBeGreaterThanOrEqual(0);
    await page.mouse.move(x, y + delta, { steps: 5 });
    const layer = (card: Locator) => card.evaluate(el => Number(getComputedStyle(el).zIndex));
    expect(await layer(top)).toBeLessThan(await layer(back));
    if (delta < 0) expect(Number(await top.evaluate(el => getComputedStyle(el).opacity))).toBeLessThan(1);
    await page.mouse.up();
  };
  await drag(-72);
  await expect(top).toContainText(recommendations[1].title);
  await expect(back).toContainText(recommendations[0].title);
  await drag(72);
  await expect(top).toContainText(recommendations[0].title);
  await expect(deck.locator('.home-deck-card')).toHaveCount(2);
  await expect(top).toHaveCSS('filter', 'none');
});

test('a vertical touch swipe changes card, reduced motion skips the outgoing layer', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
  try {
    await authenticate(context);
    const page = await context.newPage();
    await mockRecommendations(page);
    await page.goto(base);
    const stage = page.locator('.home-card-deck');
    await expect(stage.getByRole('link')).toContainText(recommendations[0].title);
    const box = (await stage.boundingBox())!;
    const cdp = await context.newCDPSession(page);
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - 45 }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(stage.getByRole('link')).toContainText(recommendations[1].title);
    await expect(stage.locator('.home-deck-card')).toHaveCount(3);
    await expect(stage).not.toHaveAttribute('data-motion', 'leaving');
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await expect(page.getByRole('dialog', { name: '卡片选项' })).toContainText(recommendations[1].title);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.getByRole('button', { name: '不再显示此项目' }).click();
    await expect(stage.locator('.home-deck-card')).toHaveCount(2);
    await expect(stage).not.toContainText(recommendations[1].title);
    await expect(page).toHaveURL(base + '/');
  } finally { await context.close(); }
});

for (const [width, height] of [[390, 844], [430, 932], [768, 1024], [1440, 900]]) for (const theme of ['light', 'dark']) {
  test(`Phase 3E surfaces ${width}×${height} ${theme}`, async ({ page, context }, testInfo) => {
    test.setTimeout(45_000);
    const headers = await authenticate(context, theme);
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(base);
    const retryLabel = testInfo.retry ? ` 重试 ${testInfo.retry}` : '';
    const title = `今天15点到16点创建日程，主题为合成复核 ${width} ${theme}${retryLabel}`;
    await page.locator('.home-composer input').fill('/schedule ' + title);
    const [submission] = await Promise.all([
      page.waitForResponse(response => response.url() === base + '/api/orbit/requests' && response.request().method() === 'POST',
        { timeout: 10_000 }),
      page.getByRole('button', { name: '发送给 Orbit' }).click(),
    ]);
    expect(submission.status()).toBe(202);
    const { request: { id, conversationId } } = await submission.json();
    await expect.poll(async () => {
      const response = await context.request.get(base + '/api/orbit/requests', { headers, params: { conversationId } });
      expect(response.ok()).toBe(true);
      const { requests } = await response.json();
      return requests.find((request: { id: string }) => request.id === id)?.state;
    }, { timeout: 12_000, message: 'The queued plan must complete before verifying its rendered card' }).toBe('completed');
    const plan = page.locator('.orbit-plan');
    await expect(plan.getByText('待确认', { exact: true })).toBeVisible();
    await surface(plan, 'background-color', 'var(--orbit-floating)');
    await surface(plan, 'border-radius', 'var(--orbit-radius-control)');
    await expect(plan).toHaveCSS('max-width', '440px');
    await expect(plan.locator('.orbit-plan-item')).toHaveCSS('border-inline-start-width', '0px');
    const rowActions = plan.locator('.orbit-plan-row-action');
    await expect(rowActions).toHaveCount(2);
    for (const button of await rowActions.all()) {
      await expect(button).toHaveCSS('border-top-width', '0px');
      await expect(button).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
      await expect(button).toHaveCSS('width', '28px');
      await expect(button).toHaveCSS('height', '28px');
      await expect(button).toHaveText('');
    }
    await expect(plan.getByRole('button', { name: '确认执行', exact: true }).locator('svg')).toHaveCount(1);
    for (const button of await plan.getByRole('button').all()) await expect(button).toHaveCSS('border-radius', '8px');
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
    await expect(toolRows).toHaveText(['图片与文件', /自动检索知识库已关闭/, /切换模型/, '通知设置']);
    await capture(page, 'composer-tools');
    await page.keyboard.press('Escape');
    await expect(more).toBeFocused();
    await page.getByRole('button', { name: '记事', exact: true }).click();
    await more.click();
    await expect(toolRows).toHaveText(['插入图片', '通知设置']);

    await page.goto(base + '/checkin');
    const meal = page.locator('li.checkin-row').filter({ has: page.getByRole('button', { name: /^记录：饮食记录 · / }) }).first();
    const mealTime = await meal.locator('time').innerText();
    expect(mealTime).toMatch(/^(?:(?:昨日|次日) )?\d{2}:\d{2}$/);
    await meal.getByRole('button', { name: '记录：饮食记录 · ' + mealTime, exact: true }).click();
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
      const compactOverview = width < 768 && await section.evaluate(el => el.matches('.activity-overview-card'));
      await expect(section).toHaveCSS('padding', compactOverview ? '12px 12px 4px' : '20px 24px');
    }
    await surface(metric, 'background-color', 'var(--orbit-floating)');
    await expect(metric).toHaveCSS('padding', width < 768 ? '12px' : '14px 18px');
    await expect(metric).toHaveCSS('border-radius', '0px');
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
  await page.clock.setFixedTime(new Date('2026-12-05T16:05:00Z'));
  const today = '2026-12-06';
  // These two 24-hour windows are 25 minutes apart. Exercise each in the
  // same card while it is open, with the account day fixed in Shanghai.
  const slots = [
    { day: '2026-12-05', startsAt: '2026-12-05T15:50:00Z', opensAt: '2026-12-05T03:50:00Z', endsAt: '2026-12-06T03:50:00Z' },
    { day: '2026-12-07', startsAt: '2026-12-06T16:15:00Z', opensAt: '2026-12-06T04:15:00Z', endsAt: '2026-12-07T04:15:00Z' },
  ];
  let index = 0, inconsistent = true;
  await page.route('**/api/checkin/day', async route => {
    const response = await route.fetch();
    const day = await response.json();
    const sample = day.instances[0];
    const instances = [{
      ...sample, ...slots[index], instanceId: 'cross-day-' + index, state: 'open', record: null,
      config: { ...sample.config, name: '跨午夜样本' },
    }];
    await route.fulfill({ json: {
      ...day, day: inconsistent ? '2026-12-05' : today, today, oldest: '2026-11-30',
      timezone: 'Asia/Shanghai', instances, adHoc: [],
    } });
  });
  await page.goto(base);
  const field = page.locator('.home-composer input');
  await field.fill('/checkin 跨午夜');
  await field.press('Enter');
  const checkin = page.getByRole('article', { name: '今日可打卡' });
  await expect(checkin.getByRole('alert')).toContainText('打卡日期或记录不完整');
  await expect(checkin.getByText('跨午夜样本 · 昨日 23:50')).toHaveCount(0);
  inconsistent = false;
  await checkin.getByRole('button', { name: '重试', exact: true }).click();
  await expect(checkin.getByText('跨午夜样本 · 昨日 23:50')).toBeVisible();
  await expect(checkin.getByText('跨午夜样本 · 次日 00:15')).toHaveCount(0);
  await page.clock.setFixedTime(new Date('2026-12-06T15:55:00Z'));
  index = 1;
  await page.evaluate(() => window.dispatchEvent(new Event('orbit:data-change')));
  await expect(checkin.getByText('跨午夜样本 · 次日 00:15')).toBeVisible();
  await expect(checkin.getByText('跨午夜样本 · 昨日 23:50')).toHaveCount(0);
});

for (const theme of ['light', 'dark']) {
  test(`Phase 3F plan with multiple operations and grouped Home commands in ${theme}`, async ({ page, context }) => {
    await authenticate(context, theme);
    await page.setViewportSize(theme === 'light' ? { width: 1440, height: 900 } : { width: 390, height: 844 });
    const timestamp = '2026-12-06T04:00:00Z';
    const messages = [
      { id: 'ordinary-reply', role: 'assistant', type: 'text', text: '一条普通回复', timestamp },
      { id: 'phase3f-plan', role: 'assistant', type: 'plan', text: '已整理好这三项日程，请核对。', timestamp, plan: {
        id: 'phase3f-plan', state: 'pending', revision: 8, warnings: [],
        operations: ['合成资料校对', '同步设计稿评审', '提交周报'].map((title, index) => ({
          type: 'create', key: String(index), title, startTime: `2026-12-0${7 + index}T15:00:00`,
        })),
      } },
    ];
    await page.route('**/api/ai-schedule/history?*', route => route.fulfill({ json: { messages, requests: [] } }));
    await page.goto(base + '/assistant');
    const article = page.locator('#orbit-message-phase3f-plan');
    const plan = article.locator('.orbit-plan');
    await expect(article).toHaveCSS('border-top-width', '0px');
    await expect(article).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await expect(page.locator('#orbit-message-ordinary-reply')).toHaveCSS('border-top-width', '1px');
    await expect(plan.locator('.orbit-plan-count')).toHaveText('3 项');
    await expect(plan.getByText('v8', { exact: true })).toHaveCount(0);
    await expect(plan.locator('.orbit-plan-item')).toHaveCount(3);
    await expect(plan.locator('.orbit-plan-item').nth(1)).toHaveCSS('border-top-width', '1px');
    await expect(plan.locator('.orbit-plan-item-title').first()).toHaveCSS('font-size', '14px');
    await expect(plan.locator('.orbit-plan-item-time').first()).toHaveCSS('font-size', '12px');
    await expect(plan.getByRole('button', { name: '取消', exact: true })).toHaveClass(/oui-button--quiet/);
    await capture(page, 'ai-multi-plan');
    await plan.getByRole('button', { name: '编辑计划项 同步设计稿评审' }).click();
    await expect(plan.getByRole('textbox', { name: '标题' })).toHaveValue('同步设计稿评审');
    await capture(page, 'ai-multi-editor');

    await page.goto(base);
    await page.getByRole('button', { name: '打开快捷指令' }).click();
    const group = page.getByRole('group', { name: '创建与记录' });
    await expect(group.getByText('创建与记录')).toHaveCSS('font-weight', '700');
    await expect(group.getByText('创建与记录')).toHaveCSS('font-family', /ui-rounded/);
    await expect(group.getByRole('option').first()).toHaveCSS('margin-inline-start', '14px');
    await capture(page, 'command-menu-hierarchy');
  });
}
