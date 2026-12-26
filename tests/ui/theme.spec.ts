import { expect, test, type Page } from '@playwright/test';
import { fixtureToken } from './auth-fixture';

const base = 'http://127.0.0.1:4187';
const rootDark = (page: Page) => page.evaluate(() => document.documentElement.classList.contains('dark'));
const saved = (page: Page) => page.evaluate(() => localStorage.getItem('theme'));
const menu = (page: Page) => page.getByRole('button', { name: '个人菜单', exact: true });
const toggle = (page: Page) => page.getByRole('button', { name: '切换主题', exact: true });

async function followSystem(page: Page, width: number, screen: string) {
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await expect.poll(() => rootDark(page)).toBe(colorScheme === 'dark');
    expect(await saved(page)).toBeNull();
    await page.evaluate(() => document.fonts.ready);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: test.info().outputPath(`theme-${screen}-${width}-${colorScheme}.png`),
      animations: 'disabled', caret: 'hide' });
  }
}

test.beforeEach(async ({ context }) => {
  await context.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
});

for (const [width, height] of [[390, 844], [430, 932], [768, 1024], [1440, 900]]) {
  test(`system theme follows live changes on login, shell, menu and reader at ${width}`, async ({ page, context }) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
    await page.goto(base + '/login');
    await expect(page.locator('#login-email')).toBeVisible();
    await expect.poll(() => rootDark(page)).toBe(true);
    expect(await saved(page)).toBeNull();
    await followSystem(page, width, 'login');

    const token = await fixtureToken(context, 'preview@example.invalid');
    await page.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
    await page.goto(base + '/');
    await expect(menu(page)).toBeVisible();
    await followSystem(page, width, 'home');
    await menu(page).click();
    await expect(toggle(page)).toBeVisible();
    await followSystem(page, width, 'menu');
    await page.keyboard.press('Escape');
    await expect(menu(page)).toBeFocused();

    const day = new Date(Date.now() - 2 * 86400_000).toISOString().slice(0, 10);
    await page.goto(base + '/reports/' + day);
    await expect(page.getByRole('button', { name: '返回日报列表' })).toBeVisible();
    await expect(page.locator('main.daily-report-reader-page')).toHaveAttribute('aria-busy', 'false');
    await expect(page.locator('main.daily-report-reader-page')).toContainText('合成日报');
    await followSystem(page, width, 'reader');
  });
}

test('keyboard choice overrides the system, survives reload and synchronizes across tabs until cleared', async ({ page, context }) => {
  const token = await fixtureToken(context, 'preview-settings@example.invalid');
  await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  const peer = await context.newPage();
  await page.emulateMedia({ colorScheme: 'light' });
  await peer.emulateMedia({ colorScheme: 'light' });
  await Promise.all([page.goto(base + '/'), peer.goto(base + '/')]);
  await expect(menu(peer)).toBeVisible();
  await menu(page).click();
  await toggle(page).focus();
  await page.keyboard.press('Enter');
  await expect(toggle(page)).toBeFocused();
  await expect.poll(() => rootDark(page)).toBe(true);
  expect(await saved(page)).toBe('dark');
  await expect.poll(() => rootDark(peer)).toBe(true);
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.reload();
  await expect(menu(page)).toBeVisible();
  await expect.poll(() => rootDark(page)).toBe(true);
  await page.evaluate(() => localStorage.removeItem('theme'));
  await expect.poll(() => rootDark(peer)).toBe(false);
  await peer.emulateMedia({ colorScheme: 'dark' });
  await expect.poll(() => rootDark(peer)).toBe(true);
  expect(await saved(peer)).toBeNull();
});

test('invalid legacy values track the system and the first manual choice replaces them', async ({ page, context }) => {
  const token = await fixtureToken(context, 'preview@example.invalid');
  await page.addInitScript(value => {
    localStorage.setItem('aicalendar_token', value);
    localStorage.setItem('theme', 'unexpected');
  }, token);
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto(base + '/');
  await expect(menu(page)).toBeVisible();
  await expect.poll(() => rootDark(page)).toBe(true);
  await page.emulateMedia({ colorScheme: 'light' });
  await expect.poll(() => rootDark(page)).toBe(false);
  await menu(page).click();
  await toggle(page).click();
  await expect.poll(() => rootDark(page)).toBe(true);
  expect(await saved(page)).toBe('dark');
});

