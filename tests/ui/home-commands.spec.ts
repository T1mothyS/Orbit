import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { fixtureToken } from './auth-fixture';

const base = process.env.ORBIT_PHASE3BC_PREVIEW_URL || 'http://127.0.0.1:4187';
const fusionEmail = process.env.ORBIT_PHASE3BC_PREVIEW_URL ? 'preview@example.invalid' : 'preview-checkin@example.invalid';
const compose = (page: Page) => page.getByRole('textbox', { name: '询问 Orbit', exact: true }).or(page.locator('.home-composer input[role=combobox]'));
const slash = (page: Page) => page.getByRole('listbox', { name: 'Orbit 指令', exact: true });
const references = (page: Page) => page.getByRole('listbox', { name: '引用范围建议' });
async function checkCommandRow(page: Page, label: string, description: string) {
  const row = page.getByRole('option', { name: label + ' ' + description, exact: true });
  await expect(row).toBeVisible();
  const content = row.locator(':scope > span');
  await expect(content.locator(':scope > *').first()).toHaveText(label);
  await expect(content.locator(':scope > *').last()).toHaveText(description);
  const layout = await content.evaluate(element => {
    const [main, secondary] = Array.from(element.children);
    const parent = element.closest('[role=listbox]')!;
    return {
      gap: secondary.getBoundingClientRect().left - main.getBoundingClientRect().right,
      align: getComputedStyle(element).alignItems,
      wrapping: getComputedStyle(secondary).whiteSpace,
      overflow: parent.scrollWidth - parent.clientWidth,
    };
  });
  expect(layout).toEqual({ gap: 10, align: 'baseline', wrapping: 'nowrap', overflow: 0 });
}
const overflow = (page: Page, width: number) => page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth)).then(value => expect(value).toBeLessThanOrEqual(width));

async function signIn(context: BrowserContext, theme = 'light', email = fusionEmail) {
  let token: string;
  if (process.env.ORBIT_PHASE3BC_PREVIEW_URL) {
    const login = await context.request.post(base + '/api/auth/login', { data: { email, password: 'OrbitPreview123!' } });
    expect(login.ok()).toBeTruthy();
    token = (await login.json()).token;
  } else token = await fixtureToken(context, email);
  await context.addInitScript(({ token, theme }) => {
    localStorage.setItem('aicalendar_token', token);
    localStorage.setItem('theme', theme);
  }, { token, theme });
  return { Authorization: 'Bearer ' + token };
}

async function command(page: Page, field: ReturnType<typeof compose>, query: string, name: RegExp) {
  await field.fill('/' + query);
  await slash(page).getByRole('option', { name }).click();
  await expect(field).toHaveValue('/' + query + ' ');
  await field.press('Enter');
}

