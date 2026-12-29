import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { base, endpoint, list, prepare } from './conversation-fixture';
import { diagnosticScreenshot } from './visual-check';

const topic = '校对合同';
const original = { title: topic, type: 'create', scheduleType: 'event', key: '0',
  location: '图书馆', notes: '带上原稿', startTime: '2032-10-20T11:30:00', endTime: '2032-10-20T12:30:00' };
const second = { ...original, key: '1', title: '另一个条目' };
const first = { id: 'p1', state: 'pending', revision: 3, warnings: [], operations: [original, second] };
const editPath = base + '/api/ai-chat/plans/p1/operations/0';
type Mode = 'ok' | 'conflict' | 'partial' | 'lost' | 'foreign' | 'invalid';

async function begin(page: Page, context: BrowserContext, width: number, scenario: Mode = 'ok') {
  const { errors, writes } = await prepare(page, context, width);
  let plan = first;
  let disconnected = false;
  const patches: Record<string, unknown>[] = [];
  const confirmed: string[] = [];
  await page.route(endpoint, route => route.fulfill({ json: list }));
  await page.route(base + '/api/ai-schedule/history?*', route => disconnected
    ? route.fulfill({ status: 503, json: { error: '暂时不能同步' } })
    : route.fulfill({ json: { messages: [{
      id: 'm1', role: 'assistant', type: 'plan', timestamp: '2032-10-19T08:00:00Z', text: '待修改的草稿', plan,
    }] } }));
  await page.route(base + '/api/ai-chat/confirm', route => {
    confirmed.push(route.request().method());
    return route.abort();
  });
  await page.route(editPath, route => {
    expect(route.request().method()).toBe('PATCH');
    const raw = route.request().postDataJSON();
    patches.push(raw);
    const { expectedRevision, ...patch } = raw;
    if (scenario === 'conflict' && patches.length === 1) {
      plan = { ...plan, revision: 4, operations: [{ ...original, title: '现场校对', location: '教室' }, second] };
      return route.fulfill({ status: 409, json: { error: '计划已更新，请刷新后操作' } });
    }
    if (expectedRevision !== plan.revision) return route.fulfill({ status: 409, json: { error: '请刷新计划后操作' } });
    const saved = { ...plan, revision: plan.revision + 1, operations: [{ ...plan.operations[0], ...patch }, second] };
    if (scenario === 'lost') {
      plan = saved;
      disconnected = true;
      return route.abort();
    }
    if (scenario === 'ok' || scenario === 'conflict') plan = saved;
    return route.fulfill({ status: scenario === 'partial' ? 206 : 200, json: {
      success: true, planId: first.id,
      plan: scenario === 'invalid' ? { ...saved, operations: null } : scenario === 'foreign' ? { ...saved, id: 'p2' } : saved,
    } });
  });
  await page.goto(base + '/assistant?conversation=album');
  const action = (name: string) => page.getByRole('button', { name, exact: true });
  await action('编辑计划项 ' + topic).click();
  const editor = page.locator('.ai-plan-operation-editor');
  const title = editor.getByRole('textbox', { name: '标题', exact: true });
  const save = action('保存这项');
  const check = action('核对修改');
  await title.fill('带印章的合同');
  return { patches, title, editor, check, save, action,
    update(next: typeof plan) { plan = next; },
    recover() { disconnected = false; },
    clean() { expect(errors).toEqual([]); expect(writes).toEqual([]); expect(confirmed).toEqual([]); },
  };
}

for (const width of [320, 1440]) {
  test('a new revision preserves local edits, compares fields and explicitly resaves at ' + width, async ({ page, context }) => {
    const draft = await begin(page, context, width);
    const { action, save, patches, editor, title } = draft;
    await editor.getByRole('textbox', { name: '备注' }).fill('带彩色版');
    draft.update({ ...first, revision: 4, operations: [{ ...original, title: '现场校对', location: '教室' }, second] });
    await expect(editor.getByText('计划草稿已更新', { exact: true })).toBeVisible({ timeout: 5600 });
    await expect(title).toHaveValue('带印章的合同');
    await expect(editor).toContainText('现场校对');
    await expect(editor).toContainText('教室');
    await expect(action('确认执行')).toBeDisabled();
    await expect(action('使用新版生成草稿')).toBeDisabled();
    await expect(action('保留我的标题')).toHaveAttribute('aria-pressed', 'false');
    await action('保留我的标题').press('Enter');
    await expect(action('保留我的标题')).toHaveAttribute('aria-pressed', 'true');
    await diagnosticScreenshot(page, { path: test.info().outputPath('review-' + width + '.png'), animations: 'disabled' });
    await action('使用新版生成草稿').click();
    await expect(title).toHaveValue('带印章的合同');
    await expect(editor.getByRole('textbox', { name: '地点' })).toHaveValue('教室');
    await expect(editor.getByRole('textbox', { name: '备注' })).toHaveValue('带彩色版');
    expect(patches).toEqual([]);
    await save.click();
    await expect(editor).toHaveCount(0);
    expect(patches).toEqual([{ expectedRevision: 4, title: '带印章的合同', notes: '带彩色版' }]);
    await expect(action('编辑计划项 带印章的合同')).toBeVisible();
    draft.clean();
  });
}

