import { expect, test, type Page } from '@playwright/test';
import { fixtureToken } from './auth-fixture';

const base = 'http://127.0.0.1:4187';
function compose(page: Page) { return page.locator('.home-composer input'); }
async function typeCommand(page: Page, value: string, name: RegExp) {
  await compose(page).fill(value);
  const option = page.getByRole('listbox', { name: 'Orbit 指令', exact: true }).getByRole('option', { name });
  await expect(option).toBeVisible();
  await option.click();
}

for (const [width, height] of [[390,844],[430,932],[768,1024],[1440,900]]) {
  for (const theme of ['light','dark']) {
    test(`Home command matrix ${width}×${height} ${theme}`, async ({ page, context }) => {
      const token = await fixtureToken(context, 'preview@example.invalid');
      await context.addInitScript(({ token, theme }) => {
        localStorage.setItem('aicalendar_token', token);
        localStorage.setItem('theme', theme);
      }, {token,theme});
      await page.setViewportSize({ width, height });
      const posts: string[] = [];
      page.on('request', request => { if (request.method() === 'POST' && request.url().endsWith('/api/orbit/requests')) posts.push(request.url()); });
      await page.goto(base + '/');
      const input = compose(page), plus = page.getByRole('button', { name: '打开快捷指令' });
      await expect(page.getByRole('link', { name: '今日明细', exact: true })).toHaveAttribute('href','/today');
      await plus.click();
      const panel = page.getByRole('listbox', { name: 'Orbit 快捷指令与引用' });
      await expect(panel).toBeVisible();
      await expect(panel.getByRole('option', { name: /管理面板/ })).toHaveCount(1);
      await expect(panel.getByRole('option', { name: /@知识库/ })).toHaveCount(1);
      const frame = (await panel.boundingBox())!, field = (await input.boundingBox())!;
      expect(frame.x).toBeGreaterThanOrEqual(0);
      expect(frame.x + frame.width).toBeLessThanOrEqual(width);
      expect(frame.y + frame.height).toBeLessThan(field.y);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.screenshot({ path:test.info().outputPath('home-command-menu.png'),animations:'disabled' });
      await page.keyboard.press('ArrowDown');
      await expect(panel.getByRole('option', { name: /速记/ })).toHaveAttribute('aria-selected','true');
      await page.keyboard.press('Escape');
      await expect(plus).toBeFocused();
      await expect(panel).toBeHidden();

      await input.fill('https://example.invalid/review 以及 person@example.invalid');
      await expect(page.getByRole('listbox')).toHaveCount(0);
      await input.fill('先 /CALENDAR');
      const slash = page.getByRole('listbox', { name: 'Orbit 指令', exact: true });
      await expect(slash.getByRole('option')).toHaveCount(1);
      await expect(slash.getByRole('option')).toContainText('记日程');
      await page.keyboard.press('Escape');
      await expect(input).toBeFocused();
      await expect(slash).toBeHidden();

      await input.fill('核对这些资料 @知');
      const refs = page.getByRole('listbox', { name: '引用范围建议' });
      await expect(refs.getByRole('option', { name: /知识库/ })).toBeVisible();
      await page.keyboard.press('Enter');
      await expect(page.getByRole('button', { name: '移除引用：知识库' })).toBeVisible();
      await input.fill('核对这些资料 @habit');
      await refs.getByRole('option', { name: /打卡/ }).click();
      await expect(page.getByRole('button', { name: '移除引用：打卡' })).toBeVisible();
      await page.getByRole('button', { name: '移除引用：打卡' }).click();
      await expect(input).toBeFocused();
      await page.getByRole('button', { name: '带到主对话草稿' }).click();
      await expect(page).toHaveURL(base + '/assistant');
      await expect(page.getByRole('textbox', { name: 'AI 助手输入框' })).toHaveValue('核对这些资料');
      await expect(page.getByRole('button', { name: '移除引用：知识库' })).toBeVisible();
      expect(posts).toHaveLength(0);
    });
  }
}