for (const [width, height] of [[390,844],[430,932],[768,1024],[1440,900]]) {
  for (const theme of ['light','dark']) {
    test(`Home fusion and assistant command matrix ${width}×${height} ${theme}`, async ({ page, context }) => {
      await signIn(context, theme);
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.goto(base + '/');
      const input = compose(page), plus = page.getByRole('button', { name: '打开快捷指令' });
      await plus.click();
      const panel = page.getByRole('listbox', { name: 'Orbit 快捷指令与引用' });
      await expect(panel.getByRole('option', { name: /@知识库/ })).toBeVisible();
      await checkCommandRow(page, '/note', '速记');
      await checkCommandRow(page, '@知识库', '引用知识库资料');
      const frame = (await panel.boundingBox())!, field = (await input.boundingBox())!;
      expect(frame.x).toBeGreaterThanOrEqual(0);
      expect(frame.x + frame.width).toBeLessThanOrEqual(width);
      expect(frame.y + frame.height).toBeLessThan(field.y);
      await page.screenshot({ path: test.info().outputPath('home-menu.png'), animations: 'disabled' });
      await page.keyboard.press('ArrowDown');
      await expect(panel.getByRole('option', { name: /速记/ })).toHaveAttribute('aria-selected','true');
      await page.keyboard.press('Escape');
      await expect(plus).toBeFocused();
      await input.fill('https://example.invalid/review 以及 person@example.invalid');
      await expect(page.getByRole('listbox')).toHaveCount(0);
      await input.fill('先 /CALENDAR');
      await expect(slash(page).getByRole('option')).toHaveCount(1);
      await page.keyboard.press('Escape');
      await expect(input).toBeFocused();

      const message = `请用一句话打招呼 ${width} ${theme}`;
      await input.fill(message + ' @知');
      await page.keyboard.press('Enter');
      await expect(input).toHaveValue(message + ' @知识库 ');
      const posted = page.waitForRequest(request => request.method() === 'POST' && request.url().endsWith('/api/orbit/requests'));
      await page.getByRole('button', { name: '发送给 Orbit' }).click();
      const body = (await posted).postDataJSON();
      expect(body).toMatchObject({ text: message, contextScopes: ['library'] });
      await expect(page).toHaveURL(base + '/');
      await expect(page.locator('.home-embedded-chat').getByText('合成回复：', { exact: false })).toBeVisible();
      await overflow(page, width);
      await page.screenshot({ path: test.info().outputPath('home-fusion.png'), animations: 'disabled' });
      const sessionBar = page.locator('.home-session-bar');
      await expect(sessionBar.getByRole('button')).toHaveCount(1);
      await sessionBar.getByRole('button', { name: '首页' }).click();
      await expect(page.locator('.home-greeting')).toBeVisible();
      await page.goto(base + '/assistant');
      if (width < 900) await page.getByRole('button', { name: '历史对话', exact: true }).click();
      await page.locator('#orbit-history').getByRole('button', { name: message, exact: true }).click();
      await expect(page).toHaveURL(base + '/assistant?conversation=' + body.conversationId);
      if (width < 900) await expect(page.getByRole('dialog', { name: 'Orbit', exact: true })).toBeHidden();
      await expect(page.getByText(message, { exact: true })).toBeVisible();

      const chatField = page.locator('textarea[aria-label="AI 助手输入框"]');
      await chatField.fill('保留草稿 https://example.invalid/a');
      await expect(slash(page)).toBeHidden();
      await chatField.fill('保留草稿 /');
      await expect(slash(page).getByRole('option', { name: /记日程/ })).toBeVisible();
      await checkCommandRow(page, '/schedule', '记日程');
      await page.screenshot({ path: test.info().outputPath('assistant-slash.png'), animations: 'disabled' });
      await page.keyboard.press('Escape');
      await expect(chatField).toBeFocused();
      await chatField.fill('保留草稿 @周期');
      await references(page).getByRole('option', { name: /周期提醒/ }).click();
      await expect(chatField).toHaveValue('保留草稿 ');
      await expect(page.getByRole('button', { name: '移除引用：周期提醒' })).toBeVisible();
      await chatField.fill('保留草稿 @打');
      await expect(references(page).getByRole('option', { name: /@打卡/ })).toBeVisible();
      await checkCommandRow(page, '@打卡', '引用打卡记录');
      await page.screenshot({ path: test.info().outputPath('assistant-reference.png'), animations: 'disabled' });
      await page.keyboard.press('Escape');
      await overflow(page, width);
      await page.getByRole('navigation', { name: '产品导航' }).getByRole('button', { name: '首页', exact: true }).click();
      await expect(page.locator('.home-embedded-chat')).toHaveCount(0);
      await expect(compose(page)).toBeEmpty();
    });
  }
}

