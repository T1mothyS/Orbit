import { checkAlert } from './contrast';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { attention, base, homeItem, itemUrl, list, setup } from './home-schedule-fixture';
import { diagnosticScreenshot } from './visual-check';

const title = '本周整理相册';

async function manual(page: Page, inline: boolean) {
  await page.goto(base + (inline ? '/' : '/assistant'));
  const input = inline ? page.getByRole('textbox', { name: '询问 Orbit', exact: true })
    : page.getByRole('textbox', { name: 'AI 助手输入框' });
  await input.fill('/schedule');
  await page.getByRole('option', { name: /记日程/ }).click();
  await expect(input).toHaveValue(inline ? '/schedule ' : '');
  if (inline) await input.press('Enter');
  const editor = inline ? page.getByRole('article', { name: '新建日程', exact: true })
    : page.getByRole('dialog', { name: '新增日程', exact: true });
  await expect(editor).toBeVisible();
  if (inline) await expect(page.getByRole('dialog')).toHaveCount(0);
  await editor.getByRole('textbox', { name: '日程标题' }).fill(title);
  return editor;
}

for (const inline of [true, false]) {
  test(`a manual schedule from ${inline ? 'home' : 'conversation'} needs a matching receipt before claiming success`, async ({ context, page }) => {
    const width = inline ? 320 : 430;
    await setup(context, page, width, inline ? 'dark' : 'light');
    let writes = 0, reads = 0, requests = 0;
    let saved: Record<string, unknown>;
    await page.route('**/api/orbit/requests', route => {
      if (route.request().method() !== 'POST') return route.continue();
      requests++;
      return route.abort();
    });
    await page.route(list, route => {
      if (route.request().method() === 'POST') {
        writes++;
        saved = route.request().postDataJSON();
        return route.fulfill({ json: { schedule: { id: 'short', title: '其他事项', type: 'event' } } });
      }
      if (!writes) return route.continue();
      if (++reads === 1) return route.fulfill({ status: 206, json: { schedules: [] } });
      return route.fulfill({ json: { schedules: [{ ...saved, title, id: 'manual', location: '窗边', notes: '影集' }] } });
    });
    const editor = await manual(page, inline);
    const add = editor.getByRole('button', { name: '添加日程', exact: true });
    const verify = editor.getByRole('button', { name: '核对日程', exact: true });
    expect(writes).toBe(0);
    await add.click();
    await expect(verify).toBeVisible();
    await expect(editor.getByRole('textbox', { name: '日程标题' })).toBeDisabled();
    await expect(page.getByText('日程已创建', { exact: true })).toHaveCount(0);
    await expect(page.getByRole('status').filter({ hasText: '日程已创建' })).toHaveCount(0);
    await verify.click();
    await expect(editor.getByRole('alert')).toContainText('暂时无法核对');
    await expect(add).toHaveCount(0);
    await verify.click();
    await expect(editor.getByRole('region', { name: '核对已保存的日程' })).toContainText('窗边');
    await expect(editor).toContainText('影集');
    const confirm = editor.getByRole('button', { name: inline ? '确认已保存' : '已保存，关闭' });
    await confirm.scrollIntoViewIfNeeded();
    await expect(confirm).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await diagnosticScreenshot(page, { path: test.info().outputPath(`manual-check-${width}.png`), animations: 'disabled' });
    await confirm.click();
    await expect(editor).toHaveCount(0);
    if (inline) await expect(page.getByText('日程已核对', { exact: true })).toBeVisible();
    expect([writes, reads, requests]).toEqual([1, 2, 0]);
    expect(saved!).toMatchObject({ title, type: 'event', all_day: false, calendar_id: 'personal' });
    if (inline) expect(saved!).not.toHaveProperty('reminders');
    else expect(saved!).toMatchObject({ reminders: ['15'], reminder_enabled: true, strong: true });
  });
}

test('the inline form locks its draft until checked and accepts a new explicit submission', async ({ page, context }) => {
  await setup(context, page);
  const bodies: Record<string, unknown>[] = [];
  let finish!: () => void;
  const delayed = new Promise<void>(resolve => { finish = resolve; });
  await page.route(list, async route => {
    if (route.request().method() !== 'POST') return route.fulfill({ json: { schedules: [] } });
    const fields = route.request().postDataJSON();
    bodies.push(fields);
    if (bodies.length === 1) { await delayed; return route.abort(); }
    return route.fulfill({ json: { schedule: { ...fields, id: 'new', is_completed: false, reminders: ['15'] } } });
  });
  const editor = await manual(page, true);
  const field = editor.getByRole('textbox', { name: '日程标题' });
  const submit = editor.getByRole('button', { name: '添加日程', exact: true });
  try {
    await submit.click();
    await expect.poll(() => bodies.length).toBe(1);
    await expect(field).toBeDisabled();
  } finally { finish(); }
  const verify = editor.getByRole('button', { name: '核对日程' });
  await expect(verify).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await verify.click();
  await expect(field).toBeEnabled();
  await expect(field).toHaveValue(title);
  expect(bodies).toHaveLength(1);
  await field.fill(title + '和笔记');
  await submit.click();
  await expect(page.getByText('日程已创建', { exact: true })).toBeVisible();
  expect(bodies.map(item => item.title)).toEqual([title, title + '和笔记']);
});

