import { expect, test, type Page } from '@playwright/test';
import { attention, base, homeItem, itemUrl, setup } from './home-schedule-fixture';
import { diagnosticScreenshot } from './visual-check';

const reminderUrl = base + '/api/orbit/schedules/album/reminder';
const rule = { enabled: true, minutes: 17, strong: true, linked: false, applicable: true };

async function reminderPanel(page: Page) {
  await homeItem(page, true);
  const detail = page.getByRole('dialog', { name: attention.title, exact: true });
  await expect(detail).toBeVisible();
  const panel = detail.getByRole('region', { name: '主动聊天提醒' });
  const custom = panel.getByRole('textbox', { name: '自定义提醒分钟数' });
  const strong = panel.getByRole('checkbox', { name: '设为 Android 强提醒' });
  return { detail, panel, custom, strong };
}

test('item reminders reject an incomplete rule and load only on reconnect', async ({ page, context }) => {
  await setup(context, page, 390, 'dark');
  let reads = 0, writes = 0;
  await page.route(itemUrl, route => route.fulfill({ json: { schedule: attention, expectedState: 'one' } }));
  await page.route(reminderUrl, route => {
    if (route.request().method() !== 'GET') { writes++; return route.abort(); }
    return route.fulfill({ json: reads++ ? rule : { ...rule, minutes: null } });
  });
  const { detail, panel, custom } = await reminderPanel(page);
  await expect(detail.getByRole('alert')).toContainText('提醒设置不完整');
  await expect(panel).toHaveCount(0);
  await expect(detail.getByRole('button', { name: '编辑' })).toBeEnabled();
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(custom).toHaveValue('17');
  await expect(detail.getByRole('alert')).toHaveCount(0);
  expect([reads, writes]).toEqual([2, 0]);
});