test('Home greets on its first render, ticks locally, and restores the last snapshot immediately on return', async ({ browser }) => {
  const context = await browser.newContext({ timezoneId: 'Asia/Shanghai', viewport: { width: 390, height: 844 } });
  try {
    await signIn(context, 'light', 'preview@example.invalid');
    const page = await context.newPage();
    await page.clock.install({ time: new Date('2026-12-07T00:59:05Z') });
    let requests = 0;
    let releaseHome: () => void = () => {};
    const gate = () => new Promise<void>(resolve => { releaseHome = resolve; });
    let responseGate = gate();
    await page.route('**/api/home', async route => {
      requests++;
      await responseGate;
      await route.fulfill({ json: {
        date: '2026-12-07', timezone: 'Asia/Shanghai', generatedAt: '2026-12-07T00:59:05Z',
        greeting: '早上好，新的一天开始了', aiAvailable: false,
        items: [{ id: 'fixture', title: '合成首页事项', explanation: '今日待办', href: '/today', source: 'schedule' }],
      } });
    });
    await page.goto(base + '/');
    const greeting = page.locator('.home-greeting h1');
    await expect(greeting).toHaveText('早上好！');
    await expect(page.locator('.home-greeting')).toHaveCSS('user-select', 'none');
    await expect(compose(page)).not.toHaveCSS('user-select', 'none');
    await expect.poll(() => requests).toBe(1);
    await page.clock.fastForward(60_000);
    await expect(greeting).toHaveText('上午好！');
    expect(requests).toBe(1);
    const position = (await greeting.boundingBox())!.y;
    releaseHome();
    const first = page.getByRole('link', { name: /合成首页事项/ });
    await expect(first).toBeVisible();
    expect(await page.evaluate(() => sessionStorage.getItem('orbit:home-timezone:preview-owner'))).toBe('Asia/Shanghai');

    const nav = page.getByRole('navigation', { name: '产品导航' });
    expect((await greeting.boundingBox())!.y).toBeCloseTo(position);
    await nav.getByRole('button', { name: '日程', exact: true }).click();
    await expect(page).toHaveURL(base + '/schedule');
    responseGate = gate();
    await nav.getByRole('button', { name: '首页', exact: true }).click();
    await expect(first).toBeVisible();
    await expect(greeting).toHaveText('上午好！');
    expect((await greeting.boundingBox())!.y).toBeCloseTo(position);
    await expect.poll(() => requests).toBe(2);
    releaseHome();
  } finally { await context.close(); }
});

for (const [email, admin] of [['preview@example.invalid', true], ['preview-guards@example.invalid', false]] as const) {
  test(`Home and assistant lists share admin visibility (${admin ? 'admin' : 'regular'})`, async ({ page, context }) => {
    await signIn(context, 'light', email);
    await page.goto(base + '/');
    await compose(page).fill('/admin');
    await expect(slash(page).getByRole('option', { name: '/admin 管理面板', exact: true })).toHaveCount(Number(admin));
    await page.goto(base + '/assistant');
    await page.getByRole('textbox', { name: 'AI 助手输入框' }).fill('/admin');
    const adminCommand = slash(page).getByRole('option', { name: '/admin 管理面板', exact: true });
    const adminDialog = page.getByRole('dialog', { name: '管理面板', exact: true });
    await expect(adminCommand).toHaveCount(Number(admin));
    if (admin) {
      await adminCommand.click();
      await expect(adminDialog).toBeVisible();
    } else {
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('orbit:open-admin')));
      await expect(adminDialog).toHaveCount(0);
    }
  });
}