test('commands reach the real editors, openers and review drafts without mutating data', async ({ page, context }) => {
  const token = await fixtureToken(context, 'preview-checkin@example.invalid');
  await context.addInitScript(token => localStorage.setItem('aicalendar_token', token), token);
  const home = () => page.goto(base + '/');
  await home();
  await compose(page).fill('/admin');
  await expect(page.getByText('没有匹配的指令')).toBeVisible();
  await expect(page.getByRole('option', { name: /管理面板/ })).toHaveCount(0);

  await typeCommand(page, '/search', /全站搜索/);
  const search = page.getByRole('dialog', { name: '统一搜索' });
  await expect(search).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(compose(page)).toBeFocused();

  await typeCommand(page, '/checkin', /打卡/);
  const checkin = page.getByRole('dialog', { name: '随手记录' });
  await expect(checkin.getByRole('combobox', { name:'选择打卡项目' })).toBeVisible();
  await checkin.getByRole('button', { name: '继续' }).click();
  await expect(page.getByRole('dialog', { name: /喝一杯水|饮食记录|每日体重|每周腰围/ })).toBeVisible();
  await expect(page).toHaveURL(base + '/');

  await home();
  await typeCommand(page, '/schedule', /记日程/);
  await expect(page).toHaveURL(base + '/schedule');
  await expect(page.getByRole('dialog', { name: '新增日程' })).toBeVisible();
  await home();
  await typeCommand(page, '/reminder', /周期提醒/);
  await expect(page).toHaveURL(base + '/reminders');
  await expect(page.getByRole('dialog', { name: /创建|新增|添加|新建/ })).toBeVisible();
  await home();
  await typeCommand(page, '/note', /速记/);
  await expect(page.getByRole('textbox', { name: '记事输入框' })).toBeVisible();
  await home();
  await typeCommand(page, '/today', /梳理今日/);
  await expect(page.getByRole('textbox', { name: 'AI 助手输入框' })).toHaveValue(/查看今天的日程和待办/);
  await expect(page.getByRole('button', { name: '移除引用：周期提醒' })).toBeVisible();
  await home();
  await typeCommand(page, '/review', /每日回顾/);
  await expect(page.getByRole('textbox', { name: 'AI 助手输入框' })).toHaveValue(/回顾今天的进展/);
  await expect(page.getByRole('button', { name: '移除引用：打卡' })).toBeVisible();
});

test('touch selection keeps an account reference in the draft until the real send button is tapped', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width:390, height:844 }, hasTouch: true, isMobile: true });
  try {
    const token = await fixtureToken(context, 'preview@example.invalid');
    await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
    const page = await context.newPage();
    let submitted: unknown;
    await page.route('**/api/models', route => route.fulfill({ json: {
      models: [{ modelId: 'glm-5.1', displayName: '合成模型' }], defaultModel: 'glm-5.1',
    } }));
    await page.route('**/api/orbit/requests', route => {
      if (route.request().method() === 'POST') submitted = route.request().postDataJSON();
      return route.continue();
    });
    await page.goto(base + '/');
    await page.getByRole('button', { name: '打开快捷指令' }).tap();
    await page.getByRole('option', { name: /@知识库/ }).tap();
    await expect(page.getByRole('button', { name: '移除引用：知识库' })).toBeVisible();
    await compose(page).fill('查找合成阅读资料');
    await page.getByRole('button', { name: '带到主对话草稿' }).tap();
    await expect(page.getByRole('textbox', { name: 'AI 助手输入框' })).toHaveValue('查找合成阅读资料');
    expect(submitted).toBeUndefined();
    const send = page.getByRole('button', { name: '发送', exact: true });
    await expect(send).toBeEnabled();
    await send.tap();
    await expect.poll(() => submitted).toMatchObject({ text: '查找合成阅读资料', contextScopes: ['library'] });
  } finally { await context.close(); }
});
