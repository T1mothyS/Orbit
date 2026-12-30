import { expect, test, type Page } from '@playwright/test';
import { fixtureToken } from './auth-fixture';
import { diagnosticScreenshot } from './visual-check';

const base = 'http://127.0.0.1:4187';
const draft = {
  title: '合成事项 A', kind: 'schedule', dueDate: '2028-02-29', dueTime: '09:00', reminderOffsets: [2, 0],
  actionGuide: '查看提醒', templateKey: 'custom', confidence: { title: .9 }, warnings: [], notes: '',
  recurrence: { frequency: 'monthly', interval: 1, unit: 'month', advancePolicy: 'calendar' },
};
const first = { id: 'first', status: 'draft', expiresAt: '2028-03-01T14:00:00Z', draft };
const second = { id: 'second', status: 'draft', expiresAt: first.expiresAt,
  draft: { ...draft, title: '合成事项 B', kind: 'recurring' } };
const imports = [first, second];
const toggle = (page: Page, name: 'A' | 'B') => page.getByRole('button', { name: new RegExp('^合成事项 ' + name) });
const title = (page: Page) => page.getByLabel('标题', { exact: true });
const offsets = (page: Page) => page.getByLabel('提醒提前天数', { exact: true });

test.beforeEach(async ({ page, context }) => {
  const token = await fixtureToken(context, 'preview-guards@example.invalid');
  await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  await page.setViewportSize({ width: 390, height: 844 });
});

async function fixture(page: Page, initial: unknown = { imports }, status = 200, options: {
  viaSettings?: boolean; settingsFailures?: number;
  holdSettings?: Promise<void>; holdList?: Promise<void>;
} = {}) {
  const types: string[] = [], errors: string[] = [];
  page.on('pageerror', error => errors.push(error.name));
  let reads = 0, settingsReads = 0;
  await page.route(/\/api\/(?:ai\/imports|email-import)(?:\/|\?|$)/, async route => {
    const request = route.request(), path = new URL(request.url());
    if (request.method() === 'GET' && path.pathname === '/api/email-import/settings') {
      settingsReads++;
      if (options.holdSettings) await options.holdSettings;
      if (settingsReads <= (options.settingsFailures ?? 0)) {
        return route.fulfill({ status: 503, json: { error: '暂时无法读取设置。' } });
      }
      return route.fulfill({ json: { setting: null, imapConfigured: false } });
    }
    if (request.method() === 'GET' && path.pathname === '/api/ai/imports' && path.search === '?status=draft') {
      reads++;
      if (options.holdList) await options.holdList;
      return route.fulfill(reads === 1 ? { json: initial, status } : { json: { imports } });
    }
    types.push(request.method());
    return route.abort();
  });
  if (options.viaSettings) {
    await page.goto(base + '/settings/advanced');
    await page.getByRole('link', { name: '打开邮箱导入', exact: true }).click();
  } else await page.goto(base + '/import');
  return () => ({ reads, settingsReads, types, errors });
}

for (const [reason, result, status] of [
  ['absent list', {}, 200],
  ['partial read', { imports }, 206],
  ['duplicate draft', { imports: [first, first] }, 200],
  ['incomplete entry', { imports: [first, { ...second, draft: null }] }, 200],
] as const) {
  test('pending import list isolates ' + reason + ' and only retries its own read', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    const counts = await fixture(page, result, status);
    await expect(page.getByRole('alert')).toContainText('导入草稿');
    await expect(toggle(page, 'A')).toHaveCount(0);
    await expect(page.getByText('还没有待处理的邮件')).toHaveCount(0);
    const retry = page.getByRole('button', { name: '重新读取', exact: true });
    await retry.focus();
    await expect(retry).toBeInViewport({ ratio: 1 });
    if (status === 206) {
      await page.evaluate(() => document.fonts.ready);
      await diagnosticScreenshot(page, { path: test.info().outputPath('read-320.png'), animations: 'disabled' });
      expect(await retry.evaluate(button => {
        const text = document.createTreeWalker(button, NodeFilter.SHOW_TEXT).nextNode()!;
        const range = document.createRange();
        range.selectNodeContents(text);
        return range.getClientRects().length;
      })).toBe(1);
      expect((await page.getByRole('alert').innerText()).match(/导入草稿/g)).toHaveLength(1);
    }
    await retry.press('Enter');
    await expect(toggle(page, 'B')).toBeVisible();
    await expect(page.getByRole('heading', { name: '待确认草稿' })).toBeFocused();
    await expect(page.getByRole('alert')).toHaveCount(0);
    expect(counts()).toEqual({ reads: 2, settingsReads: 1, types: [], errors: [] });
  });
}