test('a rejected edit can choose the newer title and retain a local note without resubmitting', async ({ page, context }) => {
  const draft = await begin(page, context, 390, 'conflict');
  await draft.editor.getByRole('textbox', { name: '备注' }).fill('保留本地备注');
  await draft.save.click();
  await draft.check.click({ timeout: 3500 });
  await draft.action('采用最新标题').click();
  await draft.action('使用新版生成草稿').click();
  await expect(draft.title).toHaveValue('现场校对');
  await expect(draft.editor.getByRole('textbox', { name: '备注' })).toHaveValue('保留本地备注');
  expect(draft.patches).toHaveLength(1);
  await draft.save.click();
  await expect(draft.editor).toHaveCount(0);
  expect(draft.patches[1]).toEqual({ expectedRevision: 4, title: '现场校对', notes: '保留本地备注' });
  draft.clean();
});

test('reindexed items cannot inherit the old draft or revision', async ({ page, context }) => {
  const draft = await begin(page, context, 390);
  draft.update({ ...first, revision: 4, operations: [{ ...second, key: '0' }] });
  await expect(draft.editor).toContainText('计划条目已变化', { timeout: 5500 });
  await expect(draft.title).toHaveValue('带印章的合同');
  await expect(draft.save).toHaveCount(0);
  await expect(draft.action('使用新版生成草稿')).toHaveCount(0);
  const retained = draft.editor.getByRole('textbox', { name: '待保留的草稿内容' });
  await retained.focus({ timeout: 2000 });
  await expect(retained).toBeFocused();
  await expect(retained).toHaveAttribute('readonly', '');
  await expect(retained).toHaveValue(/带印章的合同/);
  await draft.action('取消编辑').click();
  await expect(draft.action('编辑计划项 另一个条目')).toBeVisible();
  expect(draft.patches).toHaveLength(0);
  draft.clean();
});

test('a lost edit response offers a read only check which never overwrites another edit', async ({ page, context }) => {
  const draft = await begin(page, context, 390, 'lost');
  await draft.save.click();
  await expect(draft.check).toBeVisible({ timeout: 3000 });
  await draft.check.click();
  await expect(draft.editor).toContainText('暂时无法核对');
  await expect(draft.title).toHaveValue('带印章的合同');
  await expect(draft.save).toHaveCount(0);
  draft.recover();
  await draft.check.click();
  await expect(draft.editor).toContainText('最新草稿已包含你的修改');
  await draft.action('查看最新草稿').click();
  await expect(draft.action('编辑计划项 带印章的合同')).toBeVisible();
  await expect(draft.action('确认执行')).toBeEnabled();
  expect(draft.patches).toEqual([{ expectedRevision: 3, title: '带印章的合同' }]);
  draft.clean();
});

for (const mode of ['partial', 'foreign', 'invalid'] as const) {
  test('a ' + mode + ' draft acknowledgement cannot enable execution of the old plan', async ({ page, context }) => {
    const draft = await begin(page, context, 390, mode);
    await draft.save.click();
    await expect(draft.check).toBeVisible({ timeout: 3200 });
    await expect(draft.title).toHaveValue('带印章的合同');
    await draft.check.click();
    await expect(draft.editor).toContainText('尚未核实');
    await expect(draft.action('确认执行')).toBeDisabled();
    await expect(draft.save).toHaveCount(0);
    expect(draft.patches).toHaveLength(1);
    draft.clean();
  });
}

test('sibling actions do not discard an open draft', async ({ page, context }) => {
  const draft = await begin(page, context, 430);
  await expect(draft.action('编辑计划项 另一个条目')).toBeDisabled({ timeout: 3200 });
  await expect(draft.action('删除待创建条目 另一个条目')).toBeDisabled();
  await expect(page.locator('.orbit-plan-actions').getByRole('button', { name: '取消' })).toBeDisabled();
  await expect(draft.title).toHaveValue('带印章的合同');
  await draft.action('取消编辑').press('Enter');
  await expect(draft.action('编辑计划项 另一个条目')).toBeEnabled();
  expect(draft.patches).toEqual([]);
  draft.clean();
});

