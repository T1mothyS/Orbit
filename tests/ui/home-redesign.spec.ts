import { diagnosticScreenshot } from './visual-check';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { CHECKIN_DEFAULT, type CheckinConfig, type CheckinEntry } from '../../src/utils/checkin';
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
  await diagnosticScreenshot(page, { path: test.info().outputPath(name + '.png'), animations: 'disabled' });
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
      await page.clock.setFixedTime(new Date('2026-12-05T00:00:00.000Z'));

      let empty = false;
      await page.route('**/api/daily-reports?limit=1&*', route => route.fulfill({ json: { reports: [] } }));
      await page.route('**/api/home', route => route.fulfill({ json: {
        date: '2026-12-05', generatedAt: '2026-12-05T00:00:00.000Z', timezone: 'Asia/Shanghai',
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
      await expect(dock.getByRole('button')).toHaveCount(width < 768 ? 4 : 8);
      const home = page.getByRole('region', { name: '值得关注' });
      await expect(home.getByRole('link')).toHaveCount(1);
      await expect(home.getByRole('link')).toContainText(fixtures[0].title);
      expect(await home.locator('.home-deck-card[data-depth="1"] .home-attention-item').evaluate(el => getComputedStyle(el).textAlign)).toBe('start');
      const composer = await box(page.getByRole('form', { name: '询问 Orbit' }));
      expect(composer.y + composer.height).toBeLessThan((await box(dock)).y);
      await checkPage(page, width, theme, 'home');
      const ask = page.getByRole('textbox', { name: '询问 Orbit' });
      await ask.focus();
      await expect(dock).toBeVisible({ visible: width >= 768 });
      if (width >= 768) {
        const label = dock.locator('.dock-current');
        expect(await label.evaluate(el => getComputedStyle(el).borderLeftWidth)).toBe('1px');
        expect(await label.evaluate(el => getComputedStyle(el).color)).toBe(await dock.locator('[aria-current]').evaluate(el => getComputedStyle(el).color));
      }
      if (width < 768) {
        await page.evaluate(() => document.documentElement.style.setProperty('--orbit-vv-height', '460px'));
        const raised = await box(ask);
        expect(raised.y + raised.height).toBeLessThanOrEqual(460);
        await page.evaluate(() => document.documentElement.style.removeProperty('--orbit-vv-height'));
      }
      await ask.blur();
      await expect(dock).toBeVisible();
      const account = page.getByRole('button', { name: '个人菜单', exact: true });
      const drawer = page.getByRole('dialog', { name: '个人菜单', exact: true });
      await account.click();
      const themeButton = drawer.getByRole('button', { name: '切换主题' });
      await themeButton.click();
      for (const name of ['今日明细', '日报', '周期提醒', '知识库', 'Tools 工具中心']) {
        await expect(drawer.getByRole('button', { name, exact: true })).toBeAttached();
      }
      await expect(page.locator('html')).toHaveClass(theme === 'light' ? /dark/ : /^(?!.*\bdark\b)/);
      await expect(themeButton).toBeFocused();
      await themeButton.click();
      const footer = drawer.locator('.account-drawer-footer');
      const settings = footer.getByRole('button', { name: '设置', exact: true });
      const logout = footer.getByRole('button', { name: '退出登录', exact: true });
      await expect(drawer.locator('.oui-popup-body').getByRole('button', { name: '退出登录', exact: true })).toHaveCount(0);
      const admin = drawer.getByRole('button', { name: '管理面板', exact: true });
      const adminStyle = await admin.evaluate(element => {
        const { color, backgroundColor } = getComputedStyle(element);
        const luminance = (value: string) => value.match(/\d+/g)!.slice(0, 3).map(channel => {
          const intensity = Number(channel) / 255;
          return intensity <= 0.04045 ? intensity / 12.92 : ((intensity + 0.055) / 1.055) ** 2.4;
        }).reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
        const pair = [luminance(color), luminance(backgroundColor)].sort((a, b) => b - a);
        return { color, contrast: (pair[0] + 0.05) / (pair[1] + 0.05) };
      });
      expect(adminStyle.contrast).toBeGreaterThanOrEqual(4.5);
      expect(adminStyle.color).not.toBe(await logout.evaluate(element => getComputedStyle(element).color));
      const buttons = [settings, themeButton, logout];
      for (const button of buttons) {
        await expect(button).toHaveText('');
        await expect(button.locator('svg')).toHaveAttribute('width', '19');
        await expect(button).toHaveCSS('border-radius', '9999px');
      }
      const [left, middle, right, bar] = await Promise.all([...buttons, footer].map(box));
      for (const rect of [left, middle, right]) expect(rect).toMatchObject({ width: 44, height: 44 });
      expect(left.x).toBeCloseTo(bar.x);
      expect(middle.x - (left.x + left.width)).toBeCloseTo(10);
      expect(right.x + right.width).toBeCloseTo(bar.x + bar.width);
      expect([middle.y, right.y]).toEqual([left.y, left.y]);
      await checkPage(page, width, theme, 'account-drawer');
      await page.keyboard.press('Escape');
      await expect(account).toBeFocused();
      await page.mouse.move(width - 10, 145);
      await page.mouse.down();
      await page.mouse.move(width - 117, 151, { steps: 4 });
      await page.mouse.up();
      await expect(drawer).toBeVisible();
      await expect(drawer).toHaveCSS('translate', 'none');
      const identity = await box(drawer.locator('.account-drawer-identity'));
      const startX = identity.x + 125, startY = identity.y + 6;
      await page.mouse.move(startX, startY);
      await page.mouse.down();
      await page.mouse.move(startX + 99, startY + 4, { steps: 4 });
      await page.mouse.up();
      await expect(drawer).toBeHidden();

      await home.getByRole('button', { name: /切换到下一条提醒/ }).click();
      await expect(home.getByRole('link')).toContainText(fixtures[1].title);
      await home.locator('.home-attention-actions').getByRole('button', { name: '展开全部提醒' }).click();
      await expect(home.getByRole('link')).toHaveCount(3);
      await checkPage(page, width, theme, 'home-expanded');
      await home.getByRole('button', { name: '收起提醒' }).click();
      await expect(home.getByRole('link')).toHaveCount(1);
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
      await dock.getByRole('button', { name: 'AI 对话' }).click();
      const chat = page.getByRole('textbox', { name: 'AI 助手输入框' });
      await expect(chat).toBeVisible();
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
      let homePreferences = { enabled: false, useContext: false, selection: null };
      await page.route('**/api/home/preferences', route => {
        if (route.request().method() === 'PUT') homePreferences = route.request().postDataJSON();
        return route.fulfill({ json: homePreferences });
      });
      await page.goto(base + '/settings/ai');
      const provider = page.getByRole('combobox', { name: '首页模型服务' });
      const toggle = page.getByRole('switch', { name: '开启首页智能推荐' });
      expect(await box(toggle)).toMatchObject({ width: 46, height: 26 });
      await expect(provider).toHaveCount(0);
      await toggle.click();
      await page.getByRole('button', { name: /^首页推荐模型/ }).click();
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
      await page.getByRole('button', { name: /^用量统计/ }).click();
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
      const confirmTime = width < 768
        ? editor.getByRole('dialog', { name: '开始时间选择' }).getByRole('button', { name: '完成', exact: true })
        : picker.getByRole('button', { name: '确定', exact: true });
      await expect(confirmTime).toBeInViewport({ ratio: 1 });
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

for (const [width, height] of [[390, 844], [430, 932], [1440, 900]]) {
  for (const theme of ['light', 'dark']) {
    test(`Home check-in deck ${width}×${height} ${theme}`, async ({ page, context }) => {
      const token = await fixtureToken(context, 'preview@example.invalid');
      await context.addInitScript(({ token, theme }) => {
        localStorage.setItem('aicalendar_token', token);
        localStorage.setItem('theme', theme);
      }, { token, theme });
      await page.setViewportSize({ width, height });
      const now = new Date('2026-12-08T17:00:00+08:00');
      await page.clock.setFixedTime(now);
      const item = (title: string, icon: CheckinConfig['icon'], localStart: string, state: CheckinEntry['state'] = 'open') => {
        const startsAt = new Date(localStart + ':00+08:00');
        const halfDay = 12 * 3_600_000;
        const checkin: CheckinEntry = {
          instanceId: title, projectId: title, config: { ...CHECKIN_DEFAULT, name: title, icon, fields: ['note'] },
          day: localStart.slice(0, 10), startsAt: startsAt.toISOString(), opensAt: new Date(+startsAt - halfDay).toISOString(),
          endsAt: new Date(+startsAt + halfDay).toISOString(), state,
        };
        return { id: title, title, kind: 'checkin', source: 'checkin', href: '/checkin', checkin, explanation: '可记录至 23:30' };
      };
      const items = [
        item('尚未开放的用药', 'medicine', '2026-12-09T08:00', 'upcoming'),
        item('饮食记录', 'meal', '2026-12-08T07:30'),
        item('旧快照的未来打卡', 'meal', '2026-12-09T07:30'),
        item('早晚刷牙', 'care', '2026-12-08T22:00'),
        item('用药记录', 'medicine', '2026-12-08T22:30'),
        item('旧快照的过期打卡', 'care', '2026-12-08T04:00'),
      ];
      await page.route('**/api/daily-reports?limit=1&*', route => route.fulfill({ json: { reports: [] } }));
      await page.route('**/api/home', route => route.fulfill({ json: {
        date: '2026-12-08', timezone: 'Asia/Shanghai', generatedAt: now.toISOString(), items, aiAvailable: false,
      } }));
      await page.goto(base + '/');
      const deck = page.getByRole('region', { name: '值得关注' });
      const top = deck.locator('.home-deck-card[data-depth="0"]');
      const next = deck.getByRole('button', { name: /切换到下一条提醒/ });
      await expect(top.getByRole('button', { name: '记录打卡：饮食记录' })).toContainText('07:30 · 早餐');
      await expect(deck.locator('.home-deck-card')).toHaveCount(3);
      await expect(deck).not.toContainText(/尚未开放的用药|旧快照|可记录至|开放至/);
      await checkPage(page, width, theme, 'w3-home-stack');

      await next.click();
      await expect(top.getByRole('button', { name: '记录打卡：早晚刷牙' })).toContainText('22:00 · 晚间洗漱');
      await checkPage(page, width, theme, 'w3-home-switched');
      await next.click();
      await expect(top.getByRole('button', { name: '记录打卡：用药记录' })).toContainText('22:30 · 晚间用药');

      await deck.locator('.home-attention-actions').getByRole('button', { name: '展开全部提醒' }).click();
      const expanded = deck.locator('.home-cards-expanded');
      await expect(expanded.getByRole('listitem')).toHaveCount(3);
      await expect(expanded.getByRole('listitem').nth(0)).toContainText('07:30 · 早餐');
      await expect(expanded.getByRole('listitem').nth(1)).toContainText('22:00 · 晚间洗漱');
      await expect(expanded.getByRole('listitem').nth(2)).toContainText('22:30 · 晚间用药');
      await expect(deck).not.toContainText(/尚未开放的用药|旧快照|可记录至|开放至/);
      await checkPage(page, width, theme, 'w3-home-expanded');
      await deck.getByRole('button', { name: '收起', exact: true }).click();
      await expect(top).toContainText('22:30 · 晚间用药');
    });
  }
}

test('regular account has no admin section and logout cancellation preserves the session', async ({ page, context }) => {
  const token = await fixtureToken(context, 'preview-guards@example.invalid');
  await context.addInitScript(token => { if (location.pathname !== '/login') localStorage.setItem('aicalendar_token', token); }, token);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(base + '/');
  const account = page.getByRole('button', { name: '个人菜单', exact: true });
  await account.click();
  const drawer = page.getByRole('dialog', { name: '个人菜单', exact: true });
  await expect(drawer.locator('.account-drawer-admin')).toHaveCount(0);
  const logout = drawer.getByRole('button', { name: '退出登录', exact: true });
  await logout.click();
  const confirm = page.getByRole('dialog', { name: '退出当前登录？', exact: true });
  await expect(confirm).toHaveAccessibleDescription('本机的未发送对话草稿将清空。');
  await expect(confirm.getByRole('button', { name: '取消', exact: true })).toBeFocused();
  await confirm.getByRole('button', { name: '取消', exact: true }).click();
  await expect(confirm).toBeHidden();
  await expect(page).toHaveURL(base + '/');
  await expect(logout).toBeFocused();
  await logout.press('Escape');
  await expect(drawer).toBeHidden();
  await expect(account).toBeFocused();
  await account.press('Enter');
  await logout.focus();
  await logout.press('Enter');
  await confirm.getByRole('button', { name: '退出登录', exact: true }).click();
  await expect(page).toHaveURL(base + '/login');
  expect(await page.evaluate(() => localStorage.getItem('aicalendar_token'))).not.toBe(token);
});

test('latest received report supports long press, skip, hide, restore and reading', async ({ page, context }) => {
  const token = await fixtureToken(context, 'preview@example.invalid');
  await context.addInitScript(token => localStorage.setItem('aicalendar_token', token), token);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('**/api/home', route => route.fulfill({ json: {
    date: '2026-12-27', timezone: 'Asia/Shanghai', items: [], aiAvailable: false,
  } }));
  const card = page.getByRole('link', { name: /未读日报/ });
  await page.goto(base + '/');
  const bounds = await box(card);
  await page.mouse.move(bounds.x + 40, bounds.y + 30);
  await page.mouse.down();
  await expect(page.getByRole('dialog', { name: '卡片选项' })).toBeVisible();
  await page.mouse.up();
  await expect(page).toHaveURL(base + '/');
  await diagnosticScreenshot(page, { path: test.info().outputPath('report-options.png'), animations: 'disabled' });
  await page.getByRole('button', { name: '本次跳过' }).click();
  await expect(card).toHaveCount(0);
  await page.reload();
  await expect(card).toBeVisible();
  await page.getByRole('button', { name: '当前卡片更多操作' }).press('Enter');
  await page.getByRole('button', { name: '不再显示日报' }).click();
  await page.reload();
  await expect(card).toHaveCount(0);
  await page.getByRole('button', { name: /恢复全部隐藏项目/ }).click();
  await card.click();
  await expect(page.locator('.daily-report-reader-markdown')).toBeVisible();
  const response = page.waitForResponse(r => r.url().includes('/api/daily-reports?limit=1&'));
  await page.goBack();
  await response;
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
  await expect(card).toHaveCount(0);
});

test('首页日程编辑收到其他事项的成功响应时保留输入并要求核对', async ({ page, context }) => {
  const token = await fixtureToken(context, 'preview-guards@example.invalid');
  await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  const item = { ...fixtures[0], href: '/today?schedule=first' };
  await page.route('**/api/home', route => route.fulfill({ json: {
    date: '2026-12-27', timezone: 'Asia/Shanghai', items: [item], aiAvailable: false,
  } }));
  await page.route('**/api/daily-reports?limit=1&*', route => route.fulfill({ json: { reports: [] } }));
  let writes = 0;
  const schedule = { id: 'first', title: item.title, start_time: '2026-12-27T10:00:00',
    calendar_id: 'personal', all_day: false, is_completed: false,
    type: 'event', category: 'other', priority: 'medium', reminders: [] };
  await page.route('**/api/schedules/first', route => {
    if (route.request().method() === 'PATCH') {
      writes++;
      return route.fulfill({ json: { schedule: { ...schedule, id: 'second' } } });
    }
    return route.fulfill({ json: { schedule, expectedState: 'synthetic' } });
  });
  await page.goto(base + '/');
  await page.locator('.home-attention-item').filter({ hasText: item.title }).first().click();
  await page.getByRole('button', { name: '编辑', exact: true }).click();
  const form = page.getByRole('dialog', { name: '编辑日程', exact: true });
  const title = form.getByLabel('日程标题', { exact: true });
  await title.fill('待核对的日程');
  await form.getByRole('button', { name: '保存修改' }).click();
  await expect(form.getByRole('alert')).toContainText('保存结果待核对');
  await expect(title).toHaveValue('待核对的日程');
  await expect(form.getByRole('button', { name: '核对日程' })).toBeVisible();
  expect(writes).toBe(1);
});
