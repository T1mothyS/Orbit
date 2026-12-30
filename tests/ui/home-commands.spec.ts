import { answerConfirmation } from './confirmation';
import { diagnosticScreenshot } from './visual-check';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { fixtureToken, type IsolatedConnection } from './auth-fixture';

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

async function signIn(context: BrowserContext, theme = 'light', email = fusionEmail, connection?: IsolatedConnection) {
  let token: string;
  if (process.env.ORBIT_PHASE3BC_PREVIEW_URL) {
    const login = await context.request.post(base + '/api/auth/login', { headers: connection, data: { email, password: 'OrbitPreview123!' } });
    expect(login.ok()).toBeTruthy();
    token = (await login.json()).token;
  } else token = await fixtureToken(context, email, base, connection);
  await context.addInitScript(({ token, theme }) => {
    localStorage.setItem('aicalendar_token', token);
    localStorage.setItem('theme', theme);
  }, { token, theme });
  return { ...connection, Authorization: 'Bearer ' + token };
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
      await diagnosticScreenshot(page, { path: test.info().outputPath('home-menu.png'), animations: 'disabled' });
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

      // The synthetic account retains the conversations from earlier attempts.
      const { repeatEachIndex, retry } = test.info();
      const attempt = repeatEachIndex || retry ? ` (${repeatEachIndex}-${retry})` : '';
      const message = `请用一句话打招呼 ${width} ${theme}${attempt}`;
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
      await diagnosticScreenshot(page, { path: test.info().outputPath('home-fusion.png'), animations: 'disabled' });
      const sessionBar = page.locator('.home-session-bar');
      await expect(sessionBar.getByRole('button')).toHaveCount(1);
      await sessionBar.getByRole('button', { name: '首页' }).click();
      await expect(page.locator('.home-greeting')).toBeVisible();
      await page.goto(base + '/assistant');
      if (width < 900) await page.getByRole('button', { name: '历史对话', exact: true }).click();
      const conversation = page.locator('#orbit-history').getByRole('button', { name: message, exact: true });
      await expect(conversation).toHaveCount(1);
      await conversation.click();
      await expect(page).toHaveURL(base + '/assistant?conversation=' + body.conversationId);
      if (width < 900) await expect(page.getByRole('dialog', { name: 'Orbit', exact: true })).toBeHidden();
      // Desktop can show the identical title and the user message side by side.
      const transcript = page.locator('[data-orbit-messages]');
      const sent = transcript.locator('.orbit-user-message .orbit-message-body');
      await expect(sent).toHaveCount(1);
      await expect(sent).toHaveText(message);
      await expect(sent.getByText(message, { exact: true })).toBeVisible();

      const chatField = page.locator('textarea[aria-label="AI 助手输入框"]');
      await chatField.fill('保留草稿 https://example.invalid/a');
      await expect(slash(page)).toBeHidden();
      await chatField.fill('保留草稿 /');
      await expect(slash(page).getByRole('option', { name: /记日程/ })).toBeVisible();
      await checkCommandRow(page, '/schedule', '记日程');
      await diagnosticScreenshot(page, { path: test.info().outputPath('assistant-slash.png'), animations: 'disabled' });
      await page.keyboard.press('Escape');
      await expect(chatField).toBeFocused();
      await chatField.fill('保留草稿 @周期');
      await references(page).getByRole('option', { name: /周期提醒/ }).click();
      await expect(chatField).toHaveValue('保留草稿 ');
      await expect(page.getByRole('button', { name: '移除引用：周期提醒' })).toBeVisible();
      await chatField.fill('保留草稿 @打');
      await expect(references(page).getByRole('option', { name: /@打卡/ })).toBeVisible();
      await checkCommandRow(page, '@打卡', '引用打卡记录');
      await diagnosticScreenshot(page, { path: test.info().outputPath('assistant-reference.png'), animations: 'disabled' });
      await page.keyboard.press('Escape');
      await overflow(page, width);
      if (width < 768) {
        await expect(page.locator('.orbit-dock-area')).toBeHidden();
        await chatField.blur();
        await expect(page.locator('.orbit-dock-area')).toBeVisible();
      }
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
    await expect(page.getByRole('button', { name: '管理面板', exact: true })).toHaveCount(0);
    await expect(page.getByRole('dialog', { name: '管理面板', exact: true })).toHaveCount(0);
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
  await expect(direct.getByRole('link', { name: 'AI 记事板', exact: true })).toHaveAttribute('href', /^\/assistant\?note=/);
  await direct.getByRole('button', { name: '撤销记事' }).click();
  await expect(page.getByRole('article', { name: '已撤销记事' })).toBeVisible();
  await expect(page).toHaveURL(base + '/');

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
  const found = search.getByText('首页速记 ' + stamp, { exact: false }).first();
  await expect(found).toBeVisible();
  await search.getByRole('button', { name: '清除搜索' }).click();
  await expect(search.getByRole('searchbox', { name: '搜索关键词' })).toBeFocused();
  await expect(found).toHaveCount(0);
  for (const [id, title, link, href] of [
    ['report', '情报日报', '查看情报日报', '/reports'], ['stats', '活动报告', '查看活动报告', '/project?view=statistics'],
    ['research', '研究观点', '研究观点', '/research'], ['import', '邮箱导入', '邮箱导入', '/import'],
    ['help', '使用教程', '使用教程', '/help'], ['tools', '工具中心', '工具中心', '/tools'], ['experience', '记经历', '记经历', '/library/experience'],
  ]) {
    await input.fill('/' + id);
    await input.press('Enter');
    const feature = page.getByRole('article', { name: title, exact: true });
    await expect(feature.getByRole('link', { name: link, exact: true })).toHaveAttribute('href', href);
    await expect(feature.getByRole('link', { name: link, exact: true })).toHaveCSS('text-decoration-line', 'none');
    await expect(feature.getByRole('status').filter({ hasText: '执行成功' })).toHaveCount(0);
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

for (const [width, height] of [[390, 844], [430, 932], [1440, 900]]) {
  for (const theme of ['light', 'dark']) {
    test(`W4 command results ${width}×${height} ${theme}`, async ({ page, context }) => {
      const headers = await signIn(context, theme, 'preview@example.invalid');
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.goto(base + '/');
      await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /\bdark\b/ : /^(?!.*\bdark\b)/);
      const input = compose(page);
      const submit = async (line: string) => {
        await input.fill(line);
        await input.press('Enter');
      };
      const screenshot = async (name: string) => {
        await page.mouse.move(0, 0);
        await overflow(page, width);
        await diagnosticScreenshot(page, { path: test.info().outputPath(name + '.png'), animations: 'disabled' });
      };
      const tools = page.getByRole('article', { name: '工具中心', exact: true });
      await submit('/tools');
      const toolsLink = tools.getByRole('link', { name: '工具中心', exact: true });
      await expect(toolsLink).toBeInViewport({ ratio: 1 });
      await expect(toolsLink).toHaveCSS('text-decoration-line', 'none');
      await expect(toolsLink).toHaveAccessibleDescription('浏览和使用 Orbit 独立工具');
      await expect(tools.locator('.home-result-icon')).toHaveCSS('width', '36px');
      expect((await tools.boundingBox())!.height).toBeLessThan(76);
      await expect(tools.getByRole('button')).toHaveCount(0);
      await expect(tools.getByRole('status')).toHaveCount(0);
      await screenshot('w4-tools');

      await submit('/admin');
      const admin = page.getByRole('article', { name: '管理面板', exact: true });
      const openAdmin = admin.getByRole('button', { name: '管理面板', exact: true });
      await expect(openAdmin).toBeInViewport({ ratio: 1 });
      await expect(openAdmin).toHaveAccessibleDescription('系统配置与运行管理');
      await expect(admin.getByRole('link')).toHaveCount(0);
      await expect(admin.getByRole('button')).toHaveCount(1);
      await expect(admin.getByRole('status')).toHaveCount(0);
      await expect(page.getByText(/打开完整页面|打开管理面板/)).toHaveCount(0);
      await screenshot('w4-admin');
      await openAdmin.click({ position: { x: 6, y: 24 } });
      const panel = page.getByRole('dialog', { name: '管理面板', exact: true });
      await expect(panel).toBeVisible();
      await expect(page).toHaveURL(base + '/');
      await panel.getByRole('button', { name: '关闭管理面板' }).click();
      await expect(panel).toBeHidden();

      const note = '整理了本周项目笔记，明天核对待办。';
      await submit('/note ' + note);
      const saved = page.getByRole('article', { name: '已加入 AI 记事板', exact: true });
      const board = saved.getByRole('link', { name: 'AI 记事板', exact: true });
      await expect(saved).toContainText(note);
      await expect(board).toHaveAttribute('href', /^\/assistant\?note=/);
      await expect(board).toHaveCSS('text-decoration-line', 'none');
      await screenshot('w4-note-success');
      const turns = page.locator('.home-command-turn');
      await expect(turns).toHaveCount(3);
      await expect(turns.locator('.home-command-message')).toHaveText(['/tools', '/admin', '/note ' + note]);
      for (const card of [tools, admin, saved]) await expect(card).toBeInViewport({ ratio: 1 });
      await expect(input).toBeInViewport({ ratio: 1 });
      await screenshot('w4-command-conversation');

      const href = (await board.getAttribute('href'))!;
      const noteId = new URL(href, base).searchParams.get('note');
      const readNotes = async () => (await (await context.request.get(base + '/api/note-items', { headers })).json()).items;
      expect((await readNotes()).find((item: { id: string }) => item.id === noteId)?.content).toBe(note);
      const undo = saved.getByRole('button', { name: '撤销记事' });
      await undo.hover();
      await expect(page.getByRole('tooltip', { name: '撤销', exact: true })).toBeVisible();
      await undo.click();
      const undone = page.getByRole('article', { name: '已撤销记事' });
      await expect(undone).toContainText(note);
      await expect(undone.getByRole('button', { name: '撤销记事' })).toHaveCount(0);
      await expect(undone.getByRole('link')).toHaveCount(0);
      await expect(page).toHaveURL(base + '/');
      expect((await readNotes()).some((item: { id: string }) => item.id === noteId)).toBe(false);
      await screenshot('w4-note-undone');
      await toolsLink.click({ position: { x: 6, y: 24 } });
      await expect(page).toHaveURL(base + '/tools');
    });
  }
}

test('note card waits for the server, retries failure, expands the body and opens the saved note', async ({ page, context }) => {
  const headers = await signIn(context);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(base + '/');
  let allowFailure!: () => void;
  const gatedFailure = new Promise<void>(resolve => { allowFailure = resolve; });
  let failOnce = true;
  await page.route('**/api/note-items', async route => {
    if (route.request().method() !== 'POST' || !failOnce) return route.continue();
    failOnce = false;
    await gatedFailure;
    await route.fulfill({ status: 503, json: { error: '记事暂时无法保存，请稍后再试' } });
  });
  const input = compose(page);
  await input.fill('/tools');
  await input.press('Enter');
  await input.fill('/help');
  await input.press('Enter');
  const text = '本周会议纪要和后续安排'.repeat(34) + '正文末尾';
  await input.fill('/note ' + text);
  await input.press('Enter');
  const saving = page.getByRole('article', { name: '正在保存…' });
  try {
    await expect(saving.getByRole('status')).toHaveText('正在保存…');
    await expect(page.getByRole('article', { name: '已加入 AI 记事板' })).toHaveCount(0);
  } finally { allowFailure(); }
  const failed = page.getByRole('article', { name: '记事保存失败' });
  await expect(failed.getByRole('alert')).toContainText('记事暂时无法保存，请稍后再试');
  await expect(failed.getByRole('link')).toHaveCount(0);
  const feed = page.locator('.home-embedded-chat .schedule-ai-reading-column').locator('..');
  await expect.poll(() => feed.evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThan(80);
  await expect.poll(() => feed.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(1);
  const retry = failed.getByRole('button', { name: '重试' });
  await feed.evaluate(el => { el.scrollTop -= 150; });
  await expect.poll(() => feed.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeGreaterThan(80);
  await retry.click();
  const saved = page.getByRole('article', { name: '已加入 AI 记事板' });
  await expect(saved).toBeVisible();
  await expect.poll(() => feed.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(1);
  const expand = saved.getByRole('button', { name: '展开正文' });
  await expect(expand).toHaveAttribute('aria-expanded', 'false');
  const height = (await saved.locator('.home-result-body p').boundingBox())!.height;
  await expand.click();
  await expect(saved.getByRole('button', { name: '收起正文' })).toHaveAttribute('aria-expanded', 'true');
  await expect(saved.locator('.home-result-body p')).toContainText('正文末尾');
  expect((await saved.locator('.home-result-body p').boundingBox())!.height).toBeGreaterThan(height);
  await saved.getByRole('button', { name: '收起正文' }).click();
  await overflow(page, 390);
  await expect(input).toBeInViewport({ ratio: 1 });
  const link = saved.getByRole('link', { name: 'AI 记事板', exact: true });
  const href = (await link.getAttribute('href'))!;
  const noteId = new URL(href, base).searchParams.get('note');
  expect(noteId).toBeTruthy();
  await link.click();
  await expect(page).toHaveURL(base + href);
  await expect(page.locator('.note-board-drawer').locator('#orbit-note-' + noteId).getByText(text, { exact: true })).toBeVisible();
  expect((await context.request.delete(base + '/api/note-items/' + noteId, { headers })).ok()).toBeTruthy();
});

test('Home AI commands and plan cards stay local until explicit confirmation', async ({ page, context }) => {
  const planEmail = process.env.ORBIT_PHASE3BC_PREVIEW_URL ? 'preview-home-plan@example.invalid' : 'preview-checkin-actions@example.invalid';
  // The UI work can outlast the preview server's idle timeout. Keep cookies, not idle sockets.
  const headers = await signIn(context, 'light', planEmail, { Connection: 'close' });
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
    const response = await page.request.get(base + '/api/schedules', { headers, maxRetries: 0 });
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
  await answerConfirmation(page, false, () => page.locator('.home-session-bar').getByRole('button', { name: '首页' }).click());
  await expect(page.getByRole('textbox', { name: '标题', exact: true })).toHaveValue('合成资料校对（待放弃）');
  expect(await countPlans()).toBe(before);
  await page.getByRole('button', { name: '保存这项' }).click();
  await expect(page.getByRole('button', { name: /编辑计划项 合成资料校对（待放弃）/ })).toBeVisible();
  await diagnosticScreenshot(page, { path: test.info().outputPath('home-plan-edited.png'), animations: 'disabled' });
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

test('all four scheduling entries confirm a Chinese clock range and show the persisted calendar item', async ({ page, context }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.clock.setFixedTime(new Date('2026-12-09T02:00:00Z'));
  const headers = await signIn(context, 'light', 'preview-schedule-recovery@example.invalid');
  await page.addInitScript(() => Object.defineProperty(window, 'Notification', { configurable: true, value: undefined }));
  const text = '提醒我明天11点00-11点20去理发 高优先级';
  let failedNetwork = false;
  let failNext = false;
  const requests: string[] = [];
  await page.route('**/api/orbit/requests', route => {
    if (route.request().method() !== 'POST') return route.continue();
    const body = route.request().postDataJSON();
    requests.push(body.text);
    if (failNext) { failNext = false; failedNetwork = true; return route.abort(); }
    return route.continue({ postData: JSON.stringify({ ...body, targetDate: '2026-12-09' }) });
  });
  const count = async () => {
    const response = await context.request.get(base + '/api/schedules', { headers });
    return (await response.json()).schedules.filter((item: { title: string }) => item.title === '理发').length;
  };

  const initial = await count();
  for (const [index, [pathname, slash]] of ([['/', false], ['/', true], ['/assistant', false], ['/assistant', true]] as const).entries()) {
    await page.goto(base + pathname);
    const input = pathname === '/' ? compose(page) : page.getByLabel('AI 助手输入框', { exact:true });
    const draft = slash ? '/schedule ' + text : text;
    await input.fill(draft);
    if (pathname === '/assistant') await expect(page.getByRole('button',{name:'发送',exact:true})).toBeEnabled();
    if (index === 2) failNext = true;
    const submit = () => input.press(pathname === '/' ? 'Enter' : 'Control+Enter');
    await submit();
    if (index === 2) {
      await expect.poll(() => failedNetwork).toBe(true);
      await expect(input).toHaveValue(draft);
      await expect(page.getByRole('button',{name:'发送',exact:true})).toBeEnabled();
      await submit();
    }
    const confirm = page.getByRole('button', {name:'确认执行',exact:true});
    await expect(confirm).toBeVisible();
    expect(requests.at(-1)).toBe(slash ? '请根据以下内容起草待确认的日程：' + text : text);
    expect(await count()).toBe(initial + index);
    await diagnosticScreenshot(page, { path:test.info().outputPath(`p0-entry-${index + 1}.png`),fullPage:true,animations:'disabled' });
    const confirmation = page.waitForResponse(res => res.url().endsWith('/api/ai-chat/confirm') && res.request().method() === 'POST');
    await confirm.click();
    const response = await confirmation;
    expect(response.ok()).toBe(true);
    const { changedDetails } = await response.json();
    expect(changedDetails.created).toHaveLength(1);
    const [item] = changedDetails.created;
    expect(item).toMatchObject({title:'理发',start_time:'2026-12-10T11:00:00',end_time:'2026-12-10T11:20:00',priority:'high',reminders:['15']});
    const rule = await context.request.get(base + '/api/orbit/schedules/' + item.id + '/reminder', { headers });
    expect(await rule.json()).toMatchObject({ enabled:true, minutes:15 });
    expect(await count()).toBe(initial + index + 1);
    await page.goto(base + '/schedule?schedule=' + item.id + '&date=2026-12-10');
    await expect(page.getByRole('dialog').getByText('理发', {exact:true})).toBeVisible();
    await diagnosticScreenshot(page, { path:test.info().outputPath(`p0-calendar-${index + 1}.png`),fullPage:true,animations:'disabled' });
  }
  expect(requests).toHaveLength(5);
});
