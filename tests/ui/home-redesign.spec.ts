import { expect, test, type Locator, type Page } from '@playwright/test';
import { fixtureToken } from './auth-fixture';

const base = 'http://127.0.0.1:4187';
const fixtures = [
  { id: 'first', title: '上午和团队核对交付安排', explanation: '09:30 开始，可以提前准备。', kind: 'event' },
  { id: 'second', title: '补齐个人事务清单', explanation: '今天可以安排处理。', kind: 'todo' },
  { id: 'third', title: '检查本期提醒', explanation: '本期周期事务即将到期。', kind: 'recurring' },
].map(item => ({ ...item, href: '/today', source: item.kind === 'recurring' ? 'reminder' : 'schedule' }));

async function box(locator: Locator) {
  await expect(locator).toBeVisible();
  return (await locator.boundingBox())!;
}

async function checkPage(page: Page, width: number, theme: string, name: string) {
  await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /dark/ : /^(?!.*\bdark\b)/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  await page.screenshot({ path: test.info().outputPath(name + '.png'), animations: 'disabled' });
}

for (const [width, height] of [[390, 844], [430, 932], [768, 1024], [1440, 900]]) {
  for (const theme of ['light', 'dark']) {
    test(`Orbit visual matrix ${width}×${height} ${theme}`, async ({ page, context }) => {
      const token = await fixtureToken(context, 'preview@example.invalid');
      await context.addInitScript(({ token, theme }) => {
        localStorage.setItem('aicalendar_token', token);
        localStorage.setItem('theme', theme);
      }, { token, theme });
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ reducedMotion: 'reduce' });

      let empty = false;
      await page.route('**/api/home', route => route.fulfill({ json: {
        date: '2026-12-05', generatedAt: '2026-12-05T02:00:00.000Z', timezone: 'Asia/Shanghai',
        greeting: '早上好，新的一天开始了', items: empty ? [] : fixtures, aiAvailable: !empty,
      } }));
      await page.route('**/api/home/recommendations', route => route.fulfill({ json: { status: 'ready', items: fixtures } }));
      await page.route('**/api/orbit/ai-usage', route => route.fulfill({ json: { rows: [{
        source: 'home', provider: 'workbuddy', model: 'glm-5.1', requests: 3, token_reports: 3,
        input_tokens: 360, output_tokens: 126, cost_reports: 3, cost_usd: .00063,
      }] } }));

      await page.goto(base + '/');
      const glow = () => page.locator('.app-shell[data-home]').evaluate(shell => {
        const style = getComputedStyle(shell, '::before');
        return { layers: style.backgroundImage.match(/radial-gradient/g)?.length, animation: style.animationName, duration: style.animationDuration };
      });
      expect(await glow()).toMatchObject({ layers: 2, animation: 'none' });
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      expect(await glow()).toMatchObject({ animation: 'orbit-home-spotlight', duration: '9s' });
      await page.emulateMedia({ reducedMotion: 'reduce' });
      const dock = page.getByRole('navigation', { name: '产品导航' });
      await expect(dock.getByRole('button', { name: '首页' })).toHaveAttribute('aria-current', 'page');
      await expect(dock.getByRole('button')).toHaveCount(width < 768 ? 5 : 8);
      const home = page.getByRole('region', { name: '值得关注' });
      await expect(home.getByRole('link')).toHaveCount(1);
      await expect(home.getByRole('link')).toContainText(fixtures[0].title);
      const composer = await box(page.getByRole('form', { name: '询问 Orbit' }));
      expect(composer.y + composer.height).toBeLessThan((await box(dock)).y);
      await checkPage(page, width, theme, 'home');
      const account = page.getByRole('button', { name: '个人菜单', exact: true });
      const drawer = page.getByRole('dialog', { name: '个人菜单', exact: true });
      await account.click();
      const themeButton = drawer.getByRole('button', { name: '切换主题' });
      await themeButton.click();
      await expect(page.locator('html')).toHaveClass(theme === 'light' ? /dark/ : /^(?!.*\bdark\b)/);
      await expect(themeButton).toBeFocused();
      await themeButton.click();
      const statisticsIcon = await box(drawer.getByRole('button', { name: '使用统计' }).locator('svg'));
      const signoutIcon = await box(drawer.getByRole('button', { name: '退出登录' }).locator('svg'));
      expect(Math.abs(statisticsIcon.x - signoutIcon.x)).toBeLessThanOrEqual(1);
      await checkPage(page, width, theme, 'account-drawer');
      await page.keyboard.press('Escape');
      await expect(account).toBeFocused();
      await page.mouse.move(width - 32, 145);
      await page.mouse.down();
      await page.mouse.move(width - 117, 151, { steps: 4 });
      await page.mouse.up();
      await expect(drawer).toBeVisible();
      await page.mouse.move(width - 182, 135);
      await page.mouse.down();
      await page.mouse.move(width - 83, 139, { steps: 4 });
      await page.mouse.up();
      await expect(drawer).toBeHidden();

      await home.getByRole('button', { name: /切换到下一条提醒/ }).click();
      await expect(home.getByRole('link')).toContainText(fixtures[1].title);
      await home.getByRole('button', { name: '展开全部提醒' }).click();
      await expect(home.getByRole('link')).toHaveCount(3);
      await checkPage(page, width, theme, 'home-expanded');
      await home.getByRole('button', { name: '收起提醒' }).click();
      await expect(home.getByRole('link')).toHaveCount(1);
      if (width < 768) {
        const more = dock.getByRole('button', { name: '更多' });
        await more.click();
        const sheet = page.getByRole('dialog', { name: '更多', exact: true });
        for (const name of ['今日明细', '日报', '周期提醒', '知识库', 'Tools 工具中心']) await expect(sheet.getByRole('link', { name })).toBeVisible();
        await checkPage(page, width, theme, 'more');
        await page.keyboard.press('Escape');
        await expect(more).toBeFocused();
      }
      await home.getByRole('link').click();
      await expect(page).toHaveURL(base + '/today');
      const row = page.locator('.action-row--task').first();
      const title = row.locator('.action-row-main, .action-row-label');
      const menu = row.getByRole('button').last();
      const titleSize = await box(title);
      const menuSize = await box(menu);
      expect(titleSize.width).toBeGreaterThan(140);
      expect(menuSize.x).toBeGreaterThanOrEqual(titleSize.x + titleSize.width - 1);
      expect(Math.abs(menuSize.y + menuSize.height / 2 - titleSize.y - titleSize.height / 2)).toBeLessThan(3);
      await checkPage(page, width, theme, 'today');
      await page.getByRole('button', { name: /^编辑日程：/ }).first().click();
      const editDialog = page.getByRole('dialog', { name: '编辑日程', exact: true });
      await expect(editDialog.getByRole('textbox', { name: '日程标题' })).not.toBeEmpty();
      await checkPage(page, width, theme, 'schedule-edit');
      await editDialog.getByRole('button', { name: '关闭日程编辑' }).click();

      await dock.getByRole('button', { name: '首页' }).click();
      await page.getByRole('textbox', { name: '询问 Orbit' }).fill('保留的合成草稿');
      await page.getByRole('button', { name: '带到主对话草稿' }).click();
      const chat = page.getByRole('textbox', { name: 'AI 助手输入框' });
      await expect(chat).toHaveValue(/保留的合成草稿/);
      const chatBox = await box(chat);
      expect(chatBox.y + chatBox.height).toBeLessThan((await box(dock)).y);
      await checkPage(page, width, theme, 'assistant');

      await page.goto(base + '/settings');
      await expect(page.getByRole('navigation', { name: width < 768 ? '设置入口' : '设置分类' })).toBeVisible();
      await checkPage(page, width, theme, 'settings');
      await page.goto(base + '/settings/advanced');
      await expect(page.getByText('从邮件提取事务，核对后导入。')).toBeVisible();
      await checkPage(page, width, theme, 'settings-advanced');
      await page.getByRole('link', { name: '返回设置' }).click();
      await expect(page).toHaveURL(base + '/settings');
      await expect(page.getByRole('link', { name: '返回主应用' })).toBeVisible();
      await page.goto(base + '/settings/ai');
      const provider = page.getByRole('combobox', { name: '首页模型服务' });
      const toggle = await box(page.getByRole('switch', { name: '开启首页智能推荐' }));
      expect(toggle).toMatchObject({ width: 46, height: 26 });
      await provider.click();
      const menuList = page.getByRole('listbox');
      await expect(menuList.getByRole('option', { name: 'ChatGPT' })).toBeVisible();
      const popup = page.locator('.oui-select-popup');
      await expect.poll(async () => {
        const [menu, trigger] = await Promise.all([popup.boundingBox(), provider.boundingBox()]);
        return menu && trigger ? Math.abs(menu.width - trigger.width) : Infinity;
      }).toBeLessThanOrEqual(2);
      await checkPage(page, width, theme, 'ai-select');
      await page.keyboard.press('Escape');
      await expect(provider).toBeFocused();
      await page.locator('.settings-usage-card').scrollIntoViewIfNeeded();
      await expect(page.locator('.settings-usage-card')).toContainText('0.000630');
      await checkPage(page, width, theme, 'ai-usage');

      await page.goto(base + '/schedule');
      await page.getByRole('button', { name: '添加日程', exact: true }).click();
      const editor = page.getByRole('dialog', { name: '新增日程' });
      const reminder = editor.getByRole('group', { name: '提醒', exact: true });
      await reminder.scrollIntoViewIfNeeded();
      const hourLabel = reminder.getByText('1 小时', { exact: true });
      const hourBox = await box(hourLabel);
      const groupBox = await box(reminder);
      expect(hourBox.x + hourBox.width).toBeLessThanOrEqual(groupBox.x + groupBox.width);
      await checkPage(page, width, theme, 'schedule-editor');
      const start = editor.locator('.oui-time').first().getByRole('button').first();
      await start.click();
      const picker = editor.getByRole('group', { name: '开始时间选择' });
      await expect(picker).toBeInViewport({ ratio: 1 });
      await expect(picker.getByRole('button', { name: '确定' })).toBeInViewport({ ratio: 1 });
      await checkPage(page, width, theme, 'time-picker');
      await page.keyboard.press('Escape');
      await expect(start).toBeFocused();

      empty = true;
      await page.goto(base + '/');
      await expect(page.getByRole('heading', { name: '早上好！' })).toBeVisible();
      await expect(home).toHaveCount(0);
      await expect(page.getByRole('textbox', { name: '询问 Orbit' })).toBeVisible();
      await checkPage(page, width, theme, 'home-empty');
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await dock.getByRole('button', { name: 'AI 对话' }).click();
      await expect(dock.getByRole('button', { name: 'AI 对话' }).locator('svg')).toHaveCSS('animation-name', 'orbit-dock-select');
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await expect(dock.getByRole('button', { name: 'AI 对话' }).locator('svg')).toHaveCSS('animation-name', 'none');
    });
  }
}