test('the inline schedule returns to the same draft after rejecting a similar item', async ({ context, page }) => {
  await setup(context, page, 390);
  const writes: Record<string, unknown>[] = [];
  await page.route(list, route => {
    if (route.request().method() === 'POST') {
      writes.push(route.request().postDataJSON());
      return writes.length === 1
        ? route.fulfill({ status: 422, json: { error: '请核对结束时间' } })
        : route.fulfill({ status: 202, json: { success: true } });
    }
    return route.fulfill({ json: { schedules: writes.length < 2 ? []
      : [{ ...writes[1], title: '同一时间的旧安排', id: 'other' }] } });
  });
  const editor = await manual(page, true);
  const field = editor.getByRole('textbox', { name: '日程标题' });
  const end = editor.getByRole('textbox', { name: '结束时间', exact: true });
  await end.fill('13:15');
  await field.press('Enter');
  await expect(editor.getByRole('alert')).toContainText('请核对结束时间');
  await expect(field).toBeEnabled();
  await expect(end).toHaveValue('13:15');
  await end.fill('13:25');
  await field.press('Enter');
  await editor.getByRole('button', { name: '核对日程' }).click();
  await expect(editor.getByRole('region', { name: '核对已保存的日程' })).toContainText('同一时间的旧安排');
  await editor.getByRole('button', { name: '都不是本次新增' }).focus();
  await page.keyboard.down('Enter');
  await expect(field).toBeFocused();
  await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  await expect(field).toBeFocused();
  await expect(field).toHaveValue(title);
  await expect(end).toHaveValue('13:25');
  await expect(editor.getByRole('region', { name: '核对已保存的日程' })).toHaveCount(0);
  expect(writes.map(item => String(item.end_time).slice(11))).toEqual(['13:15:00', '13:25:00']);
});