test('pending import keeps edits and keyboard focus across a settings-only retry', async ({ page }) => {
  const counts = await fixture(page, { imports }, 200, { settingsFailures: 2 });
  const retry = page.getByRole('button', { name: '重新读取', exact: true });
  await toggle(page, 'A').click();
  await title(page).fill('只在本页编辑的文字');
  await retry.focus();
  await retry.press('Enter');
  await expect.poll(() => counts().settingsReads).toBe(2);
  await expect(retry).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: '邮箱导入设置', exact: true })).toBeFocused();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(title(page)).toHaveValue('只在本页编辑的文字');
  expect(counts()).toEqual({ reads: 1, settingsReads: 3, types: [], errors: [] });
});

for (const target of ['list', 'settings']) {
  test('pending import only waits for its own retry before returning focus, ' + target, async ({ page }) => {
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const list = target === 'list';
    const counts = await fixture(page, list ? {} : { imports }, 200,
      list ? { holdSettings: held } : { holdList: held, settingsFailures: 1 });
    try {
      const retry = page.getByRole('button', { name: '重新读取', exact: true });
      await retry.press('Enter');
      const name = list ? '待确认草稿' : '邮箱导入设置';
      await expect(page.getByRole('heading', { name, exact: true })).toBeFocused({ timeout: 3000 });
    } finally {
      release();
    }
    await expect(toggle(page, 'A')).toBeVisible();
    await expect(page.getByText('当前没有可用的邮箱导入设置。', { exact: true })).toBeVisible();
    expect(counts()).toEqual({ reads: list ? 2 : 1, settingsReads: list ? 1 : 2, types: [], errors: [] });
  });
}

test('pending import list only shows its empty state after confirmed empty data', async ({ page }) => {
  const counts = await fixture(page, { imports: [] });
  await expect(page.getByText('还没有待处理的邮件')).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(counts()).toEqual({ reads: 1, settingsReads: 1, types: [], errors: [] });
});

for (const width of [390, 1440]) {
  test('pending import drafts keep local edits on reselection and ask before switching at ' + width, async ({ page }) => {
    if (width === 390) await page.addInitScript(() => localStorage.setItem('theme', 'dark'));
    await page.setViewportSize({ width, height: 844 });
    const counts = await fixture(page);
    await toggle(page, 'A').click();
    await title(page).fill('本地修改');
    await offsets(page).fill('4,0');
    await toggle(page, 'A').click();
    await expect(title(page)).toHaveValue('本地修改');
    await expect(offsets(page)).toHaveValue('4,0');
    await toggle(page, 'B').click();
    const prompt = page.getByRole('dialog', { name: '放弃未保存的修改？' });
    await expect(prompt).toBeVisible();
    await expect(prompt).toContainText('不会删除原草稿');
    await diagnosticScreenshot(page, { path: test.info().outputPath('switch-' + width + '.png'), animations: 'disabled' });
    await page.keyboard.press('Escape');
    await expect(toggle(page, 'B')).toBeFocused();
    await expect(title(page)).toHaveValue('本地修改');
    await expect(offsets(page)).toHaveValue('4,0');
    await toggle(page, 'B').press('Enter');
    await prompt.getByRole('button', { name: '放弃修改' }).click();
    await expect(title(page)).toHaveValue('合成事项 B');
    await expect(page.getByRole('combobox', { name: '周期', exact: true })).toBeVisible();
    await toggle(page, 'A').click();
    await expect(title(page)).toHaveValue('合成事项 A');
    await expect(offsets(page)).toHaveValue('2,0');
    expect(counts()).toEqual({ reads: 1, settingsReads: 1, types: [], errors: [] });
  });
}