test('restricted theme storage keeps explicit changes usable for the current page', async ({ page, context }) => {
  const token = await fixtureToken(context, 'preview@example.invalid');
  await page.addInitScript(value => {
    localStorage.setItem('aicalendar_token', value);
    const { getItem, setItem } = Storage.prototype;
    Storage.prototype.getItem = function (key) {
      if (key === 'theme') throw new DOMException('disabled', 'SecurityError');
      return getItem.call(this, key);
    };
    Storage.prototype.setItem = function (key, value) {
      if (key === 'theme') throw new DOMException('full', 'QuotaExceededError');
      setItem.call(this, key, value);
    };
  }, token);
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto(base + '/');
  await menu(page).click({ timeout: 5000 });
  await expect.poll(() => rootDark(page)).toBe(true);
  await toggle(page).click();
  await expect.poll(() => rootDark(page)).toBe(false);
  await page.emulateMedia({ colorScheme: 'light' });
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect.poll(() => rootDark(page)).toBe(false);
  await toggle(page).click();
  await expect.poll(() => rootDark(page)).toBe(true);
});

test.describe('touch input', () => {
  test.use({ hasTouch: true, viewport: { width: 360, height: 800 } });
  test('a saved light theme resists system changes and a touch choice persists', async ({ page, context }) => {
    const token = await fixtureToken(context, 'preview@example.invalid');
    await page.addInitScript(value => {
      localStorage.setItem('aicalendar_token', value);
      if (!localStorage.getItem('theme')) localStorage.setItem('theme', 'light');
    }, token);
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto(base + '/');
    await expect(menu(page)).toBeVisible();
    await expect.poll(() => rootDark(page)).toBe(false);
    await page.emulateMedia({ colorScheme: 'light' });
    await page.emulateMedia({ colorScheme: 'dark' });
    await menu(page).tap();
    await expect.poll(() => rootDark(page)).toBe(false);
    await toggle(page).tap();
    await expect.poll(() => rootDark(page)).toBe(true);
    expect(await saved(page)).toBe('dark');
    await page.emulateMedia({ colorScheme: 'light' });
    await page.reload();
    await expect(menu(page)).toBeVisible();
    await expect.poll(() => rootDark(page)).toBe(true);
  });
});

test('a failed theme write overrides the readable old value for this page only', async ({ page, context }) => {
  const token = await fixtureToken(context, 'preview@example.invalid');
  await page.addInitScript(value => {
    localStorage.setItem('aicalendar_token', value);
    if (!localStorage.getItem('theme')) localStorage.setItem('theme', 'dark');
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === 'theme') throw new DOMException('full', 'QuotaExceededError');
      write.call(this, key, value);
    };
  }, token);
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto(base + '/');
  await menu(page).click();
  await expect.poll(() => rootDark(page)).toBe(true);
  await toggle(page).click();
  await expect.poll(() => rootDark(page)).toBe(false);
  expect(await saved(page)).toBe('dark');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect.poll(() => rootDark(page)).toBe(false);
  await page.reload();
  await expect(menu(page)).toBeVisible();
  await expect.poll(() => rootDark(page)).toBe(true);
});

test('system theme changes preserve settings text, focus and the pending draft', async ({ page, context }) => {
  const token = await fixtureToken(context, 'preview-guards@example.invalid');
  await page.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto(base + '/settings/account/profile');
  await page.getByRole('button', { name: /^个人背景/ }).click();
  await page.getByRole('button', { name: '编辑职业背景', exact: true }).click();
  const input = page.getByRole('dialog').getByRole('textbox', { name: '职业背景' });
  const draft = 'unsaved text across system theme changes';
  await input.fill(draft);
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect.poll(() => rootDark(page)).toBe(true);
  await expect(input).toBeFocused();
  await expect(input).toHaveValue(draft);
  await page.getByRole('button', { name: '保存到草稿' }).click();
  await page.emulateMedia({ colorScheme: 'light' });
  await expect.poll(() => rootDark(page)).toBe(false);
  await expect(page.getByLabel('职业背景', { exact: true })).toHaveText(draft);
  expect(await saved(page)).toBeNull();
});
