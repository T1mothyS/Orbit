import { expect, test } from '@playwright/test';
import { base, endpoint, input, list, other, prepare, readyComposer } from './conversation-fixture';
import { diagnosticScreenshot } from './visual-check';
import { checkAlert } from './contrast';

const prompt = '周五下午的讨论';
for (const [width, height, theme, home] of [
  [320, 600, 'light', false], [390, 844, 'dark', true], [430, 932, 'light', true],
  [768, 1024, 'dark', false], [1440, 900, 'light', false], [640, 360, 'dark', false],
] as const) {
  test('chat error text, dismissal and focus at ' + width + ' ' + theme, async ({ page, context }) => {
    const { errors, writes } = await prepare(page, context, width);
    await page.setViewportSize({ width, height });
    await context.addInitScript(value => localStorage.setItem('theme', value), theme);
    await readyComposer(page);
    const detail = '暂时无法提交。' + 'a'.repeat(74);
    await page.route(endpoint, route => route.fulfill({ json: route.request().method() === 'GET'
      ? list : { conversation: { id: 'home', title: prompt, is_main: 0 } } }));
    await page.route(base + '/api/orbit/requests', route => route.fulfill({ json: { error: detail }, status: 422 }));
    await page.goto(base + (home ? '/' : '/assistant?conversation=' + other.id));
    const field = home ? page.locator('.home-composer input') : input(page);
    await field.fill(prompt);
    if (home) await field.press('Enter');
    else await page.getByRole('button', { name: '发送', exact: true }).click();
    const alert = page.getByRole('alert').filter({ hasText: detail });
    const close = alert.getByRole('button', { name: '关闭提示' });
    await expect(alert).toBeVisible();
    await expect(field).toHaveValue(prompt);
    const layout = await alert.evaluate(element => {
      const { color, backgroundColor } = getComputedStyle(element);
      const button = element.querySelector('button')!;
      const { x, right, width, height } = button.getBoundingClientRect();
      return { color, backgroundColor, width, height, iconColor: getComputedStyle(button).color,
        fits: x >= 0 && right <= innerWidth && element.scrollWidth <= element.clientWidth };
    });
    console.log('message alert', width, theme, JSON.stringify(layout));
    await diagnosticScreenshot(page, { path: test.info().outputPath('alert-' + width + '.png'), animations: 'disabled' });
    expect.soft(layout.width).toBeGreaterThanOrEqual(44);
    expect.soft(layout.height).toBeGreaterThanOrEqual(44);
    expect.soft(layout.fits).toBe(true);
    await checkAlert(alert, 'chat ' + width + ' ' + theme);
    await expect(close).toBeInViewport({ ratio: 1 });
    await expect(field).toBeInViewport();
    if (width === 320) await close.click({ position: { x: 3, y: 4 } });
    else {
      await close.focus();
      await page.keyboard.press('Enter');
    }
    await expect(alert).toHaveCount(0);
    await expect(field).toBeFocused();
    await expect(field).toHaveValue(prompt);
    expect(writes.filter(path => path.endsWith('/requests'))).toHaveLength(1);
    expect(errors).toEqual([]);
  });
}