test('pending import compares reverted title and offset edits before changing selection', async ({ page }) => {
  const counts = await fixture(page);
  await toggle(page, 'A').click();
  await title(page).fill('改名');
  await title(page).fill('合成事项 A');
  await offsets(page).fill('3,0');
  await toggle(page, 'B').click();
  await expect(page.getByText('放弃未保存的修改？', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await offsets(page).fill('2,0');
  await toggle(page, 'B').click();
  await expect(title(page)).toHaveValue('合成事项 B');
  expect(counts()).toEqual({ reads: 1, settingsReads: 1, types: [], errors: [] });
});

for (const width of [390, 1440]) {
  test('pending import draft survives a cancelled departure at ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const viaSettings = width === 390;
    const counts = await fixture(page, { imports }, 200, { viaSettings });
    await toggle(page, 'A').click();
    await title(page).fill('仍在核对的标题');
    const leave = async () => {
      if (viaSettings) await page.goBack();
      else await page.getByRole('link', { name: '返回今日行动中心', exact: true }).click();
    };
    const prompt = page.getByRole('dialog', { name: '放弃未保存的修改？' });
    await leave();
    await expect(prompt).toBeVisible({ timeout: 3000 });
    await expect(page).toHaveURL(base + '/import');
    await page.keyboard.press('Escape');
    await expect(prompt).toHaveCount(0);
    await expect(title(page)).toHaveValue('仍在核对的标题');
    if (viaSettings) {
      await leave();
      await prompt.getByRole('button', { name: '放弃修改' }).click();
    } else {
      await title(page).fill(draft.title);
      await leave();
    }
    await expect(page).toHaveURL(base + (viaSettings ? '/settings/advanced' : '/today'));
    await expect(prompt).toHaveCount(0);
    expect(counts()).toEqual({ reads: 1, settingsReads: 1, types: [], errors: [] });
  });
}

const submitDraft = (page: Page) => page.getByRole('button', { name: '确认并创建', exact: true });
function confirmed(item: typeof first, title: string) {
  return {
    import: { ...item, status: 'confirmed', draft: { ...item.draft, title } },
    created: item.draft.kind === 'schedule'
      ? { id: 'todo', type: 'todo', title, start_time: '2028-02-29T09:00:00' }
      : { id: 'series', type: 'generic', name: title, config: { rule: { anchorDate: item.draft.dueDate } } },
  };
}

for (const width of [320, 1440]) {
  test('import confirmation locks all editable fields until the matching result, ' + width, async ({ page }) => {
    const small = width === 320, item = small ? first : second;
    await page.setViewportSize({ width, height: small ? 640 : 900 });
    const counts = await fixture(page);
    const sent: unknown[] = [];
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/api/ai/imports/' + item.id + '/confirm', async route => {
      expect(route.request().method()).toBe('POST');
      sent.push(route.request().postDataJSON());
      await held;
      await route.fulfill({ json: confirmed(item, '等待核对') });
    });
    let statusReads = 0;
    await page.route('**/api/operations/ai-import/**', route => { statusReads++; return route.abort(); });
    await toggle(page, small ? 'A' : 'B').click();
    const date = page.getByLabel('到期日期', { exact: true });
    await expect(date).toHaveValue(item.draft.dueDate);
    expect(await date.evaluate(input => input.scrollWidth <= input.clientWidth)).toBe(true);
    await title(page).fill('等待核对');
    await submitDraft(page).click();
    try {
      await expect.poll(() => sent.length).toBe(1);
      await expect(page.getByRole('button', { name: '正在创建…' })).toBeDisabled();
      await expect(toggle(page, small ? 'B' : 'A')).toBeDisabled();
      await expect(page.getByRole('button', { name: '丢弃草稿' })).toBeDisabled();
      for (const field of ['标题', '创建为', '到期日期', '导入提醒时间', '下一步操作', '提醒提前天数',
        ...(small ? [] : ['事务类型', '周期'])]) {
        await expect(page.getByLabel(field, { exact: true })).toBeDisabled({ timeout: 2000 });
      }
    } finally { release(); }
    await expect(page.getByText(small ? '待办日程已创建' : '周期事务已创建', { exact: true })).toBeVisible();
    await expect(title(page)).toHaveCount(0);
    await expect(toggle(page, small ? 'A' : 'B')).toHaveCount(0);
    await expect(toggle(page, small ? 'B' : 'A')).toBeEnabled();
    expect(sent).toEqual([{ draft: { ...item.draft, title: '等待核对' } }]);
    expect(statusReads).toBe(0);
    expect(counts()).toEqual({ reads: 1, settingsReads: 1, types: [], errors: [] });
  });
}