for (const inline of [true, false]) {
  test(`a second click on a fast empty check does not submit from ${inline ? 'home' : 'conversation'}`, async ({ context, page }) => {
    await setup(context, page);
    let writes = 0;
    await page.route(list, route => {
      if (route.request().method() === 'POST') {
        writes++;
        return route.fulfill({ status: 202, json: { success: true } });
      }
      return route.fulfill({ json: { schedules: [] } });
    });
    const editor = await manual(page, inline);
    const add = editor.getByRole('button', { name: '添加日程', exact: true });
    await add.click();
    const check = editor.getByRole('button', { name: '核对日程', exact: true });
    await check.scrollIntoViewIfNeeded();
    const box = (await check.boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(add).toBeEnabled();
    await page.mouse.down({ clickCount: 2 });
    await page.mouse.up({ clickCount: 2 });
    await expect(editor.getByRole('alert')).toContainText('未查到相同标题');
    await expect(add).toBeEnabled();
    expect(writes).toBe(1);
    await add.click();
    await expect(check).toBeVisible();
    expect(writes).toBe(2);
  });
}

test('a home detail checks the requested item and never offers actions on a partial snapshot', async ({ page, context }) => {
  await setup(context, page, 320, 'dark');
  let reads = 0, writes = 0;
  await page.route(itemUrl, route => {
    if (route.request().method() !== 'GET') { writes++; return route.abort(); }
    const { calendar_id, all_day, is_completed, ...incomplete } = attention;
    return route.fulfill({ json: {
      schedule: [ { ...attention, id: 'different', title: '其他日程' }, incomplete, attention ][reads++],
      expectedState: 'one',
    } });
  });
  const { trigger } = await homeItem(page);
  const opening = page.getByRole('dialog', { name: '打开事项' });
  const retry = opening.getByRole('button', { name: '重试' });
  await expect(opening.getByRole('alert')).toContainText('所选事项不符');
  await expect(page.getByRole('dialog', { name: '其他日程' })).toHaveCount(0);
  await retry.click();
  await expect(opening.getByRole('alert')).toContainText('日程内容不完整');
  await expect(opening.getByRole('button', { name: '编辑' })).toHaveCount(0);
  await retry.click();
  const detail = page.getByRole('dialog', { name: attention.title });
  await expect(detail).toBeVisible();
  const close = detail.getByRole('button', { name: '关闭' + attention.title, exact: true });
  await expect(close).toBeFocused();
  await close.click();
  await expect(trigger).toBeFocused();
  expect([reads, writes]).toEqual([3, 0]);
});

test('home keeps PATCH, resolves conflicting fields and refreshes the attention list once', async ({ context, page }) => {
  await setup(context, page, 390);
  const bodies: Record<string, unknown>[] = [];
  let reads = 0;
  const latest = { ...attention, title: '冲印照片', location: '照相馆' };
  await page.route(itemUrl, route => {
    if (route.request().method() === 'GET') {
      reads++;
      return route.fulfill({ json: reads === 1
        ? { schedule: attention, expectedState: 'first' } : { schedule: latest, expectedState: 'next' } });
    }
    if (route.request().method() !== 'PATCH') return route.abort();
    const fields = route.request().postDataJSON();
    bodies.push(fields);
    if (bodies.length === 1) return route.fulfill({ status: 409, json: { error: '事项已发生变化' } });
    return route.fulfill({ json: { schedule: { ...latest, ...fields } } });
  });
  const home = await homeItem(page);
  await page.getByRole('dialog', { name: attention.title }).getByRole('button', { name: '编辑' }).click();
  const editor = page.getByRole('dialog', { name: '编辑日程' });
  const field = editor.getByLabel('日程标题', { exact: true });
  const save = editor.getByRole('button', { name: '保存修改' });
  const newTitle = '核对照片尺寸';
  await field.fill(newTitle);
  await save.click();
  await editor.getByRole('button', { name: '对照最新内容' }).click({ timeout: 6000 });
  const accept = editor.getByRole('button', { name: '更新草稿' });
  await expect(accept).toBeDisabled();
  await editor.getByRole('button', { name: '保留我的标题' }).click();
  await accept.click();
  await expect(field).toHaveValue(newTitle);
  await expect(editor.getByPlaceholder('添加地点')).toHaveValue(latest.location);
  expect(bodies).toHaveLength(1);
  const before = home.reads();
  await save.click();
  await expect(editor).toHaveCount(0);
  await expect.poll(home.reads).toBe(before + 1);
  await expect(home.trigger).toBeFocused();
  expect(home.reads()).toBe(before + 1);
  expect(reads).toBe(2);
  expect(bodies.map(body => body.expectedState)).toEqual(['first', 'next']);
  expect(bodies[1]).toMatchObject({ title: newTitle, location: latest.location, start_time: attention.start_time,
    end_time: attention.end_time, reminders: attention.reminders });
});

test('a home edit with a truncated reply checks the same ID once before confirming success', async ({ context, page }) => {
  await setup(context, page, 430);
  let current = { ...attention }, reads = 0, patches = 0;
  await page.route(itemUrl, route => {
    if (route.request().method() === 'GET') {
      reads++;
      return route.fulfill({ json: { schedule: current, expectedState: 'state-' + reads } });
    }
    if (route.request().method() !== 'PATCH') return route.abort();
    patches++;
    current = { ...current, ...route.request().postDataJSON() };
    return route.fulfill({ json: { schedule: { id: attention.id } } });
  });
  await homeItem(page);
  await page.getByRole('dialog', { name: attention.title }).getByRole('button', { name: '编辑' }).click();
  const editor = page.getByRole('dialog', { name: '编辑日程' });
  await editor.getByLabel('日程标题').fill('打印家庭相册');
  await editor.getByRole('button', { name: '保存修改' }).click();
  const verify = editor.getByRole('button', { name: '核对日程' });
  await expect(verify).toBeVisible();
  await expect(editor.getByLabel('日程标题')).toBeDisabled();
  await expect(editor.getByLabel('日程标题')).toHaveValue('打印家庭相册');
  await verify.click();
  await editor.getByRole('button', { name: '已保存，关闭' }).click();
  await expect(editor).toHaveCount(0);
  expect([reads, patches]).toEqual([2, 1]);
});

test('a home edit requires a returned reminder list before confirming an opt-out', async ({ page, context }) => {
  await setup(context, page, 390);
  let reads = 0;
  const patches: unknown[] = [];
  const missing = { ...attention, reminders: undefined };
  await page.route(itemUrl, route => {
    if (route.request().method() === 'GET') {
      reads++;
      return route.fulfill({ json: { expectedState: String(reads),
        schedule: reads === 1 ? attention : reads === 2 ? missing : { ...attention, reminders: [] } } });
    }
    if (route.request().method() !== 'PATCH') return route.abort();
    patches.push(route.request().postDataJSON());
    return route.fulfill({ json: { schedule: missing } });
  });
  await homeItem(page);
  await page.getByRole('dialog', { name: attention.title }).getByRole('button', { name: '编辑' }).click();
  const editor = page.getByRole('dialog', { name: '编辑日程' });
  const off = editor.getByRole('radio', { name: '不提醒', exact: true });
  await off.press('Space');
  await expect(off).toBeChecked();
  await editor.getByRole('button', { name: '保存修改' }).click();
  const check = editor.getByRole('button', { name: '核对日程' });
  await expect(check).toBeVisible();
  expect(patches).toMatchObject([{ reminders: [], reminder_enabled: false, expectedState: '1' }]);
  await check.click();
  await expect(editor.getByRole('alert')).toContainText('日程内容不完整');
  await expect(editor.getByRole('button', { name: '已保存，关闭' })).toHaveCount(0);
  await expect(editor.getByLabel('日程标题')).toBeDisabled();
  await check.click();
  await editor.getByRole('button', { name: '已保存，关闭' }).click();
  await expect(editor).toHaveCount(0);
  expect([patches.length, reads]).toEqual([1, 3]);
});

async function cycleCard(context: BrowserContext, page: Page, width = 390, theme = 'dark') {
  await setup(context, page, width, theme);
  const id = 'reminder-cycle:camera';
  const url = list + '/' + encodeURIComponent(id);
  const cycle = { ...attention, id, title: '更新相册索引', type: 'todo', description: '本期安排',
    start_time: '2031-01-02T00:00:00', all_day: true, is_repeated: true, repeat_rule: 'reminder-linked',
    reminders: [], end_time: undefined, location: undefined };
  const edits: unknown[] = [];
  const item = {
    id: 'reminder:album', type: 'reminder', sourceType: 'reminder', sourceId: 'album', instanceId: 'camera',
    title: cycle.title, startTime: '2031-01-02T09:00:00', endTime: null, dueDate: '2031-01-03', allDay: false, completed: false,
    current: { available: true, completed: false, editable: true, scheduleId: id, href: '/reminders' },
  };
  const dailyAction = { date: '2031-01-02', schemaVersion: 1, capturedAt: '2031-01-01T23:00:00Z', timezone: 'Asia/Shanghai',
    weather: { state: 'unavailable' }, items: [item] };
  await page.route('**/api/ai-schedule/history?*', route => route.fulfill({ json: {
    messages: [{ id: 'daily-card', role: 'assistant', type: 'text', text: '本期提醒', timestamp: '2031-01-02T07:00:00',
      orbitMeta: { origin: 'notification', dailyAction } }], requests: [], nextBefore: null,
  } }));
  await page.route(base + '/api/orbit/schedules/' + encodeURIComponent(id) + '/reminder', route =>
    route.fulfill({ json: { linked: true, applicable: false, enabled: true, minutes: 0, strong: true } }));
  async function open(onOpening?: () => Promise<void>) {
    await page.goto(base + '/assistant');
    await page.getByRole('region', { name: '今日行动提醒' }).getByRole('button', { name: new RegExp('^' + cycle.title) }).click();
    await onOpening?.();
    const editor = page.getByRole('dialog', { name: '本周期安排日期' });
    await expect(editor).toBeVisible();
    await expect(editor.getByRole('textbox', { name: '日程标题' })).toHaveCount(0);
    const date = editor.getByRole('textbox', { name: '本周期安排日期', exact: true });
    return { editor, date };
  }
  return { url, cycle, edits, open };
}

test('the conversation card still edits only this cycle date and sends the exact version', async ({ context, page }) => {
  const { url, cycle, edits, open } = await cycleCard(context, page);
  await page.route(url + '**', route => {
    const request = route.request();
    if (request.method() === 'GET' && request.url() === url) {
      return route.fulfill({ json: { schedule: cycle, expectedState: 'instance-a' } });
    }
    edits.push([request.method(), request.url(), request.postDataJSON()]);
    return route.fulfill({ json: { schedule: { ...cycle, start_time: '2031-01-04T00:00:00' } } });
  });
  const { editor, date } = await open();
  await expect(date).toHaveValue('2031-01-02');
  await date.fill('2031-01-04');
  await date.press('Tab');
  expect(edits).toHaveLength(0);
  await editor.getByRole('button', { name: '保存安排日期' }).click();
  await expect(editor).toHaveCount(0);
  expect(edits).toEqual([['PATCH', url + '/planned-date', { date: '2031-01-04', expectedState: 'instance-a' }]]);
});

test('editing after a partial detail requires confirmed reminder offsets and retains the version requirement', async ({ context, page }) => {
  await setup(context, page, 320, 'dark');
  let reads = 0;
  const writes: unknown[] = [];
  await page.route(itemUrl, route => {
    if (route.request().method() === 'GET') {
      reads++;
      return route.fulfill({ json: {
        schedule: reads === 1 ? { ...attention, reminders: undefined } : attention,
        expectedState: reads === 2 ? undefined : 'item-' + reads,
      } });
    }
    const fields = route.request().postDataJSON();
    writes.push([route.request().method(), fields]);
    return route.fulfill({ json: { schedule: { ...attention, ...fields } } });
  });
  await homeItem(page);
  const detail = page.getByRole('dialog', { name: attention.title, exact: true });
  await expect(detail).toBeVisible();
  await detail.getByRole('button', { name: '编辑' }).click();
  const loading = page.getByRole('dialog', { name: '编辑前核对日程' });
  await expect(loading.getByRole('alert')).toContainText('缺少日程版本');
  await expect(page.getByRole('button', { name: '保存修改' })).toHaveCount(0);
  expect(writes).toEqual([]);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  const editor = page.getByRole('dialog', { name: '编辑日程', exact: true });
  await expect(editor).toContainText('当前提醒：提前 17 分钟');
  const field = editor.getByLabel('日程标题', { exact: true });
  await expect(field).toBeFocused();
  await field.fill('保留多次提醒');
  await editor.getByRole('button', { name: '保存修改' }).click();
  await expect(editor).toHaveCount(0);
  expect(reads).toBe(3);
  expect(writes).toMatchObject([['PATCH', { title: '保留多次提醒', reminders: attention.reminders, expectedState: 'item-3' }]]);
});

test('home completes the state it displayed, then reads a lost result without sending another transition', async ({ page, context }) => {
  await setup(context, page, 320, 'dark');
  let reads = 0;
  const goals: unknown[] = [];
  await page.route(itemUrl, route => {
    reads++;
    if (reads === 2) return route.fulfill({ status: 503, json: { error: '日程服务暂时不可用' } });
    return route.fulfill({ json: { schedule: { ...attention, is_completed: reads > 1 }, expectedState: 'revision-' + reads } });
  });
  await page.route(itemUrl + '/toggle', route => {
    goals.push(route.request().postDataJSON());
    return route.fulfill({ json: { schedule: { ...attention, id: 'other', is_completed: true } } });
  });
  await homeItem(page);
  const detail = page.getByRole('dialog', { name: attention.title });
  const complete = detail.getByRole('button', { name: '标记完成' });
  await expect(complete).toHaveAttribute('aria-pressed', 'false');
  await complete.click();
  await expect.poll(() => reads).toBe(2);
  await expect(detail.getByRole('alert')).toContainText('日程服务暂时不可用');
  await expect(complete).toBeDisabled();
  await expect(detail.getByRole('button', { name: '编辑' })).toBeDisabled();
  await expect(detail.getByRole('button', { name: '删除', exact: true })).toBeDisabled();
  const retry = detail.getByRole('button', { name: '重试' });
  await retry.scrollIntoViewIfNeeded();
  await expect(retry).toBeInViewport({ ratio: 1 });
  await retry.click();
  await expect(detail.getByRole('button', { name: '标记未完成' })).toBeEnabled();
  await expect(detail).toContainText('已完成');
  expect(reads).toBe(3);
  expect(goals).toEqual([{ completed: true }]);
});

test('a lost home deletion closes its old confirmation and shows the renamed schedule before any retry', async ({ page, context }) => {
  await setup(context, page);
  let reads = 0, deletes = 0;
  const current = '冲印新相片';
  await page.route(itemUrl, route => {
    if (route.request().method() === 'DELETE') {
      deletes++;
      return route.abort();
    }
    reads++;
    return route.fulfill({ json: { schedule: reads === 1 ? attention : { ...attention, title: current }, expectedState: 'x' + reads } });
  });
  await homeItem(page);
  const detail = page.getByRole('dialog', { name: attention.title });
  await detail.getByRole('button', { name: '删除', exact: true }).click();
  const confirm = page.getByRole('button', { name: '删除日程', exact: true });
  await expect(confirm).toBeVisible();
  expect(deletes).toBe(0);
  await confirm.click();
  await expect(confirm).toHaveCount(0);
  const changed = page.getByRole('dialog', { name: current });
  await expect(changed).toBeVisible();
  await changed.getByRole('button', { name: '删除', exact: true }).click();
  await expect(page.getByText('「' + current + '」删除后无法撤销。', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(confirm).toHaveCount(0);
  await expect(changed.getByRole('button', { name: '删除', exact: true })).toBeFocused();
  expect([reads, deletes]).toEqual([2, 1]);
});

test('a definite refusal in home detail does not reload or close the selected item', async ({ context, page }) => {
  await setup(context, page);
  let reads = 0;
  await page.route(itemUrl, route => {
    reads++;
    return route.fulfill({ json: { schedule: { ...attention, is_completed: true }, expectedState: 'one' } });
  });
  const goals: unknown[] = [];
  await page.route(itemUrl + '/toggle', route => {
    goals.push(route.request().postDataJSON());
    return route.fulfill({ status: 400, json: { error: '暂时不能恢复' } });
  });
  await homeItem(page);
  const detail = page.getByRole('dialog', { name: attention.title });
  const action = detail.getByRole('button', { name: '标记未完成' });
  await expect(action).toHaveAttribute('aria-pressed', 'true');
  await action.press('Enter');
  await expect(detail.getByRole('alert')).toContainText('暂时不能恢复');
  await expect(action).toBeEnabled();
  expect(goals).toEqual([{ completed: false }]);
  expect(reads).toBe(1);
});

test('a fast home recheck cannot turn the second click into the opposite transition', async ({ context, page }) => {
  await setup(context, page, 1440);
  let reads = 0;
  const writes: unknown[] = [];
  await page.route(itemUrl, route => {
    reads++;
    return route.fulfill({ json: { schedule: { ...attention, is_completed: reads > 1 }, expectedState: 'r' + reads } });
  });
  await page.route(itemUrl + '/toggle', route => {
    writes.push(route.request().postDataJSON());
    if (writes.length === 1) return route.fulfill({ status: 202, json: { success: true } });
    return route.fulfill({ json: { schedule: attention } });
  });
  const { trigger } = await homeItem(page);
  const detail = page.getByRole('dialog', { name: attention.title });
  await detail.getByRole('button', { name: '标记完成' }).click();
  const reopen = detail.getByRole('button', { name: '标记未完成' });
  await expect(reopen).toBeEnabled();
  await expect(detail).toContainText('已重新读取日程');
  // A re-read can complete between the two native click events. Exercise
  // the second press on the same control even when the panel has moved.
  const box = (await reopen.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down({ clickCount: 2 });
  await page.mouse.up({ clickCount: 2 });
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  expect(writes).toEqual([{ completed: true }]);
  await expect(reopen).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(detail).toHaveCount(0);
  await expect(trigger).toBeFocused();
  expect(writes).toEqual([{ completed: true }, { completed: false }]);
  expect(reads).toBe(2);
});

test('the cycle date editor needs a version even after a reconnect', async ({ context, page }) => {
  const { url, cycle, edits, open } = await cycleCard(context, page);
  let reads = 0;
  await page.route(url + '**', route => {
    if (route.request().method() !== 'GET') { edits.push(route.request().method()); return route.abort(); }
    return route.fulfill({ json: { schedule: cycle, expectedState: ++reads === 1 ? undefined : 'valid' } });
  });
  const { date } = await open(async () => {
    const initial = page.getByRole('dialog', { name: '打开事项' });
    await expect(initial.getByRole('alert')).toContainText('安排日期');
    await expect(page.getByRole('button', { name: '保存安排日期' })).toHaveCount(0);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
  });
  await expect(date).toHaveValue('2031-01-02');
  expect([reads, edits.length]).toEqual([2, 0]);
});

for (const [width, theme] of [[320, 'dark'], [390, 'light']] as const) {
  test(`the cycle date editor compares a conflict without overwriting a draft or retrying automatically, ${theme}`, async ({ context, page }) => {
    const { url, cycle, edits, open } = await cycleCard(context, page, width, theme);
    let reads = 0;
    await page.route(url + '**', route => {
      const request = route.request();
      if (request.method() === 'GET') {
        const first = ++reads === 1;
        return route.fulfill({ json: { schedule: first ? cycle : { ...cycle, start_time: '2031-01-03T00:00:00' },
          expectedState: first ? 'old' : 'latest' } });
      }
      edits.push([request.method(), request.url(), request.postDataJSON()]);
      return edits.length === 1 ? route.fulfill({ status: 409, json: { error: '事项已发生变化' } })
        : route.fulfill({ json: { schedule: { ...cycle, start_time: '2031-01-07T00:00:00' } } });
    });
    const { editor, date } = await open();
    const save = editor.getByRole('button', { name: '保存安排日期' });
    await date.fill('2031-01-07');
    await save.click();
    const alert = editor.getByRole('alert');
    await expect(alert).toContainText('未保存');
    await expect(alert).toContainText('2031-01-03');
    await expect(alert.locator('time')).toHaveAttribute('datetime', '2031-01-03');
    expect(await alert.locator('time').evaluate(node => node.getClientRects().length)).toBe(1);
    await expect(alert).toBeFocused();
    await expect(date).toHaveValue('2031-01-07');
    await expect(save).toBeEnabled();
    expect(edits).toHaveLength(1);
    await page.evaluate(() => document.fonts.ready);
    await diagnosticScreenshot(page, { path: test.info().outputPath(`planned-date-${width}.png`), animations: 'disabled' });
    expect(await editor.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    const restore = editor.getByRole('button', { name: '恢复按到期日安排' });
    const close = editor.getByRole('button', { name: '关闭', exact: true });
    const link = editor.getByRole('link', { name: '编辑周期规则或登记完成' });
    for (const control of [save, restore, close, link]) {
      const box = await control.boundingBox();
      expect.soft(box!.height, await control.innerText()).toBeGreaterThanOrEqual(44);
      expect.soft(box!.width).toBeGreaterThanOrEqual(44);
    }
    const a = (await save.boundingBox())!, b = (await restore.boundingBox())!;
    expect.soft(Math.max(b.x - a.x - a.width, b.y - a.y - a.height)).toBeGreaterThan(0);
    expect.soft(await date.evaluate(el => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
    await checkAlert(alert, 'cycle date ' + theme);
    await save.press('Enter');
    await expect(editor).toHaveCount(0);
    expect(edits).toEqual(['old', 'latest'].map(expectedState =>
      ['PATCH', url + '/planned-date', { date: '2031-01-07', expectedState }]));
    expect(reads).toBe(2);
  });
}

for (const restore of [true, false]) {
  test(`the cycle date editor verifies a ${restore ? 'wrong due-date item' : 'partial receipt'} before acting again`, async ({ page, context }) => {
    const { url, cycle, edits, open } = await cycleCard(context, page, 430);
    const day = restore ? '2031-01-03' : '2031-01-07';
    const updated = { ...cycle, start_time: day + 'T00:00:00' };
    let reads = 0;
    await page.route(url + '**', route => {
      const request = route.request();
      if (request.method() === 'GET') {
        reads++;
        if (reads === 2) return route.fulfill({ status: 503, json: { error: '等待核对' } });
        return route.fulfill({ json: { schedule: reads === 1 ? cycle : updated, expectedState: 'v' + reads } });
      }
      edits.push([request.method(), request.url(), request.postDataJSON()]);
      return restore ? route.fulfill({ json: { schedule: { ...updated, id: 'reminder-cycle:different' } } })
        : route.fulfill({ status: 206, json: { schedule: updated } });
    });
    const { editor, date } = await open();
    const save = editor.getByRole('button', { name: '保存安排日期' });
    const due = editor.getByRole('button', { name: '恢复按到期日安排' });
    if (!restore) await date.fill(day);
    await (restore ? due : save).click();
    await expect(editor.getByRole('alert')).toContainText('等待核对');
    await expect(save).toBeDisabled();
    await expect(due).toBeDisabled();
    await expect(date).toBeDisabled();
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(editor.getByRole('alert')).toContainText('请核对');
    await expect(editor.getByRole('alert')).toContainText(day);
    await expect(editor.getByRole('alert')).toBeFocused();
    await expect(date).toHaveValue(day);
    await expect(save).toBeEnabled();
    await page.keyboard.press('Escape');
    await expect(editor).toHaveCount(0);
    expect(reads).toBe(3);
    expect(edits).toEqual([['PATCH', url + '/planned-date', { date: restore ? null : day, expectedState: 'v1' }]]);
  });
}

test('the cycle date editor protects the current draft on rule navigation', async ({ page, context }) => {
  const { url, cycle, edits, open } = await cycleCard(context, page);
  await page.route(url + '**', route => {
    if (route.request().method() !== 'GET') { edits.push(route.request().method()); return route.abort(); }
    return route.fulfill({ json: { schedule: cycle, expectedState: 'current' } });
  });
  const { editor, date } = await open();
  const link = editor.getByRole('link', { name: '编辑周期规则或登记完成' });
  await date.fill('2031-01-07');
  const origin = page.url();
  expect(new URL(origin).pathname).toBe('/assistant');
  await link.press('Enter');
  const confirm = page.getByRole('dialog', { name: '放弃未保存的修改？', exact: true });
  await expect(confirm).toBeVisible();
  await expect(page).toHaveURL(origin);
  await confirm.getByRole('button', { name: '取消' }).press('Enter');
  await expect(confirm).toHaveCount(0);
  await expect(link).toBeFocused();
  await expect(page).toHaveURL(origin);
  await expect(date).toHaveValue('2031-01-07');
  await link.click();
  await confirm.getByRole('button', { name: '放弃修改' }).press('Enter');
  await expect(page).toHaveURL(base + '/reminders');
  await expect(editor).toHaveCount(0);
  expect(edits).toEqual([]);
});

test('the cycle date editor cannot submit from a closing dialog and returns to its card', async ({ context, page }) => {
  const { url, cycle, edits, open } = await cycleCard(context, page);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.route(url + '**', route => {
    if (route.request().method() !== 'GET') { edits.push(route.request().method()); return route.abort(); }
    return route.fulfill({ json: { schedule: cycle, expectedState: 'current' } });
  });
  const { editor } = await open();
  const card = page.getByRole('region', { name: '今日行动提醒' })
    .getByRole('button', { name: new RegExp('^' + cycle.title) });
  const reset = editor.getByRole('button', { name: '恢复按到期日安排' });
  await reset.focus();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Enter');
  await expect(editor).toHaveCount(0);
  expect(edits).toEqual([]);
  await expect(card).toBeFocused();
});

test('the cycle date editor keeps the draft visible if the current item was already completed', async ({ context, page }) => {
  const { url, cycle, edits, open } = await cycleCard(context, page);
  let reads = 0;
  await page.route(url + '**', route => {
    const request = route.request();
    if (request.method() === 'GET') {
      reads++;
      return route.fulfill({ json: { schedule: { ...cycle, is_completed: reads > 1 }, expectedState: 'current' + reads } });
    }
    edits.push(request.postDataJSON());
    return route.fulfill({ status: 409, json: { error: '事项已发生变化' } });
  });
  const { date, editor } = await open();
  await date.fill('2031-01-07');
  const save = editor.getByRole('button', { name: '保存安排日期' });
  await save.click();
  await expect(editor.getByRole('alert')).toContainText('已完成');
  await expect(date).toHaveValue('2031-01-07');
  await expect(date).toBeDisabled();
  await expect(save).toBeDisabled();
  await expect(editor.getByRole('button', { name: '恢复按到期日安排' })).toBeDisabled();
  await page.keyboard.press('Escape');
  const confirm = page.getByRole('dialog', { name: '放弃未保存的修改？', exact: true });
  await confirm.getByRole('button', { name: '放弃修改' }).click();
  await expect(editor).toHaveCount(0);
  expect(edits).toEqual([{ date: '2031-01-07', expectedState: 'current1' }]);
  expect(reads).toBe(2);
});

test('a confirmed cycle edit can retry the timeline without losing the save or rejecting the page task', async ({ context, page }) => {
  const { url, cycle, edits, open } = await cycleCard(context, page);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.name));
  let saved = false, recover = false;
  await page.route('**/api/ai-schedule/history?*', route => saved && !recover
    ? route.fulfill({ status: 503, json: { error: '暂时无法同步记录' } }) : route.fallback());
  await page.route(url + '**', route => {
    const request = route.request();
    if (request.method() === 'GET' && request.url() === url) {
      return route.fulfill({ json: { schedule: cycle, expectedState: 'instance-a' } });
    }
    saved = true;
    edits.push([request.method(), request.url(), request.postDataJSON()]);
    return route.fulfill({ json: { schedule: { ...cycle, start_time: '2031-01-04T00:00:00' } } });
  });
  const { editor, date } = await open();
  await page.evaluate(() => {
    document.body.dataset.changes = '0';
    window.addEventListener('orbit:data-change', () => {
      document.body.dataset.changes = String(Number(document.body.dataset.changes) + 1);
    });
  });
  await date.fill('2031-01-04');
  await date.press('Tab');
  expect(edits).toEqual([]);
  await editor.getByRole('button', { name: '保存安排日期' }).click();
  await expect(editor).toHaveCount(0);
  const retry = page.getByRole('button', { name: '重试对话内容' });
  await expect(retry).toBeVisible();
  recover = true;
  await retry.click();
  await expect(retry).toHaveCount(0);
  await expect(page.locator('body')).toHaveAttribute('data-changes', '1');
  expect(errors).toEqual([]);
  expect(edits).toEqual([['PATCH', url + '/planned-date', { date: '2031-01-04', expectedState: 'instance-a' }]]);
});
