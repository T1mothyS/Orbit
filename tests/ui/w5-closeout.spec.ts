import { diagnosticScreenshot } from './visual-check';
import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { fixtureToken } from './auth-fixture';

const base = 'http://127.0.0.1:4187';
const themes = ['light', 'dark'] as const;
const sizes = [[390, 844], [430, 932], [1440, 900]] as const;

async function signIn(context: BrowserContext, theme = 'light', email = 'preview-settings@example.invalid') {
  const token = await fixtureToken(context, email);
  await context.addInitScript(({ token, theme }) => {
    localStorage.setItem('aicalendar_token', token);
    localStorage.setItem('theme', theme);
  }, { token, theme });
  return { Authorization: 'Bearer ' + token };
}

async function capture(page: Page, name: string, width: number, theme: string) {
  await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /\bdark\b/ : /^(?!.*\bdark\b)/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  await diagnosticScreenshot(page, { path: test.info().outputPath(name + '.png'), animations: 'disabled' });
}

async function expectCalendarReady(day: Locator) {
  await expect(day).toBeVisible();
  await expect.poll(() => day.evaluate(element => {
    const popup = element.closest('.oui-calendar-picker');
    const rect = element.getBoundingClientRect();
    return !!popup && getComputedStyle(popup).opacity === '1'
      && element.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
  })).toBe(true);
}

async function expectReadableText(text: Locator, surface?: string) {
  await expect(text).toBeVisible();
  expect(await text.evaluate((element, selector) => {
    const luminance = (color: string) => color.match(/\d+/g)!.slice(0, 3).map(value => {
      const channel = Number(value) / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    }).reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0);
    const foreground = luminance(getComputedStyle(element).color);
    const background = luminance(getComputedStyle(selector ? element.closest(selector)! : element).backgroundColor);
    return (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05);
  }, surface)).toBeGreaterThanOrEqual(4.5);
}

async function choose(page: Page, field: Locator, option: string | RegExp) {
  await field.click();
  await page.getByRole('option', { name: option, exact: typeof option === 'string' }).click();
}

for (const [width, height] of sizes) for (const theme of themes) {
  test(`W5 dialogs and settings ${width}×${height} ${theme}`, async ({ page, context }) => {
    await signIn(context, theme);
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.clock.setFixedTime(new Date('2026-12-08T12:00:00'));

    await page.goto(base + '/schedule');
    await page.getByRole('button', { name: '添加日程', exact: true }).click();
    const schedule = page.getByRole('dialog', { name: '新增日程', exact: true });
    await schedule.getByLabel('日程标题', { exact: true }).fill('核对项目收尾日程');
    await schedule.getByLabel('日期', { exact: true }).fill('2026-12-08');
    const end = schedule.getByLabel('结束日期', { exact: true });
    await end.fill('2026-12-07');
    await expect(end).toHaveAttribute('aria-invalid', 'true');
    await expect(schedule.getByText('日期不能早于 2026-12-08', { exact: true })).toBeVisible();
    await expect(schedule.getByRole('button', { name: '添加日程', exact: true })).toBeDisabled();
    await schedule.getByRole('button', { name: '选择结束日期' }).click();
    const endPicker = page.getByRole('dialog', { name: '选择结束日期', exact: true });
    const lastDay = endPicker.getByRole('button', { name: '2026-12-10', exact: true });
    await expect(endPicker.getByRole('button', { name: '2026-12-07', exact: true })).toBeDisabled();
    await expectCalendarReady(lastDay);
    await capture(page, 'w5-schedule-calendar', width, theme);
    await lastDay.click();
    await expect(page.locator('.oui-calendar-picker')).toHaveCount(0);
    await expect(end).toHaveValue('2026-12-10');
    await expect(schedule.getByRole('button', { name: '添加日程', exact: true })).toBeEnabled();
    await capture(page, 'w5-schedule-form', width, theme);

    await page.goto(base + '/reminders');
    await page.getByRole('button', { name: /^(新建提醒|新建第一条提醒)$/ }).click();
    const reminder = page.getByRole('dialog', { name: '新建周期提醒', exact: true });
    await reminder.getByRole('button', { name: '生活事务', exact: true }).click();
    await reminder.getByLabel('任务名称', { exact: true }).fill('检查证件到期日');
    const anchor = reminder.getByLabel('本期到期日', { exact: true });
    await anchor.fill('2026-12-08');
    await reminder.getByRole('button', { name: '选择本期到期日' }).click();
    const reminderPicker = page.getByRole('dialog', { name: '选择本期到期日', exact: true });
    const newDueDate = reminderPicker.getByRole('button', { name: '2026-12-12', exact: true });
    await expectCalendarReady(newDueDate);
    await capture(page, 'w5-reminder-calendar', width, theme);
    await newDueDate.click();
    await expect(page.locator('.oui-calendar-picker')).toHaveCount(0);
    await expect(anchor).toHaveValue('2026-12-12');
    await capture(page, 'w5-reminder-form', width, theme);

    await page.goto(base + '/settings/ai');
    const routing = page.getByRole('button', { name: '功能模型路由', exact: true });
    await routing.click();
    await expect(page.getByRole('button', { name: /^AI 导入/ })).toBeEnabled();
    await capture(page, 'w5-settings-ai', width, theme);
    const home = page.getByRole('switch', { name: '开启首页智能推荐', exact: true });
    await expect(home).toBeEnabled();
    await home.scrollIntoViewIfNeeded();
    await capture(page, 'w5-settings-home', width, theme);

    // Keep the unrelated mailbox read unavailable while testing independent token controls.
    await page.route('**/api/user-mail-account', route => route.request().method() === 'GET'
      ? route.fulfill({status:503, json:{error:'合成邮箱暂不可用'}}) : route.continue());
    await page.goto(base + '/settings/reports');
    await page.getByRole('tab', { name: '接收与邮件', exact: true }).click();
    await expect(page.getByRole('switch', { name: '接收并转发本地日报', exact: true })).toBeEnabled();
    await expect(page.locator('#settings-mail').getByRole('alert')).toContainText('请检查网络后重试');
    const authorization = page.getByRole('button', { name: /^外部工具授权/ });
    await expect(authorization).toHaveAttribute('aria-expanded', 'false');
    await authorization.click();
    await expect(page.getByRole('button', { name: '生成令牌', exact: true })).toBeEnabled();
    await capture(page, 'w5-settings-reports', width, theme);
  });
}