test('a concurrent location change does not acknowledge clearing the inherited end', async ({ page, context }) => {
  const { errors, writes } = await prepare(page, context, 390);
  const before = { ...original, isUnscheduled: false, allDay: false };
  let operation = { ...original, type: 'update', scheduleId: 'walk', before,
    startTime: null, endTime: null, effectiveTime: { ...before, endTime: before.endTime as string | null } };
  let revision = first.revision;
  const patches: Record<string, unknown>[] = [];
  const current = () => ({ ...first, revision, operations: [operation] });
  await page.route(endpoint, route => route.fulfill({ json: list }));
  await page.route(base + '/api/ai-schedule/history?*', route => route.fulfill({ json: { messages: [{
    id: 'm1', role: 'assistant', type: 'plan', text: '修改日程', plan: current(),
  }] } }));
  await page.route(editPath, route => {
    expect(route.request().method()).toBe('PATCH');
    patches.push(route.request().postDataJSON());
    revision++;
    if (patches.length === 1) {
      operation = { ...operation, location: '新地点' };
      return route.fulfill({ status: 409, json: { error: '计划已更新' } });
    }
    operation = { ...operation, effectiveTime: { ...operation.effectiveTime, endTime: null } };
    return route.fulfill({ json: { success: true, plan: current() } });
  });
  await page.goto(base + '/assistant?conversation=album');
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click();
  await click('编辑计划项 ' + topic);
  const editor = page.locator('.ai-plan-operation-editor');
  const end = editor.locator('[data-plan-field="endTime"] input');
  await expect(end).toHaveValue('12:30');
  await end.fill('');
  await end.press('Tab');
  await click('保存这项');
  await click('核对修改');
  await expect(editor).toContainText('计划草稿已更新', { timeout: 3200 });
  await expect(editor).toContainText('新地点');
  await expect(editor).not.toContainText('最新草稿已包含你的修改');
  await click('使用新版生成草稿');
  await expect(editor.getByRole('textbox', { name: '地点' })).toHaveValue('新地点');
  await expect(end).toHaveValue('');
  expect(patches).toEqual([{ title: topic, endTime: null, expectedRevision: 3 }]);
  await click('保存这项');
  await expect(editor).toHaveCount(0);
  expect(patches[1]).toEqual({ title: topic, endTime: null, expectedRevision: 4 });
  expect(patches).toHaveLength(2);
  expect(writes).toEqual([]);
  expect(errors).toEqual([]);
});

test('an older poll and nested page do not replace the accepted revision or ongoing draft', async ({ page, context }) => {
  const { errors, writes } = await prepare(page, context, 390);
  const latest = { id: 'later', role: 'assistant', type: 'text', text: '另一条回复' };
  const earlier = { id: 'earlier', role: 'user', type: 'text', text: '更早的内容' };
  const methods: number[] = [];
  const pending = { id: 'm1', role: 'assistant', type: 'plan', text: '等候修改', plan: first };
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  let reads = 0;
  await page.route(endpoint, route => route.fulfill({ json: list }));
  await page.route(base + '/api/ai-schedule/history?*', async route => {
    if (new URL(route.request().url()).searchParams.has('before')) {
      return route.fulfill({ json: { messages: [earlier, pending], nextBefore: null, start: 'older' } });
    }
    const n = ++reads;
    if (n >= 3) await delayed;
    const messages = n === 1 ? [pending] : n === 2 ? [pending, latest]
      : [pending, latest, { ...latest, id: 'third', text: '稍后返回的回复' }];
    return route.fulfill({ json: { messages, start: 'first', nextBefore: 'previous' } });
  });
  await page.route(editPath, route => {
    expect(route.request().method()).toBe('PATCH');
    const { expectedRevision, title } = route.request().postDataJSON();
    methods.push(expectedRevision);
    const plan = { ...first, revision: expectedRevision + 1, operations: [{ ...original, title }, second] };
    return route.fulfill({ json: { success: true, plan } });
  });
  await page.goto(base + '/assistant?conversation=album');
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click();
  await click('编辑计划项 ' + topic);
  const title = page.locator('.ai-plan-operation-editor').getByRole('textbox', { name: '标题', exact: true });
  await title.fill('继续校对');
  try {
    await expect(page.getByText('另一条回复', { exact: true })).toBeVisible();
    await expect.poll(() => reads, { timeout: 6000 }).toBeGreaterThanOrEqual(3);
    await expect(title).toHaveValue('继续校对');
    await click('保存这项');
    await expect(title).toHaveCount(0);
  } finally { release(); }
  await expect(page.getByText('稍后返回的回复', { exact: true })).toBeVisible();
  await click('加载更早记录');
  await expect(page.getByText('更早的内容', { exact: true })).toBeVisible();
  await click('编辑计划项 继续校对');
  await expect(title).toHaveValue('继续校对');
  await title.fill('复核完成');
  await click('保存这项');
  await expect(title).toHaveCount(0);
  expect(methods).toEqual([3, 4]);
  expect(writes).toEqual([]);
  expect(errors).toEqual([]);
});
