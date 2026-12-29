import { expect, test, type Locator, type BrowserContext, type Page } from '@playwright/test';
import { base, endpoint, list, prepare } from './conversation-fixture';
import { diagnosticScreenshot } from './visual-check';

const title = '去取照片和装订整理后的资料';
const op = { key: '0', type: 'create', scheduleType: 'event', title, startTime: '2032-12-30T09:00:00' };
const row = { ...op, key: '1', title: '修改行程', type: 'update', scheduleId: 'original' };
const recurring = { ...op, type: 'create_recurring', notes: '原始步骤',
  recurrence: { frequency: 'weekly', interval: 1, unit: 'week', anchorDate: '2032-12-30', reminderTime: '09:00' } };
async function show(page: Page, context: BrowserContext, width: number, height: number, dark = false, first = op) {
  const { errors, writes } = await prepare(page, context, width);
  await page.setViewportSize({ width, height });
  await page.addInitScript(theme => localStorage.setItem('theme', theme), dark ? 'dark' : 'light');
  await page.route(endpoint, route => route.fulfill({ json: list }));
  await page.route(base + '/api/ai-schedule/history?*', route => route.fulfill({ json: { messages: [{
    id: 'm1', role: 'assistant', text: '待确认的操作', timestamp: '2032-12-30T08:00:00Z', type: 'plan',
    plan: { id: 'p1', state: 'pending', revision: 3, warnings: [], operations: [first, row] },
    scheduleItems: [{ id: 'original', type: 'event', title: '修改行程', start_time: '2032-12-31T10:00:00' }],
  }] } }));
  await page.route(base + '/api/ai-chat/**', route => {
    if (route.request().method() !== 'GET') writes.push(route.request().method());
    return route.abort();
  });
  await page.goto(base + '/assistant?conversation=album');
  const plan = page.locator('.orbit-plan');
  const button = (name: string) => plan.getByRole('button', { name, exact: true });
  const edit = button('编辑计划项 ' + title);
  await expect(edit).toBeEnabled();
  await page.evaluate(() => document.fonts.ready);
  // Finish the initial smooth scroll before resizing the composer or
  // centering an action. A pending frame can move it after scrollIntoView.
  const timeline = page.locator('[data-orbit-messages]');
  await expect(timeline.getByRole('button', { name: '复制回复', exact: true })).toBeInViewport({ ratio: 1 });
  await expect.poll(() => timeline.evaluate(async el => {
    const top = el.scrollTop;
    const height = el.clientHeight;
    for (let frame = 0; frame < 2; frame++) {
      await new Promise(resolve => requestAnimationFrame(resolve));
      if (el.scrollTop !== top || el.clientHeight !== height) return false;
    }
    return true;
  })).toBe(true);
  return { plan, edit, button, errors, writes };
}

async function hitbox(target: Locator) {
  await target.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
  const measure = await target.evaluate(el => {
    const rect = el.getBoundingClientRect();
    const x = Math.floor(rect.x + rect.width / 2);
    const y = Math.floor(rect.y + rect.height / 2);
    const missed: number[][] = [];
    // Check both edges of each axis and points inside the rounded corners.
    for (const [dx, dy] of [[0, 0], [-21, 0], [21, 0], [0, -21], [0, 21],
      [-15, -15], [-15, 15], [15, -15], [15, 15]]) {
      if (!el.contains(document.elementFromPoint(x + dx, y + dy))) missed.push([dx, dy]);
    }
    const icon = el.classList.contains('orbit-plan-row-action');
    const hit = icon ? getComputedStyle(el, '::after') : null;
    const width = rect.width - (parseFloat(hit?.left || '') || 0) - (parseFloat(hit?.right || '') || 0);
    const height = rect.height - (parseFloat(hit?.top || '') || 0) - (parseFloat(hit?.bottom || '') || 0);
    return { missed, x, y, width, height, label: el.getAttribute('aria-label') || el.textContent };
  });
  expect(measure.missed, measure.label || 'active area').toEqual([]);
  expect(measure.width).toBeGreaterThanOrEqual(44);
  expect(measure.height).toBeGreaterThanOrEqual(44);
  return measure;
}

