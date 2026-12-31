import { expect, test, type Page } from '@playwright/test';
import { fixtureToken } from './auth-fixture';
import { calendarContrast as textContrast } from './calendar-contrast';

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

const written = { ...comment, id: 'new-comment', content: '第一条' };
async function commentPage(page: Page, receive: (route: import('@playwright/test').Route) => Promise<void>, existing = comment) {
  const calls: string[] = [], bodies: unknown[] = [], errors: string[] = [];
  page.on('pageerror', err => errors.push(err.name));
  await page.route(base + '/api/orbit/knowledge/*/read', route => route.fulfill({ json: { success: true } }));
  await page.route(base + '/api/library/sample', route => {
    calls.push(route.request().method());
    return route.fulfill({ json: { ...detail, comments: bodies.length ? [existing, written] : [existing] } });
  });
  await page.route(base + '/api/library/sample/comments', route => {
    calls.push(route.request().method());
    bodies.push(route.request().postDataJSON());
    return receive(route);
  });
  await page.goto(base + '/library/sample');
  const panel = page.locator('.library-comments');
  const draft = panel.getByRole('textbox');
  const submit = panel.getByRole('button', { name: '添加评论', exact: true });
  await draft.fill(' 第一条 ');
  await submit.click();
  await expect.poll(() => bodies.length).toBe(1);
  return { panel, draft, submit, errors, calls, bodies };
}

for (const later of ['', '第二条', ' 第一条 ']) {
  test('article comment draft tracks edits while saving ' + (later.trim() || 'unchanged'), async ({ page }) => {
    if (later === '第二条') await page.setViewportSize({ width: 1440, height: 844 });
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const { draft, panel, bodies, calls, errors } = await commentPage(page, async route => {
      await gate;
      await route.fulfill({ status: 201, json: { success: true, comment: written } });
    });
    try {
      await expect(draft).toBeEditable();
      await expect(panel.getByRole('button', { name: /保存中/ })).toBeDisabled();
      if (later) {
        await draft.fill('新的内容');
        await draft.fill(later);
      }
    } finally { release(); }
    await expect(panel.locator('.library-comment-list').getByText('第一条', { exact: true })).toBeVisible();
    await expect(draft).toHaveValue(later);
    await expect(draft).toHaveAccessibleName('评论内容');
    if (later) await expect(draft).toBeFocused();
    expect(calls).toEqual(['GET', 'POST', 'GET']);
    expect(bodies).toEqual([{ content: ' 第一条 ' }]);
    expect(errors).toEqual([]);
  });
}

for (const [kind, status, payload] of [
  ['partial', 206, { success: true, comment: written }],
  ['other article', 201, { success: true, comment: { ...written, entryId: 'diff' } }],
  ['wrong content', 201, { success: true, comment: { ...written, content: '另一条' } }],
  ['failed receipt', 201, { success: false, comment: written }],
  ['generic service error', 400, { success: false, error: { code: 'LIBRARY_ERROR', message: '添加评论失败' } }],
  ['disconnected', 0, {}],
] as const) {
  test('article comment draft survives an unknown outcome, ' + kind, async ({ page }) => {
    if (status === 0) await page.setViewportSize({ width: 320, height: 640 });
    const { panel, draft, submit, errors, calls, bodies } = await commentPage(page, route =>
      status ? route.fulfill({ status, json: payload }) : route.abort());
    const issue = panel.getByRole('alert');
    await expect(issue).toContainText('尚未确认');
    await expect(draft).toHaveValue(' 第一条 ');
    await expect(submit).toBeDisabled();
    expect(calls).toEqual(['GET', 'POST']);
    await issue.getByRole('button', { name: '重新读取评论' }).click();
    await expect(panel.locator('.library-comment-list').getByText('第一条', { exact: true })).toBeVisible();
    await expect(draft).toHaveValue(' 第一条 ');
    await expect(submit).toBeEnabled();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    expect(calls).toEqual(['GET', 'POST', 'GET']);
    expect(bodies).toEqual([{ content: ' 第一条 ' }]);
    expect(errors).toEqual([]);
  });
}

test('article comment draft keeps the text when a creation receipt repeats an existing comment', async ({ page }) => {
  const prior = { ...comment, content: '第一条' };
  const { panel, draft, submit, calls } = await commentPage(page, route =>
    route.fulfill({ status: 201, json: { success: true, comment: prior } }), prior);
  await expect(panel.getByRole('alert')).toContainText('尚未确认');
  await expect(submit).toBeDisabled();
  await expect(draft).toHaveValue(' 第一条 ');
  expect(calls).toEqual(['GET', 'POST']);
});

test('article comment draft stays editable after a rejection', async ({ page }) => {
  const { draft, submit, panel, calls } = await commentPage(page, route =>
    route.fulfill({ status: 422, json: { success: false, error: { code: 'CONTENT_TOO_LONG', message: '合成内容过长' } } }));
  await expect(panel.getByRole('alert')).toContainText('合成内容过长');
  await expect(draft).toHaveValue(' 第一条 ');
  await expect(submit).toBeEnabled();
  expect(calls).toEqual(['GET', 'POST']);
});

