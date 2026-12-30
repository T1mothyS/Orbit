import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { fixtureToken } from './auth-fixture';
import type { EvolutionData } from '../../src/types/project-evolution';
import { diagnosticScreenshot } from './visual-check';

const base = 'http://127.0.0.1:4187';
const url = base + '/api/project-evolution';
const sample = JSON.parse(readFileSync(new URL('../../project-evolution/generated.json', import.meta.url), 'utf8')) as EvolutionData;
const target = sample.milestones.at(-1)!;
const project = base + '/project?milestone=' + target.id;

test.beforeEach(async ({ page, context }) => {
  const token = await fixtureToken(context, 'preview-guards@example.invalid');
  await context.addInitScript(t => localStorage.setItem('aicalendar_token', t), token);
  await context.route('**/*', route => {
    const req = route.request();
    if (new URL(req.url()).origin !== base || req.method() !== 'GET') return route.abort();
    return route.continue();
  });
  await page.emulateMedia({ reducedMotion: 'reduce' });
});

for (const [name, status, json] of [
  ['partial history', 206, sample],
  ['missing fact for selected milestone', 200, { ...sample, facts: sample.facts.filter(row => row.id !== target.id) }],
  ['incomplete header', 200, { ...sample, baseline: null }],
] as const) {
  test('project growth retries ' + name + ' without losing the selected milestone', async ({ page }) => {
    const requests: string[] = [];
    await page.setViewportSize({ width: 320, height: 700 });
    await page.route(url, route => {
      requests.push(route.request().method());
      return route.fulfill(requests.length === 1 ? { status, json } : { json: sample });
    });
    await page.goto(project);
    const alert = page.locator('.evolution-state[role="alert"]');
    await expect(alert).toBeVisible({ timeout: 3000 });
    await expect(page.getByText('还没有可展示的里程碑。')).toHaveCount(0);
    await expect(page.locator('.evolution-totals')).toHaveCount(0);
    await expect(page).toHaveURL(project);
    if (status === 206) {
      await page.evaluate(() => document.fonts.ready);
      expect(await alert.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      await diagnosticScreenshot(page, { path: test.info().outputPath('project-retry-320.png'), animations: 'disabled' });
    }
    await alert.getByRole('button', { name: '重新加载' }).focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('.evolution-page')).toHaveAttribute('data-current-milestone', target.id);
    await expect(page.getByRole('heading', { name: '项目成长', exact: true })).toBeFocused();
    await expect(page).toHaveURL(project);
    expect(requests).toEqual(['GET', 'GET']);
  });
}

test('project growth recovers after reconnect with the original selection', async ({ page }) => {
  const requests: string[] = [];
  await page.route(url, route => {
    requests.push(route.request().method());
    return requests.length === 1 ? route.abort('internetdisconnected') : route.fulfill({ json: sample });
  });
  await page.goto(project);
  await expect(page.locator('.evolution-state[role="alert"]')).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.locator('.evolution-page')).toHaveAttribute('data-current-milestone', target.id, { timeout: 3500 });
  expect(requests).toEqual(['GET', 'GET']);
});

test('a facts array in another order still identifies the first milestone and chart endpoints', async ({ page }) => {
  await page.route(url, route => route.fulfill({ json: { ...sample, facts: [...sample.facts].reverse() } }));
  const days = sample.milestones.map(m => {
    const fact = sample.facts.find(f => f.id === m.id)!;
    return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Hong_Kong' }).format(new Date(fact.date));
  });
  expect(days[0]).not.toBe(days.at(-1));
  await page.goto(project);
  await expect(page.locator('.evolution-page')).toHaveAttribute('data-current-milestone', target.id);
  await page.locator('.evolution-current summary').click();
  await expect(page.locator('.evolution-current')).toContainText('最早可追溯记录 ' + days[0]);
  await page.locator('.evolution-current summary').click();
  await page.locator('#evolution-growth > summary').click();
  const charts = page.locator('.evolution-chart-dates');
  await expect(charts).toHaveCount(3);
  for (const chart of await charts.all()) await expect(chart.locator('span')).toHaveText([days[0], days.at(-1)!]);
});

for (const colorScheme of ['light', 'dark'] as const) test('empty growth header keeps the version clear of the title in ' + colorScheme, async ({ page }) => {
  await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
  await page.route(url, route => route.fulfill({ json: { ...sample, milestones: [], facts: [], snapshots: [] } }));
  await page.goto(base + '/project');
  await expect(page.getByText('还没有可展示的里程碑。')).toBeVisible();
  await expect(page.locator('.evolution-state[role="alert"]')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
  const header = page.locator('.evolution-page > .secondary-page-header');
  const summary = header.locator('summary');
  for (const width of [320, 360, 390, 430, 768, 1440]) {
    await page.setViewportSize({ width, height: width < 768 ? 700 : 900 });
    const metrics = await header.evaluate(container => {
      const title = container.querySelector('h1')!;
      const titleBox = title.getBoundingClientRect();
      const back = container.querySelector('a')!.getBoundingClientRect();
      const action = container.querySelector('summary')!.getBoundingClientRect();
      return { left: titleBox.left - back.right, right: action.left - titleBox.right, height: action.height,
        middle: Math.abs(action.top + action.height / 2 - titleBox.top - titleBox.height / 2),
        clipped: title.scrollWidth > title.clientWidth || action.right > window.innerWidth };
    });
    console.log('growth header', width, colorScheme, JSON.stringify(metrics));
    expect(metrics.clipped).toBe(false);
    expect(metrics.left).toBeGreaterThanOrEqual(6);
    expect(metrics.right).toBeGreaterThanOrEqual(6);
    expect(metrics.height).toBeGreaterThanOrEqual(44);
    expect(metrics.middle).toBeLessThanOrEqual(1);
    if (width === 320) {
      await summary.press('Enter');
      await expect(header.locator('code')).toHaveText(sample.baseline.slice(0, 7));
      await expect(header.locator('code')).toBeInViewport({ ratio: 1 });
      await diagnosticScreenshot(page, { path: test.info().outputPath('version-' + colorScheme + '.png'), animations: 'disabled' });
      await summary.press('Enter');
    }
  }
});