test('check-in history applies a picked date immediately and rejects tomorrow', async ({ page, context }) => {
  const headers = await signIn(context, 'light', 'preview-checkin@example.invalid');
  const { today } = await (await context.request.get(base + '/api/checkin/day', { headers })).json();
  const offset = (days: number) => new Date(Date.parse(today + 'T00:00:00Z') + days * 86_400_000).toISOString().slice(0, 10);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(base + '/checkin?view=history');
  const history = page.getByLabel('历史日期', { exact: true });
  await expect(history).toHaveValue(today);
  await history.fill(offset(1));
  await expect(history).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByText('日期不能晚于 ' + today, { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '选择历史日期' }).click();
  const picker = page.getByRole('dialog', { name: '选择历史日期' });
  await expect(picker.getByRole('button', { name: offset(1), exact: true })).toBeDisabled();
  const changed = page.waitForResponse(response => response.url().includes('/api/checkin/day?date=' + offset(-1)) && response.ok());
  await picker.getByRole('button', { name: offset(-1), exact: true }).click();
  await changed;
  await expect(history).toHaveValue(offset(-1));
  await expect(history).not.toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByRole('button', { name: '后一天' })).toBeEnabled();
});

test('four preferences save immediately and roll back failed server writes', async ({ page, context }) => {
  const headers = await signIn(context, 'light', 'preview-checkin-actions@example.invalid');
  await page.setViewportSize({ width: 390, height: 844 });
  const models = [{ modelId: 'glm-5.1', name: 'GLM 5.1（合成）' }, { modelId: 'synthetic-backup', name: '备选模型（合成）' }];
  const failures = new Map<string, string>(), writes: string[] = [];
  const tracked = ['/api/schedule-model', '/api/home/preferences', '/api/orbit/ai-routing', '/api/daily-report/delivery-policy'];
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/models' || path === '/api/orbit/ai-connections/workbuddy/models') {
      return route.fulfill({ json: { models, defaultModel: 'glm-5.1' } });
    }
    if (route.request().method() !== 'GET' && tracked.includes(path)) {
      writes.push(path);
      const error = failures.get(path);
      if (error) {
        failures.delete(path);
        return route.fulfill({ status: 503, json: { error } });
      }
    }
    return route.continue();
  });
  const read = async (path: string) => {
    const response = await context.request.get(base + path, { headers });
    expect(response.ok()).toBeTruthy();
    return response.json();
  };
  await page.goto(base + '/settings/ai');
  await page.getByRole('button', { name: /^WorkBuddy/ }).click(); const model = page.getByRole('button', { name: '日程 AI 模型', exact:true });
  const picker = page.getByRole('dialog', {name: '日程 AI 模型'});
  const pickModel = async (name: string) => {
    await model.press('Enter');
    await expect(picker.getByRole('button', {name: '刷新模型列表'})).toBeEnabled();
    await picker.getByRole('button', {name, exact: true}).click();
  };
  await pickModel('备选模型（合成）');
  await expect(model).toBeEnabled();
  expect(await read(tracked[0])).toMatchObject({ model: 'synthetic-backup' });
  failures.set(tracked[0], '合成：日程模型保存失败');
  await pickModel('GLM 5.1（合成）');
  await expect(page.getByRole('alert').filter({ hasText: '合成：日程模型保存失败' })).toBeVisible();
  await expect(picker.getByRole('button', {name:'备选模型（合成）'})).toHaveAttribute('aria-pressed','true');
  await page.keyboard.press('Escape');
  await expect(model).toContainText('备选模型（合成）');
  await expect(page.getByRole('button', { name: '保存模型', exact: true })).toHaveCount(0);

  const home = page.getByRole('switch', { name: '开启首页智能推荐' });
  const homeModel = page.getByRole('combobox', { name: '首页推荐模型' });
  await expect(home).not.toBeChecked();
  await expect(homeModel).toHaveCount(0);
  failures.set(tracked[1], '合成：首页推荐开关保存失败');
  await home.click();
  await expect(page.getByRole('alert').filter({ hasText: '合成：首页推荐开关保存失败' })).toBeVisible();
  await expect(home).not.toBeChecked();
  await expect(homeModel).toHaveCount(0);
  await home.click();
  await expect(home).toBeEnabled();
  const contextSwitch = page.getByRole('switch', { name: '允许首页模型参考个人偏好' });
  await contextSwitch.click();
  await expect(contextSwitch).toBeEnabled();
  expect(await read(tracked[1])).toMatchObject({ enabled: true, useContext: true });
  await page.getByRole('button', {name: /^首页推荐模型/}).click();
  await choose(page, homeModel, '备选模型（合成）');
  await expect(homeModel).toBeEnabled();
  expect(await read(tracked[1])).toMatchObject({ selection: { provider: 'workbuddy', models: { workbuddy: 'synthetic-backup' } } });
  failures.set(tracked[1], '合成：首页模型保存失败');
  await choose(page, homeModel, 'GLM 5.1（合成）');
  await expect(page.getByRole('alert').filter({ hasText: '合成：首页模型保存失败' })).toBeVisible();
  await expect(homeModel).toHaveText('备选模型（合成）');
  await home.click();
  await expect(home).toBeEnabled();
  await expect(homeModel).toHaveCount(0);
  expect(await read(tracked[1])).toMatchObject({ enabled: false, selection: { models: { workbuddy: 'synthetic-backup' } } });
  await expect(page.getByRole('button', { name: '保存首页推荐' })).toHaveCount(0);

  await page.getByRole('button', { name: '功能模型路由' }).click();
  const connection = page.getByRole('button', { name: /^AI 导入/ });
  await expect(page.locator('.settings-route-fields button')).toHaveCount(7);
  const beforeRouting = await read(tracked[2]);
  await connection.click();
  const featureModel = page.getByRole('dialog', {name: 'AI 导入 · 选择模型'});
  const backup = featureModel.getByRole('region', {name: /^WorkBuddy/}).getByRole('button', {name: '备选模型（合成）'});
  await expect(backup).toBeEnabled();
  expect(writes.filter(path => path === tracked[2])).toHaveLength(0);
  await backup.click();
  await expect(page.getByText('AI 导入的模型路由已保存。')).toBeVisible();
  const routed = await read(tracked[2]);
  expect(routed.default).toEqual(beforeRouting.default);
  expect(routed.overrides).toEqual({ ...beforeRouting.overrides, ai_import: { connectionId: 'workbuddy', modelId: 'synthetic-backup' } });
  failures.set(tracked[2], '合成：功能路由保存失败');
  await connection.click();
  await featureModel.getByRole('button', {name:'GLM 5.1（合成）'}).click();
  await expect(page.getByRole('alert').filter({ hasText: '合成：功能路由保存失败' })).toBeVisible();
  await expect(backup).toHaveAttribute('aria-pressed','true');
  await featureModel.getByRole('button', {name:'跟随全局默认'}).click();
  await expect(connection).toBeEnabled();
  await expect(featureModel).toHaveCount(0);
  expect((await read(tracked[2])).overrides).toEqual(beforeRouting.overrides);
  await expect(page.getByRole('button', { name: '保存功能路由' })).toHaveCount(0);

  await page.goto(base + '/settings/reports');
  await page.getByRole('tab', { name: '接收与邮件', exact: true }).click();
  const local = page.getByRole('switch', { name: '接收并转发本地日报' });
  const cloud = page.getByRole('switch', { name: '接收并转发 Cloud 日报' });
  await expect(local).toBeChecked();
  await expect(cloud).not.toBeChecked();
  await cloud.click();
  await expect(cloud).toBeEnabled();
  expect((await read(tracked[3])).sources).toEqual(['local', 'cloud']);
  failures.set(tracked[3], '合成：日报来源保存失败');
  await local.click();
  await expect(page.getByRole('alert').filter({ hasText: '合成：日报来源保存失败' })).toBeVisible();
  await expect(local).toBeChecked();
  await expect(cloud).toBeChecked();
  expect((await read(tracked[3])).sources).toEqual(['local', 'cloud']);
  await expect(page.getByRole('button', { name: '保存来源设置' })).toHaveCount(0);
});