test('article comment draft waits for a confirmed read when checking the result fails', async ({ page }) => {
  const { panel, draft, submit, bodies, calls, errors } = await commentPage(page, route => route.abort());
  const check = panel.getByRole('button', { name: '重新读取评论' });
  await expect(check).toBeVisible();
  await draft.fill('下一条，仍在起草');
  await page.route(base + '/api/library/sample', route => {
    calls.push(route.request().method());
    return route.fulfill({ status: 503, json: { error: '列表暂时不可用' } });
  }, { times: 1 });
  await check.press('Enter');
  await expect(panel.getByRole('alert')).toContainText('重新读取失败');
  await expect(draft).toHaveValue('下一条，仍在起草');
  await expect(submit).toBeDisabled();
  await check.press('Enter');
  await expect(panel.locator('.library-comment-list').getByText('第一条', { exact: true })).toBeVisible();
  await expect(draft).toHaveValue('下一条，仍在起草');
  await expect(submit).toBeEnabled();
  await expect(draft).toBeFocused();
  expect(calls).toEqual(['GET', 'POST', 'GET', 'GET']);
  expect(bodies).toEqual([{ content: ' 第一条 ' }]);
  expect(errors).toEqual([]);
});

test('article comment draft does not register another article read when only the comments change', async ({ page }) => {
  const writes: string[] = [];
  page.on('request', req => {
    if (req.method() === 'POST' && [base + '/api/orbit/knowledge/sample/read', base + '/api/library/sample/comments'].includes(req.url())) {
      writes.push(new URL(req.url()).pathname);
    }
  });
  const { panel, calls } = await commentPage(page, route => route.fulfill({ status: 201, json: { success: true, comment: written } }));
  await expect(panel.locator('.library-comment-list').getByText('第一条', { exact: true })).toBeVisible();
  await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  // Becoming visible must still record a read. Use its response to let any
  // earlier duplicate reach the route before counting the requests.
  const visible = page.waitForResponse(base + '/api/orbit/knowledge/sample/read');
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await visible;
  expect(calls).toEqual(['GET', 'POST', 'GET']);
  expect(writes).toEqual(['/api/orbit/knowledge/sample/read', '/api/library/sample/comments', '/api/orbit/knowledge/sample/read']);
});

test('a confirmed article comment followed by a refresh failure does not clear the next draft', async ({ page }) => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const { panel, draft, calls, bodies } = await commentPage(page, async route => {
    await gate;
    await route.fulfill({ status: 201, json: { success: true, comment: written } });
  });
  try {
    await draft.fill('第二条');
    await page.route(base + '/api/library/sample', route => {
      calls.push(route.request().method());
      return route.fulfill({ status: 503, json: { error: '合成读取失败' } });
    }, { times: 1 });
  } finally { release(); }
  await expect(panel.getByRole('status')).toContainText('评论已添加，列表暂未更新');
  await expect(draft).toHaveValue('第二条');
  await expect(draft).toBeFocused();
  await page.getByRole('alert').getByRole('button', { name: '重试' }).click();
  await expect(panel.locator('.library-comment-list').getByText('第一条', { exact: true })).toBeVisible();
  await expect(draft).toHaveValue('第二条');
  await expect(panel.getByText(/列表暂未更新/)).toHaveCount(0);
  expect(bodies).toEqual([{ content: ' 第一条 ' }]);
  expect(calls).toEqual(['GET', 'POST', 'GET', 'GET']);
});

for (const theme of ['light', 'dark'] as const) {
  test('library comment count, date and empty state remain readable in ' + theme, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 320, height: 720 });
    for (const empty of [false, true]) {
      await preview(page, empty ? { ...detail, comments: [], versions: [] } : detail, 200);
      const panel = page.locator('.library-comments');
      await expect(panel.getByText(empty ? '还没有评论或补充。' : comment.content)).toBeVisible();
      expect(await page.locator('html').evaluate(node => node.classList.contains('dark'))).toBe(theme === 'dark');
      const samples = await textContrast(panel, ['.library-section-heading > span',
        empty ? '.library-comment-empty' : '.library-comment footer span']);
      console.log('library comment contrast', theme, JSON.stringify(samples));
      for (const sample of samples) expect.soft(sample.ratio, sample.selector).toBeGreaterThanOrEqual(4.5);
      const history = page.locator('.library-versions');
      const summary = history.locator(':scope > summary');
      await expect(summary).toHaveText('版本记录 · ' + (empty ? 0 : 1) + ' 个版本');
      await summary.click();
      await expect(history).toHaveAttribute('open', '');
      const labels = await textContrast(history, [':scope > summary',
        ...(empty ? ['.library-comment-empty'] : [])]);
      console.log('library version contrast', theme, JSON.stringify(labels));
      for (const sample of labels) expect.soft(sample.ratio, sample.selector).toBeGreaterThanOrEqual(4.5);
    }
  });
}