test.describe('touch plan controls', () => {
  test.use({ hasTouch: true });
  for (const [width, height] of [[320, 568], [390, 844], [430, 932], [667, 320], [767, 864], [768, 1024], [1440, 900]]) {
    test('plan buttons have separate hit areas at ' + width + 'x' + height, async ({ page, context }) => {
      const { plan, edit, button, writes, errors } = await show(page, context, width, height, width === 390 || width === 768);
      expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
      await expect(edit).toHaveCSS('width', '28px');
      await expect(edit).toHaveCSS('height', '28px');
      const point = await hitbox(edit);
      await page.touchscreen.tap(point.x + 19, point.y);
      const editor = plan.locator('.ai-plan-operation-editor');
      await expect(editor).toBeVisible();
      await hitbox(button('取消编辑'));
      await hitbox(button('保存这项'));
      await hitbox(editor.getByRole('button', { name: '取消', exact: true }));
      for (const label of ['全天', '无固定期限待办']) {
        const item = editor.getByText(label, { exact: true }).locator('xpath=ancestor-or-self::label[1]');
        const checkbox = editor.getByRole('checkbox', { name: label, exact: true });
        const point = await hitbox(item);
        await expect(checkbox).not.toBeChecked();
        // Tap the label text separately from the glyph.
        await page.touchscreen.tap(point.x + Math.floor(point.width / 2) - 8, point.y);
        await expect(checkbox).toBeChecked({ timeout: 3000 });
        if (label === '无固定期限待办') await expect(editor.getByRole('checkbox', { name: '全天' })).toBeDisabled();
        await checkbox.tap();
        await expect(checkbox).not.toBeChecked({ timeout: 3000 });
      }
      for (const label of ['标题', '地点', '备注']) {
        const field = editor.getByRole('textbox', { name: label, exact: true });
        expect(await field.evaluate(el => el.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
        expect(await field.evaluate(el => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
      }
      expect(await editor.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      if (width === 320 || width === 390 || width === 1440) {
        await editor.getByRole('checkbox', { name: '全天' }).evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
        await diagnosticScreenshot(page, { path: test.info().outputPath('fields-' + width + '.png'), animations: 'disabled' });
      }
      await button('取消编辑').tap();
      await expect(editor).toHaveCount(0);
      await hitbox(button('删除待创建条目 ' + title));
      await hitbox(button('打开日程详情：修改行程'));
      await hitbox(button('取消'));
      await hitbox(button('确认执行'));
      expect(await plan.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      await diagnosticScreenshot(page, { path: test.info().outputPath('hitbox-' + width + '.png'), animations: 'disabled' });
      expect(writes).toEqual([]);
      expect(errors).toEqual([]);
    });
  }
});

test('closing a plan editor returns focus to its row without executing it', async ({ page, context }) => {
  const { edit, button, writes, errors } = await show(page, context, 1440, 900);
  await edit.press('Enter');
  await expect(page.getByRole('textbox', { name: '标题', exact: true })).toBeFocused();
  await button('取消编辑').press('Enter');
  await expect(edit).toBeFocused({ timeout: 3000 });
  expect(writes).toEqual([]);
  expect(errors).toEqual([]);
});

test('the empty title has one linked explanation and keeps a stable accessible name', async ({ page, context }) => {
  const { edit, button, writes, errors } = await show(page, context, 390, 844);
  await edit.press('Enter');
  const editor = page.locator('.ai-plan-operation-editor');
  const field = editor.locator('[data-plan-field="title"] input');
  await field.fill('');
  await button('保存这项').press('Enter');
  await expect(field).toBeFocused();
  await expect(editor.getByText('标题不能为空', { exact: true })).toHaveCount(1, { timeout: 2500 });
  await expect(field).toHaveAccessibleName('标题');
  await expect(field).toHaveAccessibleDescription('标题不能为空');
  await field.fill(title);
  await expect(field).not.toHaveAttribute('aria-invalid', 'true');
  await expect(editor.getByRole('alert')).toHaveCount(0);
  expect(writes).toEqual([]);
  expect(errors).toEqual([]);
});

test('recurring instructions and clocks keep one explanation per invalid value before saving', async ({ page, context }) => {
  const { edit, button, writes, errors } = await show(page, context, 320, 568, true, recurring);
  const updates: unknown[] = [];
  const anchorDate = '2033-01-06', reminderTime = '10:25', actionGuide = '先整理，再归档';
  await page.route(base + '/api/ai-chat/plans/p1/operations/0', route => {
    updates.push([route.request().method(), route.request().postDataJSON()]);
    const saved = { ...recurring, notes: actionGuide, recurrence: { ...recurring.recurrence, anchorDate, reminderTime } };
    return route.fulfill({ json: { success: true, plan: {
      id: 'p1', state: 'pending', revision: 4, warnings: [], operations: [saved, row],
    } } });
  });
  await edit.press('Enter');
  const editor = page.locator('.ai-plan-operation-editor');
  const date = editor.getByRole('textbox', { name: '起始日期', exact: true });
  const time = editor.getByRole('textbox', { name: '提醒时间', exact: true });
  const guide = editor.getByRole('textbox', { name: '操作说明' });
  const save = button('保存这项');
  await expect(date).toHaveValue(recurring.recurrence.anchorDate);
  await expect(time).toHaveValue(recurring.recurrence.reminderTime);
  await expect(guide).toHaveValue(recurring.notes);
  for (const [input, invalid, valid] of [[date, '2033-02-30', anchorDate], [time, '26:91', reminderTime]] as const) {
    await input.fill(invalid);
    await save.press('Enter');
    await expect(input).toBeFocused();
    const feedback = editor.locator('.oui-field-error');
    await expect.soft(feedback).toHaveCount(1, { timeout: 1500 });
    await expect(input).toHaveAccessibleDescription(await feedback.first().innerText());
    expect(updates).toEqual([]);
    await input.fill(valid);
    await expect(feedback).toHaveCount(0);
  }
  await guide.fill(actionGuide);
  await save.press('Enter');
  await expect(editor).toHaveCount(0);
  expect(updates).toEqual([['PATCH', { expectedRevision: 3, title, anchorDate, reminderTime, actionGuide }]]);
  await edit.press('Enter');
  await expect(date).toHaveValue(anchorDate);
  await expect(time).toHaveValue(reminderTime);
  await expect(guide).toHaveValue(actionGuide);
  expect(writes).toEqual([]);
  expect(errors).toEqual([]);
});

test('a delayed plan save does not take focus back from the composer', async ({ page, context }) => {
  const { edit, button, writes, errors } = await show(page, context, 1440, 900);
  let complete!: () => void;
  const response = new Promise<void>(resolve => { complete = resolve; });
  const updates: string[] = [];
  await page.route(base + '/api/ai-chat/plans/p1/operations/0', async route => {
    updates.push(route.request().method());
    await response;
    return route.fulfill({ json: { success: true, plan: {
      id: 'p1', state: 'pending', revision: 4, warnings: [], operations: [{ ...op, title: '新标题' }, row],
    } } });
  });
  await edit.press('Enter');
  const field = page.getByRole('textbox', { name: '标题', exact: true });
  const composer = page.getByRole('textbox', { name: 'AI 助手输入框' });
  try {
    await field.fill('新标题');
    await button('保存这项').press('Enter');
    await expect.poll(() => updates).toEqual(['PATCH']);
    await composer.fill('继续记录');
    await expect(composer).toBeFocused();
  } finally { complete(); }
  await expect(button('编辑计划项 新标题')).toBeVisible();
  await expect(composer).toBeFocused({ timeout: 2500 });
  await expect(composer).toHaveValue('继续记录');
  expect(writes).toEqual([]);
  expect(errors).toEqual([]);
});

test.describe('a short conversation viewport', () => {
  test.use({ hasTouch: true });
  for (const [width, height] of [[568, 320], [667, 320], [844, 390], [1024, 430]]) {
    test('messages, a multi-line draft and shortcuts remain reachable at ' + width + 'x' + height, async ({ page, context }) => {
      const { edit, button, writes, errors } = await show(page, context, width, height, width === 844);
      const composer = page.getByRole('textbox', { name: 'AI 助手输入框' });
      const content = page.locator('.orbit-composer-content');
      const timeline = page.locator('[data-orbit-messages]');
      page.on('request', request => {
        if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/schedules') writes.push('schedule');
      });
      const draft = '先安排上午的行程。\n'.repeat(9);
      await composer.fill(draft);
      expect(await timeline.evaluate(el => el.clientHeight)).toBeGreaterThanOrEqual(60);
      expect(await content.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      await hitbox(edit);
      await edit.tap();
      await expect(page.getByRole('textbox', { name: '标题', exact: true })).toHaveValue(title);
      await button('取消编辑').tap();
      await expect(composer).toHaveValue(draft);
      await composer.fill('/schedule');
      const option = page.getByRole('option', { name: /记日程/ });
      await expect(option).toBeVisible({ timeout: 3000 });
      const group = page.getByRole('group', { name: '创建与记录' });
      await expect(group.getByText('创建与记录', { exact: true })).toBeInViewport({ ratio: 1, timeout: 2500 });
      await expect(option).toBeInViewport({ ratio: 1 });
      await hitbox(option);
      await diagnosticScreenshot(page, { path: test.info().outputPath('menu-' + width + '.png'), animations: 'disabled' });
      await option.tap();
      const dialog = page.getByRole('dialog', { name: '新增日程', exact: true });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole('textbox', { name: '标题' })).toBeFocused();
      await dialog.getByRole('button', { name: '取消', exact: true }).tap();
      await expect(dialog).toHaveCount(0);
      await expect(composer).toHaveValue('');
      await expect(option).toHaveCount(0);
      await expect(composer).toBeFocused();
      expect(writes).toEqual([]);
      expect(errors).toEqual([]);
    });
  }
});

test.describe('end of a short conversation', () => {
  test.use({ hasTouch: true, reducedMotion: 'reduce' });
  for (const [width, height] of [[568, 320], [667, 320], [844, 390], [1024, 430]]) {
    test('copy is fully reachable at the scroll limit ' + width + 'x' + height, async ({ page, context }) => {
      const { writes, errors } = await show(page, context, width, height, width === 667);
      const timeline = page.locator('[data-orbit-messages]');
      const copy = timeline.getByRole('button', { name: '复制回复', exact: true });
      // A moving viewport can momentarily expose the button before clipping it again at the end.
      await timeline.evaluate(el => el.scrollTo({ top: el.scrollHeight, behavior: 'instant' }));
      await expect.poll(() => timeline.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(1);
      await expect(copy).toBeInViewport({ ratio: 1 });
      const box = await copy.boundingBox();
      expect(box!.height).toBeGreaterThanOrEqual(44);
      expect(await copy.evaluate(el => {
        const { left, top, width, height } = el.getBoundingClientRect();
        return [1, height - 1].every(y => el.contains(document.elementFromPoint(left + width / 2, top + y)));
      })).toBe(true);
      await diagnosticScreenshot(page, { path: test.info().outputPath('footer-' + width + '.png'), animations: 'disabled' });
      expect(writes).toEqual([]);
      expect(errors).toEqual([]);
    });
  }
});
