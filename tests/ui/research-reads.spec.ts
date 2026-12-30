import { test, expect, type Page, type Route, type BrowserContext } from '@playwright/test';
import { diagnosticScreenshot } from './visual-check';
import { fixtureToken } from './auth-fixture';
import { answerConfirmation } from './confirmation';

const base = 'http://127.0.0.1:4187';
const pageUrl = base + '/research';
const createdAt = '2030-03-29T00:00:00Z';
const runs = ['甲', '乙'].map((subjectTitle, index) => ({
  id: 'run-' + index, subjectTitle, subjectKey: 'maps-' + index, question: subjectTitle + '的图例是否公开？',
  resultBody: subjectTitle + '的研究结果', eventRevisionId: 'rev-' + index, status: 'completed', createdAt,
}));
const proposals = runs.map((run, i) => ({ id: 'draft-' + i, subjectKey: run.subjectKey,
  runId: run.id, status: 'draft', body: run.subjectTitle + '的提案', baseVersionId: 'version-' + i, createdAt }));
const binding = (i: number) => ({ run: runs[i], context: {
  eventTitle: runs[i].subjectTitle + '的原始事件', revisionNo: 2, evidence: [{ id: 'entry-' + i, url: null,
    sourceFact: runs[i].subjectTitle + '的来源事实', publisherKey: '合成来源', reviewState: 'verified', publishedAt: null }],
} });
const history = (i: number) => ({ versions: [{ id: 'version-' + i, subjectKey: runs[i].subjectKey,
  confirmedAt: createdAt, previousVersionId: null, body: runs[i].subjectTitle + '的既有历史' }] });
const choose = (page: Page, i: number) => page.getByRole('button', { name: runs[i].subjectTitle + ' 待确认草稿', exact: true });
const review = (page: Page) => page.getByRole('region', { name: '核对提案' });
const confirm = (page: Page) => review(page).getByRole('button', { name: '确认观点' });
const reject = (page: Page) => review(page).getByRole('button', { name: '拒绝草稿' });

async function arrange(page: Page, context: BrowserContext, width: number,
  custom: (route: Route, path: string) => Promise<void> | undefined) {
  const token = await fixtureToken(context, 'preview-guards@example.invalid');
  await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  await context.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
  const errors: string[] = [], writes: string[] = [];
  page.on('pageerror', error => errors.push(error.name));
  await page.setViewportSize({ width, height: 720 });
  await page.emulateMedia({ colorScheme: width < 768 ? 'dark' : 'light' });
  await page.route(base + '/api/research/**', route => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace('/api/research/', '');
    if (request.method() !== 'GET') {
      writes.push(path);
      return route.abort();
    }
    const override = custom(route, path);
    if (override) return override;
    if (path === 'runs') return route.fulfill({ json: { runs } });
    if (path === 'proposals') return route.fulfill({ json: { proposals } });
    const i = Number(path.at(-1));
    return route.fulfill({ json: path.startsWith('theses/') ? history(i) : binding(i) });
  });
  await page.goto(pageUrl);
  return () => expect({ errors, writes }).toEqual({ errors: [], writes: [] });
}