const markdownPath = base + '/api/library/sample/export';
const markdownText = '# 合成测试\n\n第一行\n第二行 👓\n';

for (const [label, status, contentType, body] of [
  ['partial', 206, 'text/markdown', '# 合成'],
  ['partial range', 200, 'text/markdown', '# 合成'],
  ['no file', 204, 'text/markdown', ''],
  ['non-markdown', 200, 'text/html', '<p>服务暂不可用</p>'],
  ['error', 503, 'application/json', '{"error":{"message":"导出暂不可用"}}'],
  ['long error', 503, 'application/json', JSON.stringify({ error: { message: '暂时无法导出 ' + 'W'.repeat(76) } })],
] as const) {
  test('library Markdown export rejects ' + label + ' and retries the same file', async ({ page }) => {
    if (label === 'long error') await page.setViewportSize({ width: 320, height: 720 });
    const { reads, errors } = await preview(page, detail, 200);
    const requests: string[] = [], files: string[] = [];
    page.on('download', download => files.push(download.suggestedFilename()));
    await page.route(markdownPath, route => {
      requests.push(route.request().method());
      if (requests.length === 1) return route.fulfill({ status, contentType, body,
        headers: label === 'partial range' ? { 'content-range': 'bytes 0-7/32' } : {} });
      return route.fulfill({ contentType: 'text/markdown; charset=utf-8', body: markdownText,
        headers: { 'content-disposition': "attachment; filename*=UTF-8''" + encodeURIComponent('合成文章.md') } });
    });
    const action = page.getByRole('button', { name: '导出 Markdown', exact: true });
    await action.click();
    const alert = page.getByRole('alert').filter({ hasText: '导出' });
    await expect(alert).toContainText('重新点击');
    if (label === 'long error') {
      await expect(alert).toContainText('W'.repeat(76));
      expect(await alert.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
    }
    expect(files).toEqual([]);
    await expect(action).toBeEnabled();
    const finished = page.waitForEvent('download');
    await action.click();
    const file = await finished;
    expect(file.suggestedFilename()).toBe('合成文章.md');
    const chunks: Buffer[] = [];
    for await (const chunk of await file.createReadStream()) chunks.push(Buffer.from(chunk));
    expect(Buffer.concat(chunks).toString('utf8')).toBe(markdownText);
    await expect(alert).toHaveCount(0);
    expect(requests).toEqual(['GET', 'GET']);
    expect(files).toEqual(['合成文章.md']);
    expect(reads).toEqual(['GET']);
    expect(errors).toEqual([]);
  });
}

test('library Markdown export keeps one request, focus and the fallback name for an empty article', async ({ page }) => {
  await preview(page, detail, 200);
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  let calls = 0;
  await page.route(markdownPath, async route => {
    calls++;
    await wait;
    await route.fulfill({ contentType: 'text/markdown', body: '' });
  });
  const action = page.getByRole('button', { name: '导出 Markdown', exact: true });
  await action.press('Enter');
  try {
    await expect.poll(() => calls).toBe(1);
    await expect(action).toHaveAttribute('aria-busy', 'true');
    await expect(action).toBeDisabled();
    await expect(action).toBeFocused();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
  } catch (error) {
    release();
    throw error;
  }
  const waiting = page.waitForEvent('download');
  release();
  const file = await waiting;
  expect(file.suggestedFilename()).toBe('sample.md');
  expect(await file.failure()).toBeNull();
  await expect(action).toBeEnabled();
  await expect(action).toBeFocused();
  expect(calls).toBe(1);
});

test('library Markdown export cancels when the reader is closed before the file arrives', async ({ page }) => {
  const { errors } = await preview(page, detail, 200);
  const files: string[] = [], outcome: string[] = [];
  page.on('download', download => files.push(download.suggestedFilename()));
  page.on('requestfinished', r => { if (r.url() === markdownPath) outcome.push('finished'); });
  page.on('requestfailed', r => { if (r.url() === markdownPath) outcome.push('stopped'); });
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  let calls = 0;
  await page.route(markdownPath, async route => {
    calls++;
    await wait;
    await route.fulfill({ contentType: 'text/markdown', body: markdownText });
  });
  const action = page.getByRole('button', { name: '导出 Markdown', exact: true });
  try {
    await action.click();
    await expect.poll(() => calls).toBe(1);
    await page.getByRole('button', { name: '返回知识库', exact: true }).click();
    await expect(page).toHaveURL(base + '/library');
    await expect(action).toHaveCount(0);
  } finally { release(); }
  await expect.poll(() => outcome.length).toBe(1);
  expect(outcome).toEqual(['stopped']);
  expect(files).toEqual([]);
  expect(errors).toEqual([]);
});
