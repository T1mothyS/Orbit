import { diagnosticScreenshot } from './visual-check';
import { test, expect, type Page, type BrowserContext } from '@playwright/test';
import { base, endpoint, list, prepare } from './conversation-fixture';

const title = '整理照片';
const startTime = '2032-12-31T03:30:22.125Z';
const endTime = '2032-12-31T04:45:09.560Z';
const original = { key: '0', type: 'create', scheduleType: 'event', title, startTime, endTime };
const pending = { id: 'p1', state: 'pending', revision: 3, warnings: [], operations: [original] };
const target = base + '/api/ai-chat/plans/p1/operations/0';

async function open(page: Page, context: BrowserContext, width: number, overrides: Record<string, unknown> = {}) {
  const { errors, writes } = await prepare(page, context, width);
  let plan = { ...pending, operations: [{ ...original, ...overrides }] };
  const patches: Record<string, unknown>[] = [];
  await page.route(endpoint, route => route.fulfill({ json: list }));
  await page.route(base + '/api/ai-schedule/history?*', route => route.fulfill({ json: { messages: [{
    id: 'plan-draft', role: 'assistant', type: 'plan', text: '待确认草稿', timestamp: '2032-12-30T18:00:00Z', plan,
  }] } }));
  await page.route(target, route => {
    if (route.request().method() !== 'PATCH') return route.abort();
    const { expectedRevision, ...patch } = route.request().postDataJSON();
    patches.push({ expectedRevision, ...patch });
    plan = { ...plan, revision: plan.revision + 1, operations: [{ ...plan.operations[0], ...patch }] };
    return route.fulfill({ json: { plan, success: true } });
  });
  await page.goto(base + '/assistant?conversation=album');
  const edit = page.getByRole('button', { name: '编辑计划项 ' + title, exact: true });
  await edit.click();
  const editor = page.locator('.ai-plan-operation-editor');
  const field = (key: string) => editor.locator('[data-plan-field="' + key + '"] input').first();
  const save = editor.getByRole('button', { name: '保存这项', exact: true });
  return { editor, field, save, patches, errors, writes };
}

