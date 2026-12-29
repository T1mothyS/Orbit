import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { fixtureToken } from './auth-fixture';

const origin = 'http://127.0.0.1:4187';

test('the built menu and project page show the package version independently of the historical milestones', async ({ context, page }) => {
  const { version } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  const { baseline } = JSON.parse(readFileSync(new URL('../../project-evolution/generated.json', import.meta.url), 'utf8'));
  const token = await fixtureToken(context, 'preview-guards@example.invalid');
  await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(origin + '/');
  await page.getByRole('button', { name: '个人菜单', exact: true }).click();
  const menu = page.getByRole('dialog', { name: '个人菜单', exact: true });
  await expect(menu.getByText('Orbit ' + version, { exact: true })).toBeVisible();
  await page.goto(origin + '/project');
  const current = page.locator('.evolution-current');
  await expect(current.locator('summary')).toHaveText('v' + version);
  await current.locator('summary').press('Enter');
  await expect(current.getByText('历史收录与应用版本独立更新', { exact: true })).toBeVisible();
  await expect(current.locator('code')).toHaveText(baseline.slice(0, 7));
});
