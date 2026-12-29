import { expect, test, type Page } from '@playwright/test';
import { fixtureToken } from './auth-fixture';

const base = 'http://127.0.0.1:4187';
const date = '2026-11-03T01:00:00.000Z';
const entry = {
  id: 'sample', kind: 'article', type: 'knowledge', title: '已核对的条目', summary: '内容提要',
  tags: ['合成'], html: '<p>阅读正文</p>', contentHash: 'example', createdAt: date, updatedAt: date,
  status: 'active', sourceType: 'manual', sourceRef: null, sourceId: null, slug: null, sourceUrl: null,
  publishedAt: null, archivedAt: null, content: '阅读正文', metadata: {}, relations: [],
};
const version = { id: 'v1', entryId: entry.id, title: entry.title, summary: entry.summary, tags: [], contentHash: 'first',
  createdAt: date, content: '首次导入', relations: [] };
const comment = { id: 'c1', entryId: entry.id, content: '合成补充', createdAt: date, updatedAt: date };
const detail = { success: true, entry, comments: [comment], versions: [version],
  relations: { items: [], calendarEvents: [], libraryEntries: [] } };

test.beforeEach(async ({ page, context }) => {
  const token = await fixtureToken(context, 'preview-guards@example.invalid');
  await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  await page.setViewportSize({ width: 390, height: 800 });
});

async function preview(page: Page, first: unknown, status: number) {
  const reads: string[] = [], markers: string[] = [], errors: string[] = [];
  page.on('pageerror', error => errors.push(error.name));
  await page.route(base + '/api/orbit/knowledge/*/read', route => {
    markers.push(route.request().method() + ' ' + new URL(route.request().url()).pathname);
    return route.fulfill({ json: { success: true } });
  });
  await page.route(base + '/api/library/sample', route => {
    reads.push(route.request().method());
    return reads.length === 1 ? route.fulfill({ status, json: first }) : route.fulfill({ json: detail });
  });
  await page.goto(base + '/library/sample');
  return { reads, markers, errors };
}

for (const [failure, patch, status] of [
  ['different entry', { entry: { ...entry, id: 'other', title: '其他条目' } }, 200],
  ['partial detail', {}, 206],
  ['explicit refusal', { success: false }, 200],
  ['comment from another entry', { comments: [{ ...comment, entryId: 'other' }] }, 200],
  ['version from another entry', { versions: [{ ...version, entryId: 'other' }] }, 200],
  ['missing experience', { entry: { ...entry, sourceType: 'orbit_experience', type: 'experience' } }, 200],
  ['blank body', { entry: { ...entry, html: '   ' } }, 200],
  ['missing body', { entry: { ...entry, html: undefined } }, 200],
  ['missing comments', { comments: undefined }, 200],
  ['unreadable versions', { versions: [null] }, 200],
] as const) {
  test('library readers do not mark a ' + failure + ' as read', async ({ page }) => {
    const { reads, markers, errors } = await preview(page, { ...detail, ...patch }, status);
    const issue = page.getByRole('alert');
    await expect(issue).toContainText('知识详情暂时无法加载');
    expect(markers).toEqual([]);
    await expect(page.getByText('阅读正文', { exact: true })).toHaveCount(0);
    await expect(page.getByRole('navigation', { name: '阅读导航' })).toBeVisible();
    await issue.getByRole('button', { name: '重试', exact: true }).click();
    await expect(page.getByRole('heading', { name: '已核对的条目', exact: true })).toBeVisible();
    await expect(page.getByText('阅读正文', { exact: true })).toBeVisible();
    await expect(page.getByText('合成补充', { exact: true })).toBeVisible();
    await expect.poll(() => markers).toEqual(['POST /api/orbit/knowledge/sample/read']);
    expect(reads).toEqual(['GET', 'GET']);
    expect(errors).toEqual([]);
  });
}

test('legacy minimal detail remains readable without assigning new labels', async ({ page }) => {
  const { markers, errors } = await preview(page, {
    entry: { id: entry.id, title: entry.title, tags: [], html: entry.html, updatedAt: date, createdAt: date, contentHash: 'legacy' },
    versions: [], comments: [{ id: 'c2', content: '早期补充', createdAt: date }],
  }, 200);
  await expect(page.getByText('早期补充', { exact: true })).toBeVisible();
  await expect.poll(() => markers).toEqual(['POST /api/orbit/knowledge/sample/read']);
  expect(errors).toEqual([]);
});

test('confirmed experience shows the current recap and both generations of historical versions', async ({ page }) => {
  const experience = { time: { description: '初夏' }, places: ['花园'], lessons: [], audienceNotes: [],
    impression: '傍晚很安静', repeatIntent: 'unknown' };
  const sessionId = '48a81f41-9557-4347-9d00-f10045670c4a';
  await page.route(base + '/api/library/experience-sessions/entry/sample', route =>
    route.fulfill({ json: { id: sessionId, data: { messages: [], lookups: [] } } }));
  const { markers, errors } = await preview(page, { ...detail,
    entry: { ...entry, type: 'experience', sourceType: 'orbit_experience', sourceId: 'orbit-experience:' + sessionId,
      metadata: { experience } },
    versions: [{ ...version, id: 'v2', contentHash: 'second',
      metadata: { experience: { ...experience, impression: '早晨微风' } } }, version],
  }, 200);
  await expect(page.getByText('傍晚很安静', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: '编辑 / 继续复盘' })).toHaveAttribute('href', '/library/experience/' + sessionId);
  await page.getByText('版本记录 · 2 个版本', { exact: true }).click();
  const versions = page.locator('.library-version-list details.library-version');
  await versions.nth(0).locator('summary').click();
  await expect(versions.nth(0).getByText('早晨微风', { exact: true })).toBeVisible();
  await versions.nth(1).locator('summary').click();
  await expect(versions.nth(1).locator('pre')).toHaveText('首次导入');
  await expect.poll(() => markers).toEqual(['POST /api/orbit/knowledge/sample/read']);
  expect(errors).toEqual([]);
});

test('header-only import keeps export and does not mark a missing reading body', async ({ page }) => {
  const { markers, errors } = await preview(page, { ...detail,
    entry: { ...entry, content: '---\nsourceId: local-example\ntitle: 旧导入\n---\n', html: '' },
  }, 200);
  await expect(page.getByRole('button', { name: '导出 Markdown' })).toBeVisible();
  await expect(page.getByText('这条记录只有导入信息，暂无正文。')).toBeVisible({ timeout: 2500 });
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  expect(markers).toEqual([]);
  expect(errors).toEqual([]);
});