for (const outcome of ['partial', 'different draft', 'verified', 'not saved'] as const) {
  test('import confirmation checks the original operation once after ' + outcome, async ({ page }) => {
    const counts = await fixture(page);
    const calls: string[] = [];
    const receipt = confirmed(first, '开会提醒');
    await page.route('**/api/ai/imports/first/confirm', async route => {
      calls.push(route.request().method());
      expect(route.request().postDataJSON()).toEqual({ draft: receipt.import.draft });
      if (outcome === 'partial') return route.fulfill({ status: 206, json: receipt });
      if (outcome === 'different draft') return route.fulfill({ json: confirmed(second, '开会提醒') });
      return route.fulfill({ status: 503, json: { error: '服务暂时不可用' } });
    });
    await page.route('**/api/operations/ai-import/**', route => {
      calls.push(route.request().method() + ' ' + new URL(route.request().url()).pathname);
      return route.fulfill({ json: { operationId: 'first', ...(outcome === 'verified'
        ? { state: 'committed', result: receipt } : outcome === 'not saved'
          ? { state: 'uncommitted' } : { state: 'durability_unknown' }) } });
    });
    await toggle(page, 'A').click();
    await title(page).fill('开会提醒');
    await submitDraft(page).click();
    const success = page.getByText('待办日程已创建', { exact: true });
    if (outcome === 'verified') {
      await expect(success).toBeVisible({ timeout: 2500 });
      await expect(title(page)).toHaveCount(0);
      await expect(toggle(page, 'A')).toHaveCount(0);
    } else {
      const error = page.getByRole('alert');
      await expect(error).toContainText(outcome === 'not saved' ? '尚未创建' : '创建结果待核对', { timeout: 2500 });
      await expect(success).toHaveCount(0);
      await expect(title(page)).toBeEditable();
      await expect(title(page)).toHaveValue('开会提醒');
      await expect(offsets(page)).toHaveValue('2,0');
      await expect(submitDraft(page)).toBeEnabled();
      await expect(toggle(page, 'A')).toHaveAttribute('aria-current', 'true');
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      await title(page).fill('保留核对后的输入');
    }
    expect(calls).toEqual(['POST', 'GET /api/operations/ai-import/first']);
    expect(counts()).toEqual({ reads: 1, settingsReads: 1, types: [], errors: [] });
  });
}

test('import confirmation keeps the form locked during verification and shows the result beside a long list', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const more = Array.from({ length: 32 }, (_, i) => ({
    ...second, id: 'extra-' + i, draft: { ...second.draft, title: '其他草稿 ' + i },
  }));
  const counts = await fixture(page, { imports: [...more, first] });
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const calls: string[] = [];
  await page.route('**/api/ai/imports/first/confirm', route => {
    calls.push(route.request().method());
    return route.fulfill({ status: 202, json: {} });
  });
  await page.route('**/api/operations/ai-import/first', async route => {
    calls.push(route.request().method());
    await held;
    await route.fulfill({ json: {
      state: 'committed', operationId: first.id, result: confirmed(first, first.draft.title),
    } });
  });
  await toggle(page, 'A').click();
  await submitDraft(page).click();
  const success = page.getByRole('status').filter({ hasText: '待办日程已创建' });
  try {
    await expect.poll(() => calls).toEqual(['POST', 'GET']);
    await expect(title(page)).toBeDisabled();
    await expect(page.getByRole('button', { name: '正在创建…' })).toBeDisabled();
    await expect(success).toHaveCount(0);
  } finally { release(); }
  await expect(success).toBeInViewport({ ratio: 1, timeout: 2500 });
  expect(await success.evaluate(el => document.activeElement === el.parentElement)).toBe(true);
  await expect(toggle(page, 'A')).toHaveCount(0);
  const remaining = page.getByRole('button', { name: /^其他草稿 / });
  await expect(remaining).toHaveCount(more.length);
  await remaining.last().click();
  await expect(title(page)).toHaveValue(more[more.length - 1].draft.title);
  await expect(success).toHaveCount(0);
  expect(calls).toEqual(['POST', 'GET']);
  expect(counts()).toEqual({ reads: 1, settingsReads: 1, types: [], errors: [] });
});
