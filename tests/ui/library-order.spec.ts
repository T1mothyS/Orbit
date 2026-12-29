import { expect, test } from '@playwright/test';
import { fixtureToken } from './auth-fixture';
import { diagnosticScreenshot } from './visual-check';

const base = 'http://127.0.0.1:4187';
const initial = 'created_desc';

for (const [width, theme] of [[320, 'dark'], [390, 'light'], [768, 'dark'], [1440, 'light']] as const) {
  test(`library exposes current field and direction without counting sort as a filter at ${width} ${theme}`, async ({ context, page }) => {
    const token = await fixtureToken(context, 'preview-guards@example.invalid');
    await context.addInitScript(({ token, theme }) => {
      localStorage.setItem('aicalendar_token', token);
      localStorage.setItem('theme', theme);
    }, { token, theme });
    await page.setViewportSize({ width, height: width <= 390 ? 640 : 820 });
    let sort = initial;
    const writes: string[] = [], orders: string[] = [];
    await page.route(base + '/api/library/preferences', route => {
      if (route.request().method() === 'PUT') {
        sort = route.request().postDataJSON().sort;
        writes.push(sort);
      }
      return route.fulfill({ json: { success: true, preference: { sort } } });
    });
    await page.route(base + '/api/library?*', route => {
      const order = new URL(route.request().url()).searchParams.get('sort')!;
      orders.push(order);
      return route.fulfill({ json: { total: 0, items: [], sort: order } });
    });
    await page.goto(base + '/library');
    await expect(page.getByText('显示 0 条，共 0 条')).toBeVisible();
    const trigger = page.getByRole('button', { name: '筛选与排序', exact: true });
    const title = (await page.getByRole('heading', { name: '知识库', exact: true }).boundingBox())!;
    const filter = (await trigger.boundingBox())!;
    expect(Math.abs(title.y + title.height / 2 - filter.y - filter.height / 2)).toBeLessThan(12);
    expect(title.x + title.width).toBeLessThanOrEqual(filter.x);
    const panel = page.getByRole('dialog', { name: '筛选与排序' });
    await trigger.click();
    const combo = panel.getByRole('combobox', { name: '知识库排序' });
    await combo.click();
    await page.getByRole('option', { name: '名称正序', exact: true }).click();
    await expect(combo).toContainText('名称正序');
    await expect(panel.getByRole('button', { name: '重置' })).toBeEnabled();
    await expect(page.locator('.library-filter-count')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
    const row = page.getByRole('group', { name: '排序方式' });
    const buttons = row.getByRole('button');
    await expect(buttons).toHaveCount(3);
    const name = row.getByRole('button', { name: /名称/ });
    await expect(name).toHaveAccessibleName('名称正序，切换为名称倒序');
    await expect(name).toHaveAttribute('aria-pressed', 'true');
    await name.focus();
    await page.keyboard.press('Enter');
    await expect(name).toHaveAccessibleName('名称倒序，切换为名称正序');
    await expect(name).toBeFocused();
    const updated = row.getByRole('button', { name: /修改/ });
    await expect(updated).toBeEnabled();
    await updated.press('Space');
    await expect(updated).toHaveAccessibleName('修改时间倒序，切换为修改时间正序');
    await expect(updated).toHaveAttribute('aria-pressed', 'true');
    await expect(name).toHaveAttribute('aria-pressed', 'false');
    await expect(updated).toBeFocused();
    await expect.poll(() => orders.at(-1)).toBe('updated_desc');
    await expect(page.locator('.library-filter-count')).toHaveCount(0);
    expect(writes).toEqual(['title_asc', 'title_desc', 'updated_desc']);
    await page.evaluate(() => document.fonts.ready);
    for (const button of await buttons.all()) {
      await expect(button).toBeInViewport({ ratio: 1 });
      const box = (await button.boundingBox())!;
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
    }
    expect(await page.evaluate(() => Math.max(document.documentElement.scrollWidth - innerWidth,
      ...Array.from(document.querySelectorAll('.library-page, .library-list-meta'), el => el.scrollWidth - el.clientWidth)))).toBeLessThanOrEqual(1);
    await trigger.click();
    await panel.getByRole('combobox', { name: '筛选内容形态' }).click();
    await page.getByRole('option', { name: '正式知识', exact: true }).click();
    await expect(panel.getByRole('status')).toContainText('1 项');
    await page.keyboard.press('Escape');
    await expect(page.locator('.library-filter-count')).toHaveText('1');
    await expect(page.getByText('还没有符合条件的内容')).toBeVisible();
    await expect(page.getByText('点上方的筛选条件即可清除。')).toBeVisible();
    await diagnosticScreenshot(page, { path: test.info().outputPath(`fields-${width}.png`), animations: 'disabled' });
    const clear = page.getByRole('button', { name: '清除筛选 正式知识' });
    await expect(clear).toBeInViewport({ ratio: 1 });
    const contrast = await page.locator('.library-state span').evaluate(el => {
      const channels = (color: string) => color.match(/[\d.]+/g)!.map(Number);
      const [r, g, b, opacity = 1] = channels(getComputedStyle(el).color);
      const base = channels(getComputedStyle(el.closest('.library-page')!).backgroundColor).slice(0, 3);
      const luminance = (values: number[]) => values.reduce((sum, value, i) => {
        const c = value / 255;
        return sum + [0.2126, 0.7152, 0.0722][i] * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
      }, 0);
      const a = luminance([r, g, b].map((v, i) => v * opacity + base[i] * (1 - opacity))), bkg = luminance(base);
      return (Math.max(a, bkg) + 0.05) / (Math.min(a, bkg) + 0.05);
    });
    expect(contrast).toBeGreaterThanOrEqual(4.5);
    await clear.press('Enter');
    await expect(trigger).toBeFocused();
    await expect(page.getByText('点上方的筛选条件即可清除。')).toHaveCount(0);
    await expect(page.locator('.library-filter-count')).toHaveCount(0);
    expect(writes).toHaveLength(3);
    await trigger.click();
    await panel.getByRole('button', { name: '重置' }).click();
    await expect(combo).toContainText('创建时间倒序');
    await expect.poll(() => orders.at(-1)).toBe(initial);
    expect(writes).toEqual(['title_asc', 'title_desc', 'updated_desc', initial]);
  });
}

for (const pending of [true, false]) {
  test('direct library sorting handles a second pointer click, first still saving=' + pending, async ({ page, context }) => {
    const token = await fixtureToken(context, 'preview-guards@example.invalid');
    await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
    await page.setViewportSize({ width: 1440, height: 820 });
    const writes: string[] = [], orders: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    await page.route(base + '/api/library/preferences', async route => {
      if (route.request().method() === 'PUT') {
        writes.push(route.request().postDataJSON().sort);
        if (pending) await gate;
      }
      await route.fulfill({ json: { success: true, preference: { sort: writes.at(-1) ?? initial } } });
    });
    await page.route(base + '/api/library?*', route => {
      const sort = new URL(route.request().url()).searchParams.get('sort')!;
      orders.push(sort);
      return route.fulfill({ json: { sort, total: 0, items: [] } });
    });
    await page.goto(base + '/library');
    const name = page.getByRole('group', { name: '排序方式' }).getByRole('button', { name: /名称/ });
    const count = page.getByText('显示 0 条，共 0 条');
    await expect(count).toBeVisible();
    try {
      await name.click();
      await expect.poll(() => writes).toEqual(['title_asc']);
      if (pending) await expect(name).toBeDisabled();
      else {
        await expect(name).toHaveAccessibleName('名称正序，切换为名称倒序');
        await expect(name).toBeEnabled();
        await expect.poll(() => orders).toEqual([initial, 'title_asc']);
        await expect(count).toBeVisible();
      }
      const box = (await name.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down({ clickCount: 2 });
      await page.mouse.up({ clickCount: 2 });
    } finally { release(); }
    await expect(name).toHaveAccessibleName(pending ? '名称正序，切换为名称倒序' : '名称倒序，切换为名称正序');
    const expected = pending ? ['title_asc'] : ['title_asc', 'title_desc'];
    await expect.poll(() => orders).toEqual([initial, ...expected]);
    expect(writes).toEqual(expected);
  });
}
