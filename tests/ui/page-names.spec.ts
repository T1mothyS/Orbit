import { expect, test, type Page } from '@playwright/test';
import { fixtureToken } from './auth-fixture';

const origin = 'http://127.0.0.1:4187';

async function open(page: Page, path: string, width: number) {
  const token = await fixtureToken(page.context(), 'preview-guards@example.invalid');
  await page.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(origin + path);
  await expect(page).toHaveURL(origin + path);
}

for (const [path, name] of [
  ['/today', '今日行动中心'],
  ['/reminders', '周期提醒'],
  ['/tools', '工具中心'],
  ['/research', '研究与观点'],
  ['/library/experience', '记录经历'],
]) {
  test(`浏览器标签显示当前页面名称 · ${name}`, async ({ page }) => {
    await open(page, path, 390);
    await expect(page).toHaveTitle(`Orbit - ${name}`);
    await expect(page).toHaveURL(origin + path);
  });
}

test('日程标签在站内切换和浏览器后退时同步，标题不包含选中的日期', async ({ page }) => {
  const path = '/schedule?date=2031-04-12';
  await open(page, path, 1440);
  await expect(page).toHaveTitle('Orbit - 日程');
  const dock = page.getByRole('navigation', { name: '产品导航' });
  await dock.getByRole('button', { name: '打卡', exact: true }).click();
  await expect(page).toHaveURL(origin + '/checkin');
  await expect(page).toHaveTitle('Orbit - 打卡');
  await page.goBack();
  await expect(page).toHaveURL(origin + path);
  await expect(page).toHaveTitle('Orbit - 日程');
});

test('桌面工具入口和旧邮件入口保留目标页名称', async ({ page }) => {
  await open(page, '/', 1440);
  await expect(page).toHaveTitle('Orbit - 个人事务中心');
  const tools = page.getByRole('navigation', { name: '产品导航' })
    .getByRole('button', { name: 'Tools 工具中心', exact: true });
  await tools.click();
  await expect(page).toHaveURL(origin + '/tools');
  await expect(page).toHaveTitle('Orbit - 工具中心');
  await expect(tools).toHaveAttribute('aria-current', 'page');
  await page.goto(origin + '/assistant?tool=email-import');
  await expect(page).toHaveURL(origin + '/import');
  await expect(page).toHaveTitle('Orbit - 邮箱导入');
  await page.goto(origin + '/assistant');
  await expect(page).toHaveTitle('Orbit - 对话');
});