test.describe('editing draft dates in device time', () => {
  test.use({ timezoneId: 'America/Los_Angeles' });
  for (const width of [320, 1440]) {
    test('the editor matches the date and wall clock on the plan card at ' + width, async ({ page, context }) => {
      const { field, patches, writes, errors } = await open(page, context, width);
      await expect(field('startDate')).toHaveValue('2032-12-30');
      await expect(field('startTime')).toHaveValue('19:30');
      await expect(field('endDate')).toHaveValue('2032-12-30');
      await expect(field('endTime')).toHaveValue('20:45');
      const sheet = page.locator('.ai-plan-operation-editor');
      await expect(sheet).toContainText('设备时区（America/Los_Angeles）');
      expect(await sheet.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      await diagnosticScreenshot(page, { path: test.info().outputPath('draft-' + width + '.png'), animations: 'disabled' });
      expect(patches).toEqual([]);
      expect(writes).toEqual([]);
      expect(errors).toEqual([]);
    });
  }

  test('renaming a draft does not change the instant or its precision', async ({ page, context }) => {
    const { field, save, patches, writes, errors } = await open(page, context, 390);
    await field('title').fill('整理读书笔记');
    await save.click();
    await expect(save).toHaveCount(0);
    expect(patches).toHaveLength(1);
    expect(patches[0]).toMatchObject({ expectedRevision: 3, title: '整理读书笔记' });
    const next = { ...original, ...patches[0] };
    expect([next.startTime, next.endTime]).toEqual([startTime, endTime]);
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});

test.describe('changing an absolute draft clock', () => {
  test.use({ timezoneId: 'America/Los_Angeles' });
  test('adjusting only the end keeps the start and writes a device-zone instant', async ({ page, context }) => {
    const { field, save, patches, writes, errors, editor } = await open(page, context, 390);
    await expect(editor).toContainText('设备时区（America/Los_Angeles）');
    await field('endTime').fill('21:15');
    await field('endTime').press('Tab');
    await save.press('Enter');
    await expect(editor).toHaveCount(0);
    expect(patches).toHaveLength(1);
    expect(patches[0]).toMatchObject({ expectedRevision: 3, endTime: '2032-12-31T05:15:00.000Z' });
    expect({ ...original, ...patches[0] }).toMatchObject({ startTime });
    await expect(page.locator('.orbit-plan-item-time')).toContainText('19:30–21:15');
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('a skipped local clock is rejected without moving the stored instant or losing other fields', async ({ page, context }) => {
    const { field, save, patches, writes, errors, editor } = await open(page, context, 390, {
      startTime: '2026-03-08T09:30:00Z', endTime: '2026-03-08T11:30:00Z',
    });
    await field('title').fill('保留任务名');
    await field('startTime').fill('02:30');
    await field('startTime').press('Tab');
    await save.click();
    await expect(editor.getByRole('alert')).toContainText('设备时区内不存在这个时间');
    await expect(field('title')).toHaveValue('保留任务名');
    expect(patches).toEqual([]);
    await field('startTime').fill('03:05');
    await field('startTime').press('Tab');
    await save.click();
    await expect(editor).toHaveCount(0);
    expect(patches).toHaveLength(1);
    expect(patches[0]).toMatchObject({ expectedRevision: 3, title: '保留任务名', startTime: '2026-03-08T10:05:00.000Z' });
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('a cycle move can change only the written date', async ({ page, context }) => {
    const { field, save, patches, errors, writes } = await open(page, context, 768, {
      type: 'update', scheduleType: 'todo', scheduleId: 'reminder-cycle:month', startTime: '2032-12-31T00:00:00Z', endTime: null,
    });
    await expect(field('startDate')).toHaveValue('2032-12-31');
    await expect(field('startTime')).toHaveCount(0);
    await expect(field('title')).toHaveCount(0);
    await expect(field('startDate')).toHaveAccessibleName('本周期安排日期');
    await field('startDate').fill('2033-01-01');
    await field('startDate').press('Tab');
    await save.click();
    await expect(save).toHaveCount(0);
    expect(patches).toEqual([{ expectedRevision: 3, startTime: '2033-01-01T00:00:00' }]);
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('an all-day span follows its written start on the editing form', async ({ page, context }) => {
    const { field, save, patches, errors, writes } = await open(page, context, 430, {
      allDay: true, startTime: '2032-12-31T00:00:00', endTime: '2033-01-02T00:00:00',
    });
    await expect(field('startDate')).toHaveValue('2032-12-31');
    await expect(field('endDate')).toBeDisabled();
    await expect(field('endDate')).toHaveValue('2033-01-02');
    await field('startDate').fill('2033-01-01');
    await field('startDate').press('Tab');
    await expect(field('endDate')).toHaveValue('2033-01-03');
    await save.click();
    await expect(save).toHaveCount(0);
    expect(patches).toEqual([{ expectedRevision: 3, title, startTime: '2033-01-01T00:00:00', endTime: '2033-01-03T00:00:00' }]);
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('a partial update edits the original preview in device time without clearing omitted fields', async ({ page, context }) => {
    const { field, save, patches, errors, writes } = await open(page, context, 390, {
      type: 'update', scheduleId: 'old', startTime: null, endTime: null,
      effectiveTime: { scheduleType: 'event', startTime, endTime, allDay: false, isUnscheduled: false },
    });
    await expect(field('startDate')).toHaveValue('2032-12-30');
    await expect(field('startTime')).toHaveValue('19:30');
    await field('title').fill('核对照片');
    await save.click();
    await expect(save).toHaveCount(0);
    expect(patches).toEqual([{ expectedRevision: 3, title: '核对照片' }]);
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});

for (const allDay of [true, false]) {
  test('a temporary mode switch preserves the ' + (allDay ? 'all-day span' : 'timed endpoint'), async ({ page, context }) => {
    const startTime = allDay ? '2032-12-31T00:00:00' : '2032-12-31T10:00:09';
    const endTime = allDay ? '2033-01-02T00:00:00' : '2033-01-02T12:00:41';
    const { editor, field, save, patches, writes, errors } = await open(page, context, 390, { allDay, startTime, endTime });
    const toggle = editor.getByRole('checkbox', { name: '全天', exact: true });
    await toggle.click();
    for (const day of allDay ? ['2033-01-12'] : ['2033-01-01', '2032-12-31']) {
      await field('startDate').fill(day);
      await field('startDate').press('Tab');
    }
    await toggle.click();
    const expectedEnd = allDay ? '2033-01-14' : '2033-01-02';
    await expect(field('endDate')).toHaveValue(expectedEnd);
    if (allDay) await expect(field('endDate')).toBeDisabled();
    else await expect(field('endTime')).toHaveValue('12:00');
    await field('title').fill('校对原件');
    await save.click();
    await expect(editor).toHaveCount(0);
    expect(patches).toEqual([{ expectedRevision: 3, title: '校对原件',
      ...(allDay && { startTime: '2033-01-12T00:00:00', endTime: '2033-01-14T00:00:00' }) }]);
    await page.reload();
    await page.getByRole('button', { name: '编辑计划项 校对原件', exact: true }).click();
    await expect(field('endDate')).toHaveValue(expectedEnd);
    expect(patches).toHaveLength(1);
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
}

test('a todo editor does not offer a duration the service would drop', async ({ page, context }) => {
  const { editor, field, save, patches, writes, errors } = await open(page, context, 430, {
    scheduleType: 'todo', startTime: '2032-12-31T11:00:30', endTime: null,
  });
  await expect(field('endDate')).toHaveCount(0);
  await expect(field('endTime')).toHaveCount(0);
  await field('title').fill('待取材料');
  await save.click();
  await expect(editor).toHaveCount(0);
  expect(patches).toEqual([{ expectedRevision: 3, title: '待取材料' }]);
  expect(writes).toEqual([]);
  expect(errors).toEqual([]);
});
