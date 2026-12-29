import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { fixtureToken } from './auth-fixture';

const base = 'http://127.0.0.1:4187';

async function open(page: Page, context: BrowserContext, path: string, width: number) {
  const token = await fixtureToken(context, 'preview-guards@example.invalid');
  await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  await page.setViewportSize({ width, height: width < 768 ? 844 : 900 });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.name));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(base + path);
  return errors;
}

// Inspect styles parsed by a fresh browser, independently of chunk names and hashes.
async function styles(page: Page) {
  return page.evaluate(() => {
    const css = Array.from(document.styleSheets)
      .filter(sheet => !sheet.href || new URL(sheet.href).origin === location.origin)
      .flatMap(sheet => Array.from(sheet.cssRules, rule => rule.cssText)).join('\n');
    return {
      evolution: css.includes('.evolution-page'),
      activity: css.includes('.activity-section-heading'),
      costs: css.includes('.ai-cost-totals'),
    };
  });
}

test('project opens the timeline without loading activity report styles', async ({ page, context }) => {
  const errors = await open(page, context, '/project', 390);
  await expect(page).toHaveTitle('Orbit - 项目成长');
  await expect(page.getByRole('heading', { name: '全部成长', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: '项目成长', exact: true })).toBeFocused();
  await expect(page.getByRole('navigation', { name: '成长时间线', exact: true })).toBeVisible();
  expect(await styles(page)).toEqual({ evolution: true, activity: false, costs: false });
  expect(errors).toEqual([]);
});

test('statistics opens directly and returns from pricing to the same report', async ({ page, context }) => {
  const errors = await open(page, context, '/project?view=statistics', 1440);
  const trend = page.getByRole('heading', { name: '执行趋势', exact: true });
  const pricing = page.getByRole('link', { name: '配置模型单价' });
  await expect(page).toHaveTitle('Orbit - 个人活动报告');
  await expect(trend).toBeVisible();
  await expect(pricing).toBeVisible();
  const before = page.url();
  expect(await styles(page)).toEqual({ evolution: false, activity: true, costs: true });
  await pricing.click();
  await expect(page).toHaveURL(base + '/settings/ai#ai-usage-pricing');
  await expect(page.getByRole('button', { name: /^用量统计/ })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(before);
  await expect(page).toHaveTitle('Orbit - 个人活动报告');
  await expect(trend).toBeVisible();
  await expect(pricing).toBeVisible();
  expect(errors).toEqual([]);
});

test('pricing opens shared cost totals without a project view', async ({ page, context }) => {
  const errors = await open(page, context, '/settings/ai#ai-usage-pricing', 390);
  const usage = page.getByRole('button', { name: /^用量统计/ });
  await expect(page).toHaveTitle('Orbit - AI 与模型');
  await expect(usage).toBeVisible();
  if (await usage.getAttribute('aria-expanded') !== 'true') await usage.click();
  await expect(page.getByLabel('用量月份', { exact: true })).toBeVisible();
  const totals = page.locator('#ai-usage-pricing .ai-cost-totals');
  await expect(totals).toBeVisible();
  await expect(totals).toHaveCSS('display', 'grid');
  expect(await styles(page)).toEqual({ evolution: false, activity: false, costs: true });
  expect(errors).toEqual([]);
});