test('Home saves schedule, periodic reminder, note and check-in through the real APIs', async ({ page, context }) => {
  await signIn(context, 'light', process.env.ORBIT_PHASE3BC_PREVIEW_URL ? fusionEmail : 'preview-checkin@example.invalid');
  await page.goto(base + '/');
  const stamp = Date.now();
  const input = compose(page);
  await input.fill('/admin');
  if (!process.env.ORBIT_PHASE3BC_PREVIEW_URL) {
    await expect(page.getByText('没有匹配的指令')).toBeVisible();
    await input.press('Enter');
    await expect(page.getByText('找不到这条指令', { exact: false })).toBeVisible();
  }
  await command(page, input, 'schedule', /记日程/);
  const schedule = page.getByRole('article', { name: '新建日程', exact: true });
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await schedule.getByRole('textbox', { name: '日程标题' }).fill('首页日程 ' + stamp);
  await schedule.getByRole('button', { name: '添加日程' }).click();
  await expect(page.getByText('日程已创建', { exact: true })).toBeVisible();
  await expect(page).toHaveURL(base + '/');

  await input.fill('/reminder 首页周期提醒 ' + stamp);
  await input.press('Enter');
  const reminder = page.getByRole('article', { name: '新建周期提醒' });
  await expect(reminder.getByRole('textbox', { name: /任务名称/ })).toHaveValue('首页周期提醒 ' + stamp);
  await reminder.getByRole('button', { name: '创建提醒' }).click();
  await expect(page.getByText('周期提醒已创建', { exact: true })).toBeVisible();

  await command(page, input, 'note', /速记/);
  await page.getByRole('textbox', { name: '速记内容' }).fill('首页速记 ' + stamp + '\n同一条记事的第二行');
  await page.getByRole('button', { name: '保存速记' }).click();
  await expect(page.getByRole('article', { name: '已加入 AI 记事板' })).toContainText('首页速记 ' + stamp);
  await expect(page.getByRole('article', { name: '已加入 AI 记事板' })).toContainText('同一条记事的第二行');
  await input.fill('@记事 直接保存 ' + stamp);
  await input.press('Enter');
  const direct = page.getByRole('article', { name: '已加入 AI 记事板' }).filter({ hasText: '直接保存 ' + stamp });
  await expect(direct.getByRole('link', { name: '打开 AI 记事板' })).toHaveAttribute('href', /^\/assistant\?note=/);
  await direct.getByRole('button', { name: '撤销记事' }).click();
  await expect(page.getByRole('article', { name: '已撤销记事' })).toBeVisible();

  await input.fill('/checkin 喝一杯水');
  await input.press('Enter');
  const checkin = page.getByRole('article', { name: '今日可打卡' });
  await checkin.getByRole('button', { name: '完成', exact: true }).first().click();
  await expect(checkin.getByRole('status').filter({ hasText: '已记录打卡' })).toBeVisible();
  await checkin.getByRole('button', { name: '撤销打卡' }).click();
  await expect(checkin.getByRole('button', { name: '完成', exact: true }).first()).toBeVisible();

  await input.fill('/search 首页速记 ' + stamp);
  await input.press('Enter');
  const search = page.getByRole('article', { name: '全站搜索' });
  await expect(search.getByText('首页速记 ' + stamp, { exact: false }).first()).toBeVisible();
  for (const [id, title] of [
    ['report', '情报日报'], ['stats', '活动报告'], ['research', '研究观点'], ['import', '邮箱导入'],
    ['help', '使用教程'], ['tools', '工具中心'], ['experience', '记经历'],
  ]) {
    await input.fill('/' + id);
    await input.press('Enter');
    const feature = page.getByRole('article', { name: title, exact: true });
    await expect(feature.getByRole('link', { name: '打开完整页面 →' })).toBeVisible();
    if (id === 'stats') {
      await expect(feature.getByText(/计划完成 \d+\/\d+/)).toBeVisible();
      await expect(feature.getByText(/本月事项新增 \d+ 条/)).toBeVisible();
    }
    await expect(page).toHaveURL(base + '/');
  }
  await expect(page).toHaveURL(base + '/');
  await page.locator('.home-session-bar').getByRole('button', { name: '首页' }).click();
  await expect(page.getByRole('article', { name: '已加入 AI 记事板' })).toHaveCount(0);
  await expect(compose(page)).toBeFocused();
});