for (const width of [320, 1440]) test('research index requires both complete lists at ' + width, async ({ page, context }) => {
  let fail = true;
  const check = await arrange(page, context, width, (route, path) => {
    if (path === 'proposals' && fail) return route.fulfill(width === 320 ? { json: {} } : { status: 206, json: { proposals } });
  });
  await expect(page.getByRole('alert')).toContainText('研究记录');
  await expect(page.getByText('尚无观点提案。')).toHaveCount(0);
  await expect(choose(page, 0)).toHaveCount(0);
  const retry = page.getByRole('button', { name: '重试', exact: true });
  await expect(retry).toBeInViewport({ ratio: 1 });
  expect(await retry.evaluate(node => node.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
  await page.evaluate(() => document.fonts.ready);
  await diagnosticScreenshot(page, { path: test.info().outputPath('research-' + width + '.png'), animations: 'disabled' });
  fail = false;
  await retry.press('Enter');
  await expect(choose(page, 1)).toBeEnabled();
  await expect(page.getByRole('heading', { name: '研究与观点' })).toBeFocused();
  check();
});

for (const scenario of ['source', 'history', 'missing', 'partial'] as const) {
  test('research review refuses a mismatched or incomplete ' + scenario, async ({ page, context }) => {
    let fail = true;
    const check = await arrange(page, context, 390, (route, path) => {
      if (!fail) return;
      if (path === 'runs/run-0' && scenario === 'source') return route.fulfill({ json: binding(1) });
      if (path === 'theses/maps-0') {
        if (scenario === 'missing') return route.fulfill({ json: {} });
        if (scenario === 'partial') return route.fulfill({ status: 206, json: history(0) });
        if (scenario === 'history') return route.fulfill({ json: history(1) });
      }
    });
    await choose(page, 0).click();
    await expect(review(page).getByRole('alert')).toHaveCount(1);
    await expect(review(page)).not.toContainText(/此前尚无|未绑定|乙的/);
    await expect(confirm(page)).toBeDisabled();
    await expect(reject(page)).toBeDisabled();
    fail = false;
    await review(page).getByRole('button', { name: '重试' }).press('Enter');
    await expect(review(page).getByRole('heading')).toBeFocused();
    await expect(review(page)).toContainText('甲的既有历史');
    await expect(review(page)).toContainText('甲的来源事实');
    await expect(confirm(page)).toBeEnabled();
    await answerConfirmation(page, false, () => confirm(page).click(), '确认观点决定？');
    check();
  });
}

test('research switch cannot attach a delayed result to a different proposal', async ({ page, context }) => {
  let release!: () => void, start!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const pending = new Promise<void>(resolve => { start = resolve; });
  const check = await arrange(page, context, 1440, (route, path) => {
    if (path === 'runs/run-0') {
      start();
      return hold.then(() => route.fulfill({ json: binding(0) }).catch(() => {}));
    }
  });
  await choose(page, 0).click();
  await pending;
  const aborted = page.waitForEvent('requestfailed', {
    predicate: req => req.url() === base + '/api/research/runs/run-0', timeout: 4000,
  });
  try {
    await choose(page, 1).click();
    await expect(review(page)).toContainText('乙的来源事实');
  } finally { release(); }
  await aborted;
  await expect(review(page)).toContainText('乙的既有历史');
  await expect(review(page)).not.toContainText(/甲的/);
  await expect(confirm(page)).toBeEnabled();
  check();
});

test('research review is read-only while an index refresh has failed', async ({ page, context }) => {
  let fail = false;
  const check = await arrange(page, context, 1440, (route, path) => {
    if (path === 'runs' && fail) return route.fulfill({ status: 503, json: { error: '研究历史未能更新' } });
  });
  await choose(page, 0).click();
  await expect(confirm(page)).toBeEnabled();
  fail = true;
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('上次读取');
  await expect(review(page)).toContainText('甲的来源事实');
  await expect(confirm(page)).toBeDisabled();
  await expect(reject(page)).toBeDisabled();
  await diagnosticScreenshot(page, { path: test.info().outputPath('research-stale-1440.png'), animations: 'disabled' });
  fail = false;
  await page.getByRole('button', { name: '重试', exact: true }).click();
  await expect(confirm(page)).toBeEnabled();
  check();
});

test('research selection remains reachable on a narrow touch screen', async ({ page, context }) => {
  const check = await arrange(page, context, 320, () => undefined);
  const opener = choose(page, 0);
  await expect(opener).toHaveAttribute('aria-expanded', 'false');
  expect(await opener.evaluate(node => node.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
  await opener.press('Enter');
  await expect(opener).toHaveAttribute('aria-expanded', 'true');
  await expect(review(page).getByRole('heading')).toBeFocused();
  await expect(confirm(page)).toBeEnabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(await page.locator('.research-page').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  await page.evaluate(() => document.fonts.ready);
  await diagnosticScreenshot(page, { path: test.info().outputPath('research-review-320.png'), animations: 'disabled' });
  check();
});

for (const [label, baseline, current] of [
  ['没有基线的提案遇到新版本', null, true],
  ['已有观点再次更新', 'previous', true],
  ['所需基线缺失', 'missing', false],
] as const) {
  test('research draft stays readable but locked · ' + label, async ({ page, context }) => {
    const check = await arrange(page, context, 390, (route, path) => {
      if (path === 'proposals') return route.fulfill({ json: { proposals: [{ ...proposals[0], baseVersionId: baseline }] } });
      if (path === 'theses/maps-0' && !current) return route.fulfill({ json: { versions: [] } });
    });
    await choose(page, 0).click();
    await expect(review(page)).toContainText('甲的来源事实');
    await expect(review(page)).toContainText('甲的提案');
    if (current) await expect(review(page)).toContainText('甲的既有历史');
    await expect(review(page)).toContainText('这份草稿与当前观点版本不符');
    await expect(confirm(page)).toBeDisabled();
    await expect(reject(page)).toBeDisabled();
    check();
  });
}

test('research reconnect reads only the selected history and evidence, leaving the draft untouched', async ({ page, context }) => {
  const reads: string[] = [];
  let offline = true;
  const check = await arrange(page, context, 430, (route, path) => {
    reads.push(path);
    if (offline && path === 'theses/maps-1') return route.abort();
  });
  await choose(page, 1).click();
  await expect(review(page).getByRole('alert')).toBeVisible();
  await expect(confirm(page)).toBeDisabled();
  await expect(reject(page)).toBeDisabled();
  offline = false;
  const first = reads.length;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(review(page)).toContainText('乙的既有历史');
  await expect(review(page)).toContainText('乙的来源事实');
  await expect(confirm(page)).toBeEnabled();
  expect(reads.slice(first).sort()).toEqual(['runs/run-1', 'theses/maps-1']);
  check();
});

test('research keeps other proposals accessible after an unreadable legacy subject', async ({ page, context }) => {
  const details: string[] = [];
  const check = await arrange(page, context, 390, (route, path) => {
    if (path === 'runs') return route.fulfill({ json: { runs: [{ ...runs[0], subjectKey: '.' }, runs[1]] } });
    if (path === 'proposals') return route.fulfill({ json: { proposals: [{ ...proposals[0], subjectKey: '.' }, proposals[1]] } });
    details.push(path);
  });
  await choose(page, 0).click();
  await expect(review(page).getByRole('alert')).toContainText('请选择其他提案');
  await expect(confirm(page)).toBeDisabled();
  await expect(reject(page)).toBeDisabled();
  expect(details).toEqual([]);
  await choose(page, 1).click();
  await expect(review(page)).toContainText('乙的研究结果');
  await expect(review(page)).toContainText('乙的既有历史');
  await expect(confirm(page)).toBeEnabled();
  expect(details.sort()).toEqual(['runs/run-1', 'theses/maps-1']);
  check();
});

test('research selection uses the exact older run even if the first page has no matching record', async ({ page, context }) => {
  const check = await arrange(page, context, 390, (route, path) => {
    if (path === 'runs') return route.fulfill({ json: { runs: [runs[1]] } });
  });
  await page.getByRole('button', { name: 'maps-0 待确认草稿', exact: true }).click();
  await expect(review(page)).toContainText('甲的来源事实');
  await expect(review(page)).toContainText('甲的研究结果');
  await expect(review(page)).toContainText('甲的既有历史');
  await expect(review(page)).not.toContainText('乙的');
  await expect(confirm(page)).toBeEnabled();
  await answerConfirmation(page, false, () => reject(page).click(), '确认观点决定？');
  check();
});