test('item reminders change strength only, retaining the series and an unsubmitted minute draft', async ({ page, context }) => {
  await setup(context, page, 320, 'dark');
  const writes: unknown[] = [];
  let reads = 0;
  await page.route(itemUrl, route => {
    const req = route.request();
    if (req.method() === 'GET') {
      reads++;
      return route.fulfill({ json: { schedule: attention, expectedState: 'one' } });
    }
    writes.push([req.method(), req.postDataJSON()]);
    return route.fulfill({ json: { schedule: attention } });
  });
  await page.route(reminderUrl, route => {
    if (route.request().method() !== 'GET') {
      writes.push('single');
      return route.fulfill({ json: { success: true } });
    }
    return route.fulfill({ json: { ...rule, strong: !writes.length } });
  });
  const { detail, panel, custom, strong } = await reminderPanel(page);
  const label = panel.getByText('设为 Android 强提醒', { exact: true });
  await expect(strong).toBeChecked();
  await expect(label).toBeVisible();
  await expect(panel).toContainText('多个提前时间');
  await page.evaluate(() => document.fonts.ready);
  await label.scrollIntoViewIfNeeded();
  await expect(label).toBeInViewport({ ratio: 1 });
  expect(await label.evaluate(el => el.closest('label')!.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
  expect(await detail.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await diagnosticScreenshot(page, { path: test.info().outputPath('item-strength-320.png'), animations: 'disabled' });
  await custom.fill('47');
  await label.click();
  await expect(panel).toContainText('提醒已保存');
  await expect(strong).not.toBeChecked();
  await expect(custom).toHaveValue('47');
  expect(writes).toEqual([['PATCH', { strong: false, expectedState: 'one' }]]);
  expect(reads).toBe(2);
});

test('item reminders verify uncertain minutes, retain the draft while offline and use the new revision when editing', async ({ context, page }) => {
  await setup(context, page);
  let reads = 0, ruleReads = 0;
  const writes: unknown[] = [];
  let resume!: () => void;
  const stalled = new Promise<void>(resolve => { resume = resolve; });
  const updated = { ...attention, reminders: ['42'] };
  await page.route(itemUrl, async route => {
    const request = route.request();
    if (request.method() === 'GET') {
      reads++;
      return route.fulfill({ json: { schedule: reads === 1 ? attention : updated, expectedState: 'r' + reads } });
    }
    const body = request.postDataJSON();
    writes.push([request.method(), body]);
    if (writes.length === 1) {
      await stalled;
      return route.fulfill({ status: 206, json: { schedule: updated } });
    }
    return route.fulfill({ json: { schedule: { ...updated, ...body } } });
  });
  await page.route(reminderUrl, route => {
    if (route.request().method() !== 'GET') {
      writes.push('single');
      return route.fulfill({ status: 206, json: { success: true } });
    }
    if (++ruleReads === 2) return route.fulfill({ status: 503, json: { error: '提醒读取稍后再试' } });
    return route.fulfill({ json: { ...rule, minutes: ruleReads === 1 ? 17 : 42 } });
  });
  const { detail, panel, custom } = await reminderPanel(page);
  const edit = detail.getByRole('button', { name: '编辑' });
  await custom.fill('42');
  try {
    await page.keyboard.down('Enter');
    await expect.poll(() => writes.length).toBe(1);
    await expect(edit).toBeDisabled();
    await expect(detail.getByRole('button', { name: '标记完成' })).toBeDisabled();
    await expect(detail.getByRole('button', { name: '删除', exact: true })).toBeDisabled();
    await expect(custom).toHaveAttribute('readonly', '');
  } finally {
    resume();
  }
  await expect(detail.getByRole('alert').filter({ hasText: '提醒读取稍后再试' })).toBeVisible();
  await expect(detail.getByRole('alert').filter({ hasText: '提醒读取稍后再试' })).toContainText('上次读取于');
  await expect(panel).not.toContainText('提醒已保存');
  await expect(custom).toHaveValue('42');
  await expect(custom).toHaveAttribute('readonly', '');
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(custom).toBeEditable();
  await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  await edit.click();
  const editor = page.getByRole('dialog', { name: '编辑日程', exact: true });
  await editor.getByLabel('日程标题').fill('新标题');
  await editor.getByRole('button', { name: '保存修改' }).click();
  await expect(editor).toHaveCount(0);
  expect([reads, ruleReads]).toEqual([2, 3]);
  expect(writes).toHaveLength(2);
  expect(writes[0]).toEqual(['PATCH', { expectedState: 'r1', reminder_enabled: true, reminders: ['42'] }]);
  expect(writes[1]).toMatchObject(['PATCH', { expectedState: 'r2', reminders: ['42'], title: '新标题' }]);
});

test('item reminders keep the latest detail locked after a conflict until its GET succeeds', async ({ context, page }) => {
  await setup(context, page, 430);
  let reads = 0;
  const writes: unknown[] = [];
  await page.route(itemUrl, route => {
    if (route.request().method() !== 'GET') {
      writes.push(route.request().postDataJSON());
      return route.fulfill({ status: 409, json: { error: '日程已变化' } });
    }
    if (++reads === 2) return route.abort();
    return route.fulfill({ json: { schedule: { ...attention, location: reads === 1 ? '客厅' : '餐厅' }, expectedState: 'r' + reads } });
  });
  await page.route(reminderUrl, route => route.fulfill({ json: rule }));
  const { detail, panel, custom } = await reminderPanel(page);
  await custom.fill('100');
  await custom.press('Enter');
  const retry = detail.getByRole('button', { name: '重试' });
  await expect(retry).toBeVisible();
  await expect(detail).toContainText('上次读取于');
  await expect(detail.getByRole('button', { name: '编辑' })).toBeDisabled();
  await expect(panel.getByRole('button', { name: '无需提醒' })).toBeDisabled();
  await expect(custom).toHaveValue('100');
  await retry.click();
  await expect(detail).toContainText('餐厅');
  await expect(detail.getByRole('button', { name: '编辑' })).toBeEnabled();
  await expect(custom).toBeEditable();
  await expect(custom).toHaveValue('100');
  await expect(panel).not.toContainText('提醒已保存');
  expect([reads, writes.length]).toEqual([3, 1]);
});

test('item reminders reject a partial all-day reply and do not infer success from the requested minutes', async ({ page, context }) => {
  await setup(context, page, 1440);
  const saves: unknown[] = [];
  let rules = 0;
  await page.route(itemUrl, route => route.fulfill({ json: { schedule: { ...attention, all_day: true, start_time: '2031-01-02',
    end_time: undefined, reminders: ['17'] }, expectedState: 'all' } }));
  await page.route(reminderUrl, route => {
    if (route.request().method() === 'GET') {
      rules++;
      return route.fulfill({ json: rule });
    }
    saves.push([route.request().method(), route.request().postDataJSON()]);
    return route.fulfill({ status: 202, json: { success: true } });
  });
  const { panel, custom } = await reminderPanel(page);
  await panel.getByRole('button', { name: '提前 1 小时' }).click();
  await expect(panel.getByRole('alert')).toContainText('当前提醒与选择不同');
  await expect(panel).not.toContainText('提醒已保存');
  await expect(custom).toHaveValue('17');
  expect(saves).toEqual([['PATCH', { enabled: true, minutes: 60 }]]);
  expect(rules).toBe(2);
});

test('all-day reminders edit the reminder time but do not offer an ineffective Android strength switch', async ({ page, context }) => {
  await setup(context, page, 390);
  const allDay = { ...attention, all_day: true, start_time: '2031-01-02T00:00:00', end_time: null, reminders: ['17'] };
  const changes: unknown[] = [];
  await page.route(itemUrl, route => {
    expect(route.request().method()).toBe('GET');
    return route.fulfill({ json: { schedule: allDay, expectedState: 'all-day' } });
  });
  await page.route(reminderUrl, route => {
    const request = route.request();
    if (request.method() === 'GET') return route.fulfill({ json: { ...rule, minutes: changes.length ? 60 : 17 } });
    changes.push([request.method(), request.postDataJSON()]);
    return route.fulfill({ json: { success: true } });
  });
  const { panel, custom, strong } = await reminderPanel(page);
  await expect(custom).toHaveValue('17');
  await expect(strong).toHaveCount(0);
  const hour = panel.getByRole('button', { name: '提前 1 小时' });
  await hour.press('Enter');
  await expect(hour).toHaveAttribute('aria-pressed', 'true');
  await expect(panel).toContainText('提醒已保存');
  expect(changes).toEqual([['PATCH', { enabled: true, minutes: 60 }]]);
});

test('item reminders compare the current custom time with a different local draft after a conflict', async ({ page, context }) => {
  await setup(context, page, 320, 'light');
  let reads = 0, rules = 0;
  const writes: unknown[] = [];
  await page.route(itemUrl, route => {
    const request = route.request();
    if (request.method() === 'GET') {
      const minutes = ++reads === 1 ? '17' : reads === 2 ? '41' : '28';
      return route.fulfill({ json: { schedule: { ...attention, reminders: [minutes] }, expectedState: 'detail' + reads } });
    }
    writes.push(request.postDataJSON());
    return writes.length === 1 ? route.fulfill({ status: 409, json: { error: '日程已变化' } })
      : route.fulfill({ json: { schedule: { ...attention, reminders: ['28'] } } });
  });
  await page.route(reminderUrl, route => {
    if (route.request().method() !== 'GET') { writes.push('single'); return route.abort(); }
    return route.fulfill({ json: { ...rule, minutes: ++rules === 1 ? 17 : rules === 2 ? 41 : 28 } });
  });
  const { panel, custom } = await reminderPanel(page);
  await custom.fill('28');
  await custom.press('Enter');
  await expect(panel.getByRole('alert')).toContainText('日程已变化');
  await expect(panel).toContainText('当前提前 41 分钟');
  await expect(custom).toHaveValue('28');
  await expect(custom).toBeEditable();
  await page.evaluate(() => document.fonts.ready);
  await panel.getByRole('alert').scrollIntoViewIfNeeded();
  await diagnosticScreenshot(page, { path: test.info().outputPath('item-conflict-320.png'), animations: 'disabled' });
  expect(writes).toEqual([{ reminders: ['28'], reminder_enabled: true, expectedState: 'detail1' }]);
  await custom.press('Enter');
  await expect(panel).toContainText('提醒已保存');
  await expect(panel).not.toContainText('当前提前 41 分钟');
  await expect(custom).toHaveAttribute('data-current', 'true');
  expect(writes[1]).toEqual({ reminders: ['28'], reminder_enabled: true, expectedState: 'detail2' });
  expect([reads, rules, writes.length]).toEqual([3, 3, 2]);
});

for (const source of ['detail', 'comparison', 'legacy']) {
  test(`reminder verification keeps the ${source} version requirement and all offsets through retries`, async ({ context, page }) => {
    await setup(context, page, 390);
    let reads = 0;
    const writes: unknown[] = [];
    const baseline = source === 'detail' ? 1 : 2;
    await page.route(itemUrl, route => {
      if (route.request().method() === 'GET') {
        const phase = ++reads - baseline;
        const schedule = phase === 2 ? { ...attention, reminders: undefined } : attention;
        const expectedState = source === 'legacy' || phase < 0 || phase === 1 ? undefined : 'v' + reads;
        return route.fulfill({ json: { schedule, expectedState } });
      }
      writes.push(route.request().postDataJSON());
      return route.fulfill({ status: 409, json: { error: '日程已变化' } });
    });
    await page.route(reminderUrl, route => route.fulfill({ json: rule }));
    const { detail, custom } = await reminderPanel(page);
    await custom.fill('102');
    await custom.press('Enter');
    const edit = detail.getByRole('button', { name: '编辑', exact: true });
    const retry = detail.getByRole('button', { name: '重试', exact: true });
    if (source !== 'legacy') {
      await expect(detail).toContainText('缺少日程版本');
      await expect(edit).toBeDisabled();
      await expect(custom).not.toBeEditable();
      await custom.press('Enter');
      expect(writes).toHaveLength(1);
      await retry.click();
    } else {
      await expect(detail).toContainText('日程已变化');
      await expect(edit).toBeEnabled();
      await custom.press('Enter');
    }
    await expect(detail).toContainText('日程未能刷新');
    await expect(edit).toBeDisabled();
    await expect(custom).not.toBeEditable();
    await expect(custom).toHaveValue('102');
    await retry.click();
    await expect(edit).toBeEnabled();
    await expect(custom).toBeEditable();
    await expect(custom).toHaveValue('102');
    const payload = { reminder_enabled: true, reminders: ['102'] };
    expect(writes).toEqual([source === 'legacy' ? payload : { ...payload, expectedState: 'v' + baseline }]);
    await custom.press('Enter');
    await expect.poll(() => writes.length).toBe(2);
    expect(writes[1]).toEqual(source === 'legacy' ? payload : { ...payload, expectedState: 'v' + (baseline + 3) });
  });
}