for (const [width, height] of [sizes[0], sizes[2]]) for (const theme of themes) {
  test(`W5 peripheral review ${width}×${height} ${theme}`, async ({ browser, page, context }) => {
    await signIn(context, theme, 'preview@example.invalid');
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    for (const [path, surface] of [
      ['/tools', '.tools-page'], ['/today', '.action-center-page'], ['/reminders', '.reminder-page'],
      ['/library', '.library-page'], ['/reports', '.daily-reports-page'],
    ]) {
      await page.goto(base + path);
      await expect(page.locator(surface)).toBeVisible();
      // Wait for each surface's actual data, not a quiet network interval.
      if (path === '/tools') await expect(page.locator('[data-tool-slug]')).toHaveCount(5);
      if (path === '/today') await expect(page.locator('.completed-section')).toBeVisible();
      if (path === '/reminders') await expect(page.getByRole('button', { name: /^(新建提醒|新建第一条提醒)$/ })).toBeVisible();
      if (path === '/reports') await expectReadableText(page.locator('.daily-report-source-badge.local').first());
      if (path === '/library') await expectReadableText(page.locator('.library-card-footer').first(), '.library-card');
      await capture(page, 'w5-peripheral-' + path.slice(1), width, theme);
    }

    await page.goto(base + '/');
    const composer = page.locator('.home-composer input');
    await composer.fill('/admin');
    await composer.press('Enter');
    await page.getByRole('article', { name: '管理面板' }).getByRole('button', { name: '管理面板' }).click();
    const admin = page.getByRole('dialog', { name: '管理面板', exact: true });
    const search = admin.getByRole('searchbox', { name: '搜索用户邮箱' });
    await search.fill('preview');
    await expect(search).toBeFocused();
    await expect(search).toHaveCSS('outline-style', 'none');
    await capture(page, 'w5-peripheral-admin', width, theme);
    await admin.getByRole('button', { name: '清除搜索' }).click();
    await expect(search).toBeEmpty();
    await expect(search).toBeFocused();

    const guest = await browser.newContext({ viewport: { width, height }, reducedMotion: 'reduce' });
    try {
      await guest.addInitScript(value => localStorage.setItem('theme', value), theme);
      const login = await guest.newPage();
      await login.goto(base + '/login');
      await expect(login.getByRole('button', { name: '登录', exact: true })).toBeVisible();
      await capture(login, 'w5-peripheral-login', width, theme);
    } finally { await guest.close(); }
  });
}
