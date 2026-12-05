import { expect, test, type Page } from '@playwright/test';
import { CHECKIN_DEFAULT } from '../../src/utils/checkin';
import { fixtureToken } from './auth-fixture';

const base = 'http://127.0.0.1:4187';
async function verifyLayout(page: Page, width: number, label: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  await page.screenshot({ path: test.info().outputPath(label + '.png'), animations: 'disabled' });
}

for (const [width, height] of [[390, 844], [430, 932], [768, 1024], [1440, 900]]) {
  for (const theme of ['light', 'dark']) {
    test(`Check-in matrix ${width}×${height} ${theme}`, async ({ page, context }) => {
      const token = await fixtureToken(context, 'preview-checkin@example.invalid');
      await context.addInitScript(({ token, theme }) => {
        localStorage.setItem('aicalendar_token', token);
        localStorage.setItem('theme', theme);
      }, { token, theme });
      await page.setViewportSize({ width, height });
      await page.goto(base + '/');
      const dock = page.getByRole('navigation', { name: '产品导航' });
      await dock.getByRole('button', { name: '打卡', exact: true }).click();
      await expect(page.getByRole('heading', { name: '打卡', exact: true })).toBeVisible();
      await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /\bdark\b/ : /^(?!.*\bdark\b)/);
      await expect(dock.getByRole('button', { name: '打卡' })).toHaveAttribute('aria-current', 'page');
      await expect(page.getByRole('button', { name: '时间线' })).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByRole('region', { name: '计划打卡' }).getByText('喝一杯水')).toBeVisible();
      await verifyLayout(page, width, 'checkin-timeline');
      await page.getByRole('button', { name: '清单', exact: true }).click();
      await expect(page.getByRole('button', { name: '清单', exact: true })).toHaveAttribute('aria-pressed', 'true');
      await verifyLayout(page, width, 'checkin-list');
      await page.getByRole('tab', { name: '历史' }).click();
      await page.getByRole('button', { name: '前一天' }).click();
      await expect(page.getByRole('button', { name: '后一天' })).toBeEnabled();
      await verifyLayout(page, width, 'checkin-history');
      await page.getByRole('tab', { name: '项目' }).click();
      await page.getByRole('button', { name: '编辑项目：饮食记录' }).click();
      const edit = page.getByRole('dialog', { name: '编辑项目' });
      await expect(edit.getByRole('textbox', { name: '项目名称' })).toHaveValue('饮食记录');
      await verifyLayout(page, width, 'checkin-project-sheet');
      await page.keyboard.press('Escape');
      await expect(edit).toBeHidden();
    });
  }
}

test('Home completes and undoes simple plans and saves complex records without leaving Home', async ({ page, context, request }) => {
  const token = await fixtureToken(context, 'preview-checkin-actions@example.invalid');
  const headers = { Authorization: 'Bearer ' + token };
  expect((await request.get(base + '/api/checkin/day')).status()).toBe(401);
  for (const project of [
    { ...CHECKIN_DEFAULT, name: '合成喝水', times: ['00:00'], windowMinutes: 1440 },
    { ...CHECKIN_DEFAULT, name: '合成体重', times: ['00:00'], windowMinutes: 1440, fields: ['number','note'], required: ['number'], unit: 'kg' },
  ]) {
    expect((await request.post(base + '/api/checkin/projects', { data: project, headers })).ok()).toBeTruthy();
  }
  await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  await page.goto(base + '/');
  const simple = page.getByRole('button', { name: '完成打卡：合成喝水' });
  if (!(await simple.isVisible())) await page.getByRole('button', { name: '展开全部提醒' }).click();
  await simple.click();
  const undo = page.getByRole('button', { name: '撤销' });
  await expect(undo).toBeVisible();
  await expect(simple).toBeHidden();
  await undo.click();
  const complex = page.getByRole('button', { name: '记录打卡：合成体重' });
  await expect(page.getByRole('status').filter({ hasText: '已撤销打卡' })).toBeVisible();
  if (!(await complex.isVisible())) await page.getByRole('button', { name: '展开全部提醒' }).click();
  await complex.click();
  const sheet = page.getByRole('dialog', { name: '合成体重' });
  await sheet.getByRole('spinbutton', { name: /数值/ }).fill('65.4');
  await sheet.getByRole('textbox', { name: '备注' }).fill('合成数据');
  await sheet.getByRole('button', { name: '保存记录' }).click();
  await expect(sheet).toBeHidden();
  await expect(page).toHaveURL(base + '/');
  await page.getByRole('navigation', { name: '产品导航' }).getByRole('button', { name: '打卡', exact: true }).click();
  await expect(page.getByText('65.4 kg · 合成数据')).toBeVisible();
});
