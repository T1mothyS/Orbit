import { expect, test, type Page } from '@playwright/test';
import { fixtureToken } from './auth-fixture';
import { diagnosticScreenshot } from './visual-check';

const base = 'http://127.0.0.1:4187';
const path = base + '/project?view=statistics&period=month&date=2026-10-15';
const summary = {
  requests: 2, tokenReports: 1, inputTokens: 24, outputTokens: 10, totalTokens: 30,
  cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null, missingTokenRequests: 1,
  providerReported: { USD: 0.25, CNY: null }, estimated: { USD: null, CNY: null },
  freeRequests: 0, unknownCostRequests: 1, unpricedRequests: 1,
};
const bill = { month: '2026-10', exchangeRate: 7.2, summary, byFeature: [{ feature: 'chat', ...summary }] };
const card = (page: Page) => page.getByRole('region', { name: 'AI 用量与预估成本', exact: true });

test.beforeEach(async ({ context, page }) => {
  const token = await fixtureToken(context, 'preview-guards@example.invalid');
  await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  await page.setViewportSize({ width: 390, height: 844 });
});

for (const [reason, change, status] of [
  ['incomplete totals', { summary: {} }, 200],
  ['missing breakdown', { byFeature: undefined }, 200],
  ['another month', { month: '2026-09' }, 200],
  ['partial response', {}, 206],
  ['truncated grouped counts', { featureRequests: [{ feature: 'home', requests: 1 }] }, 200],
] as const) {
  test('report usage isolates ' + reason + ' and retries only the visible month', async ({ page }) => {
    const errors: string[] = [], calls: string[] = [];
    page.on('pageerror', error => errors.push(error.name));
    await page.route(/\/api\/orbit\/ai-usage(?:\?.*)?$/, route => {
      calls.push(route.request().method() + ' ' + new URL(route.request().url()).search);
      return calls.length === 1 ? route.fulfill({ status, json: { ...bill, ...change } }) : route.fulfill({ json: bill });
    });
    if (status === 206) {
      await page.setViewportSize({ width: 320, height: 640 });
      await page.addInitScript(() => localStorage.setItem('theme', 'dark'));
    }
    await page.goto(path);
    const usage = card(page);
    await expect(usage.getByRole('alert')).toContainText('AI 用量');
    await expect(usage).not.toContainText('暂无 AI 调用');
    await expect(usage).not.toContainText('$0.25');
    await expect(page.getByRole('heading', { name: '执行趋势', exact: true })).toBeVisible();
    const retry = usage.getByRole('button', { name: '重试读取', exact: true });
    await retry.focus();
    await expect(retry).toBeInViewport({ ratio: 1 });
    expect(await usage.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    if (status === 206) await diagnosticScreenshot(page, { path: test.info().outputPath('usage-320.png'), animations: 'disabled' });
    await retry.press('Enter');
    await expect(usage).toContainText('$0.25');
    await expect(usage.getByRole('heading')).toBeFocused();
    await expect(usage).toContainText('Token（完整回执）');
    await expect(usage).toContainText('对话2 次');
    await expect(usage.getByRole('alert')).toHaveCount(0);
    expect(calls).toEqual(['GET ?month=2026-10', 'GET ?month=2026-10']);
    expect(errors).toEqual([]);
  });
}

for (const surface of ['report', 'settings'] as const) {
  for (const theme of ['light', 'dark'] as const) {
    test('shared cost summary uses its final row in ' + surface + ' ' + theme, async ({ page }) => {
      await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
      if (surface === 'report') {
        await page.route(/\/api\/orbit\/ai-usage(?:\?.*)?$/, route => route.fulfill({ json: bill }));
        await page.goto(path);
      } else {
        await page.goto(base + '/settings/ai#ai-usage-pricing');
        const toggle = page.getByRole('button', { name: /^用量统计/ });
        await expect(toggle).toBeVisible();
        if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
      }
      const root = surface === 'report' ? card(page) : page.locator('#ai-usage-pricing');
      const totals = root.locator('.ai-cost-totals');
      await expect(totals).toBeVisible();
      await expect(totals.locator('dt')).toHaveText(['服务商回传费用', 'Orbit 预估成本', '免费 / 未知']);
      await page.evaluate(() => document.fonts.ready);
      for (const width of [320, 390, 430, 767, 768, 844, 1440]) {
        await page.setViewportSize({ width, height: width === 844 ? 390 : 844 });
        await totals.scrollIntoViewIfNeeded();
        const dims = await totals.evaluate(list => {
          const [left, right, counts] = Array.from(list.children, cell => cell.getBoundingClientRect());
          const cells = list.querySelectorAll('dd');
          return {
            aligned: Math.abs(left.top - right.top) <= 1 && left.right <= right.left,
            amountsAligned: Math.abs(cells[0].getBoundingClientRect().top - cells[1].getBoundingClientRect().top) <= 1,
            full: Math.abs(counts.left - left.left) <= 1 && Math.abs(counts.right - right.right) <= 1,
            below: counts.top >= Math.max(left.bottom, right.bottom),
            fits: [...cells].every(cell => cell.scrollWidth <= cell.clientWidth + 1)
              && list.scrollWidth <= list.clientWidth + 1,
          };
        });
        expect.soft(dims, String(width)).toEqual({
          aligned: true, amountsAligned: true, full: true, below: true, fits: true,
        });
        if (width === 320) {
          const lines = await totals.locator('dt').evaluateAll(labels => labels.slice(0, 2).map(label => {
            const rows = new Map<number, string>();
            const top = label.getBoundingClientRect().top;
            const height = parseFloat(getComputedStyle(label).lineHeight);
            if (!Number.isFinite(height) || height <= 0) throw new Error('Heading line height is not resolved');
            const range = document.createRange();
            const node = label.firstChild!;
            const text = node.textContent!;
            for (let i = 0; i < text.length; i++) {
              if (!text[i].trim()) continue;
              range.setStart(node, i);
              range.setEnd(node, i + 1);
              const box = range.getBoundingClientRect();
              const line = Math.floor((box.top + box.height / 2 - top) / height);
              rows.set(line, (rows.get(line) || '') + text[i]);
            }
            return [...rows.values()];
          }));
          for (const label of lines) expect.soft(label.filter(row => row.length === 1), label.join('/')).toEqual([]);
        }
        if (surface === 'report') {
          const link = root.getByRole('link', { name: '配置模型单价' });
          await expect(link).toHaveAttribute('href', '/settings/ai#ai-usage-pricing');
          await link.scrollIntoViewIfNeeded();
          await link.focus();
          await expect(link).toBeFocused();
          const target = await link.evaluate(el => {
            const box = el.getBoundingClientRect();
            const points = [box.left + 2, box.right - 2].flatMap(x => [box.top + 2, box.bottom - 2].map(y => [x, y]));
            return { size: box.width >= 44 && box.height >= 44,
              edges: points.every(([x, y]) => el.contains(document.elementFromPoint(x, y))) };
          });
          expect.soft(target, 'link at ' + width).toEqual({ size: true, edges: true });
          await totals.scrollIntoViewIfNeeded();
        }
        if (width === 320 || width === 390 || width === 1440) {
          await diagnosticScreenshot(page, {
            path: test.info().outputPath('cost-' + surface + '-' + width + '-' + theme + '.png'),
            animations: 'disabled',
          });
        }
      }
    });
  }
}
