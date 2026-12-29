import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { fixtureToken } from './auth-fixture';
import { diagnosticScreenshot } from './visual-check';

const base = 'http://127.0.0.1:4187';
const endpoint = base + '/api/tools';
const tool = {
  kind: 'mounted', slug: 'orbit-demo', title: '示例工具',
  summary: '示例工具说明', path: '/tools/orbit-demo/',
};

async function open(context: BrowserContext, page: Page, width: number) {
  const token = await fixtureToken(context, 'preview-guards@example.invalid');
  await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  await page.setViewportSize({ width, height: width < 430 ? 640 : 900 });
  await page.goto(base + '/tools');
  return page.locator('.tools-page');
}

for (const [name, status, tools] of [
  ['incomplete row', 200, [tool, { title: '尚未读完' }]],
  ['partial status', 206, []],
  ['duplicate entry', 200, [tool, tool]],
] as const) {
  test('tools list needs a complete result before rendering – ' + name, async ({ context, page }) => {
    let reads = 0;
    await page.route(endpoint, route => ++reads === 1
      ? route.fulfill({ status, json: { tools } })
      : route.fulfill({ json: { tools: [tool] } }));
    const hub = await open(context, page, 320);
    const error = hub.getByRole('alert');
    await expect(error).toContainText('工具清单');
    await expect(hub.getByText('还没有可用的工具')).toHaveCount(0);
    await expect(hub.locator('[data-tool-slug]')).toHaveCount(0);
    const retry = error.getByRole('button', { name: '重新读取' });
    if (name === 'incomplete row') {
      await expect(retry).toBeInViewport({ ratio: 1 });
      await diagnosticScreenshot(page, { path: test.info().outputPath('tools-list-320.png'), animations: 'disabled' });
    }
    await retry.focus();
    await page.keyboard.press('Enter');
    await expect(hub.getByRole('link', { name: '打开 示例工具' })).toHaveAttribute('href', tool.path);
    await expect(error).toHaveCount(0);
    expect(reads).toBe(2);
  });
}

test('tools list distinguishes a temporary service failure from an empty catalog on reconnect', async ({ context, page }) => {
  let reads = 0;
  await page.route(endpoint, route => ++reads === 1
    ? route.fulfill({ status: 500, json: { error: '工具清单暂时不可用，请稍后再试' } })
    : route.fulfill({ json: { tools: [] } }));
  const hub = await open(context, page, 1440);
  await expect(hub.getByRole('alert')).toContainText('工具清单暂时不可用，请稍后再试');
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(hub.getByText('还没有可用的工具')).toBeVisible();
  await expect(hub.getByRole('alert')).toHaveCount(0);
  expect(reads).toBe(2);
});