test('Home AI commands and plan cards stay local until explicit confirmation', async ({ page, context }) => {
  const planEmail = process.env.ORBIT_PHASE3BC_PREVIEW_URL ? 'preview-home-plan@example.invalid' : 'preview-checkin-actions@example.invalid';
  const headers = await signIn(context, 'light', planEmail);
  await page.goto(base + '/');
  await page.getByRole('button', { name: '打开快捷指令' }).click();
  await page.getByRole('option', { name: /梳理今日/ }).click();
  await expect(compose(page)).toHaveValue('/today ');
  await expect(page.locator('.home-embedded-chat')).toHaveCount(0);
  await compose(page).press('Enter');
  await expect(page.locator('.home-embedded-chat').getByText('/today', { exact: true })).toBeVisible();
  await expect(page.locator('.home-embedded-chat').getByText(/合成回复/)).toBeVisible();
  await page.locator('.home-session-bar').getByRole('button', { name: '首页' }).click();
  await command(page, compose(page), 'review', /每日回顾/);
  await expect(page.locator('.home-embedded-chat').getByText('/review', { exact: true })).toBeVisible();
  await expect(page.locator('.home-embedded-chat').getByText(/合成回复/)).toBeVisible();
  await page.reload();
  await expect(page.locator('.home-embedded-chat')).toHaveCount(0);
  const countPlans = async () => {
    const response = await page.request.get(base + '/api/schedules', { headers });
    expect(response.ok()).toBeTruthy();
    const data = await response.json();
    return data.schedules.filter((value: { title: string }) => value.title === '合成资料校对').length;
  };
  const before = await countPlans();
  const draft = async () => {
    const intent = '今天15点到16点创建一个日程，标题为合成资料校对';
    const created = !await page.locator('.home-session-bar').isVisible() ? page.waitForRequest(request =>
      request.method() === 'POST' && request.url().endsWith('/api/orbit/conversations')) : undefined;
    await compose(page).fill('/schedule ' + intent);
    await page.getByRole('button', { name: '发送给 Orbit' }).click();
    if (created) expect((await created).postDataJSON()).toEqual({ title: intent });
    await expect(page.getByRole('button', { name: '确认执行' })).toBeVisible();
    expect(await countPlans()).toBe(before);
  };
  await draft();
  await page.getByRole('button', { name: /编辑计划项/ }).click();
  await page.getByRole('textbox', { name: '标题', exact: true }).fill('合成资料校对（待放弃）');
  await page.getByRole('button', { name: '保存这项' }).click();
  await expect(page.getByRole('button', { name: /编辑计划项 合成资料校对（待放弃）/ })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('home-plan-edited.png'), animations: 'disabled' });
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await expect(page.getByRole('button', { name: '确认执行' })).toHaveCount(0);
  expect(await countPlans()).toBe(before);
  await draft();
  await page.getByRole('button', { name: '确认执行' }).click();
  await expect.poll(countPlans).toBe(before + 1);
  await expect(page).toHaveURL(base + '/');
});

test('touch selection sends a real account-scoped reference directly from Home', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width:390, height:844 }, hasTouch: true, isMobile: true });
  try {
    await signIn(context);
    const page = await context.newPage();
    await page.goto(base + '/');
    await page.getByRole('button', { name: '打开快捷指令' }).tap();
    await page.getByRole('option', { name: /@知识库/ }).tap();
    await expect(compose(page)).toHaveValue('@知识库 ');
    await compose(page).fill('@知识库 查找合成阅读资料');
    const submitted = page.waitForRequest(request => request.method() === 'POST' && request.url().endsWith('/api/orbit/requests'));
    await page.getByRole('button', { name: '发送给 Orbit' }).tap();
    expect((await submitted).postDataJSON()).toMatchObject({ text: '查找合成阅读资料', contextScopes: ['library'] });
    await expect(page).toHaveURL(base + '/');
  } finally { await context.close(); }
});
