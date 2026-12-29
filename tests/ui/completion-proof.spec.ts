import { createHash } from 'node:crypto';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { fixtureToken } from './auth-fixture';
import { diagnosticScreenshot } from './visual-check';

const base = 'http://127.0.0.1:4187';
const endpoint = '/api/cycle-reminders';
const task = {
  id: 'card', name: '周期证明核对', enabled: true, type: 'credit_card', revision: 'a'.repeat(64), timezone: 'Asia/Shanghai',
  config: { statementDay: 1, paymentDay: 10, paymentMonthOffset: 1, reminderTime: '10:00', reminderOffsets: [0], priority: 'medium' },
  currentCycle: { id: 'current', taskId: 'card', status: 'pending', dueDate: '2032-02-10' },
};
const receipt = {
  id: 'confirmed', sourceType: 'reminder', sourceId: task.id, instanceId: task.currentCycle.id,
  completedAt: '2032-02-09T04:00:00.000Z', note: null, billDate: null, amountCents: null, currency: 'CNY', reopenedAt: null,
};
const file = (name: string) => ({ name: name + '.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n' + name + '\n%%EOF') });
function metadata(name: string) {
  const { buffer, mimeType } = file(name);
  return { id: name + '-id', completionId: receipt.id, originalName: name + '.pdf', mimeType, sizeBytes: buffer.length,
    sha256: createHash('sha256').update(buffer).digest('hex') };
}

async function setup(page: Page, context: BrowserContext, width = 390) {
  const token = await fixtureToken(context, 'preview-guards@example.invalid');
  await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  await page.setViewportSize({ width, height: 780 });
  await page.route('**' + endpoint, route => route.fulfill({ json: { tasks: [task] } }));
}

async function start(page: Page) {
  await page.goto(base + '/reminders');
  await page.getByRole('button', { name: '标记完成', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '登记完成' });
  await dialog.getByLabel('实际完成日期', { exact: true }).fill('2032-02-09');
  return dialog;
}

test('reminder proof never truncates a selection to fit and does not register before validation', async ({ page, context }) => {
  await setup(page, context, 320);
  let posts = 0;
  await page.route('**' + endpoint + '/*/complete', route => {
    posts++;
    return route.fulfill({ status: 400, json: { error: '不应登记' } });
  });
  const dialog = await start(page);
  const picker = dialog.getByLabel('完成证明附件', { exact: true });
  await picker.setInputFiles(['one', 'two', 'three', 'four', 'five', 'six'].map(file));
  const submit = dialog.getByRole('button', { name: '确认完成' });
  await submit.click();
  await expect(dialog.getByRole('alert')).toContainText('5 个附件');
  expect(posts).toBe(0);
  await expect(dialog).toContainText('6 个');
  await diagnosticScreenshot(page, { path: test.info().outputPath('too-many-narrow.png'), animations: 'disabled' });
  await dialog.getByRole('button', { name: '清空所选附件' }).click();
  await expect(dialog).not.toContainText('6 个');
  await picker.setInputFiles({ name: 'unsupported.txt', mimeType: 'text/plain', buffer: Buffer.from('test') });
  await submit.click();
  await expect(dialog.getByRole('alert')).toContainText('PDF');
  expect(posts).toBe(0);
});

test('reminder proof waits for the intended period and all files before claiming success', async ({ context, page }) => {
  await setup(page, context);
  let registrations = 0, reads = 0;
  const uploads: string[][] = [];
  await page.route('**' + endpoint + '/*/complete', route => {
    registrations++;
    return route.fulfill({ json: { completion: { ...receipt, instanceId: 'older' } } });
  });
  await page.route('**/api/history?sourceId=*', route => {
    reads++;
    return route.fulfill({ json: {
      completions: [{ ...receipt, attachments: reads === 1 ? [] : [metadata('one')] }],
    } });
  });
  await page.route('**/api/completions/*/attachments', route => {
    uploads.push(route.request().postDataJSON().files.map((f: { name: string }) => f.name));
    return route.fulfill({ json: { attachments: uploads.length === 1 ? [metadata('one')] : [metadata('two')] } });
  });
  const dialog = await start(page);
  await dialog.getByLabel('完成证明附件', { exact: true }).setInputFiles(['one', 'two'].map(file));
  await dialog.getByRole('button', { name: '确认完成' }).click();
  const check = dialog.getByRole('button', { name: '核对完成记录' });
  const retry = dialog.getByRole('button', { name: '重试保存附件' });
  await expect(check).toBeVisible();
  expect(uploads).toEqual([]);
  await check.click();
  await retry.click();
  await expect(check).toBeVisible();
  await check.click();
  await expect(dialog).toContainText('two.pdf');
  await expect(dialog).not.toContainText('one.pdf');
  await retry.click();
  await expect(dialog).toHaveCount(0);
  expect({ registrations, reads, uploads }).toEqual({ registrations: 1, reads: 2, uploads: [['one.pdf', 'two.pdf'], ['two.pdf']] });
});

async function editProof(page: Page, list: ReturnType<typeof metadata>[]) {
  const item = { id: 'completed-card', sourceType: 'reminder', sourceId: task.id, instanceId: receipt.instanceId,
    title: task.name, dueAt: '2032-02-10', allDay: true, status: 'completed', priority: 'medium', itemType: 'recurring',
    nextAction: '', isUnscheduled: false, completedAt: receipt.completedAt, completionId: receipt.id,
    proof: { note: null, amountCents: 2500, currency: 'EUR', billDate: null,
      attachments: list.map(({ id, originalName, sizeBytes, mimeType }) => ({ id, originalName, sizeBytes, mimeType })) } };
  await page.route('**/api/action-center?*', route => route.fulfill({ json: { timezone: 'Asia/Shanghai', next: null,
    today: [], tomorrow: [], upcoming: [], overdue: [], unscheduled: [], completedToday: [item], upcomingDays: 7 } }));
  await page.route('**/api/history?sourceId=*', route => route.fulfill({ json: {
    completions: [{ ...receipt, ...item.proof, attachments: list }],
  } }));
  await page.goto(base + '/today');
  await page.getByRole('button', { name: /今天已完成/ }).click();
  await page.getByRole('button', { name: '查看已完成事项：' + task.name }).click();
  await page.getByRole('button', { name: '编辑完成记录', exact: true }).click();
  return page.getByRole('dialog', { name: '编辑完成记录' });
}

test('editing a proof keeps the original currency and a reselected existing file', async ({ page, context }) => {
  await setup(page, context, 768);
  const updated: unknown[] = [], fileWrites: string[] = [];
  await page.route('**/api/completions/confirmed', route => {
    const fields = route.request().postDataJSON();
    updated.push(fields);
    return route.fulfill({ json: { completion: { ...receipt, ...fields } } });
  });
  await page.route('**/api/completions/confirmed/attachments', route => {
    fileWrites.push(route.request().method());
    return route.fulfill({ json: { attachments: [metadata('one')] } });
  });
  await page.route('**/api/attachments/*', route => {
    fileWrites.push(route.request().method());
    return route.fulfill({ json: { success: true } });
  });
  const dialog = await editProof(page, [metadata('one')]);
  await dialog.getByLabel('完成备注').fill('核对备注');
  await dialog.getByRole('button', { name: '删除附件 one.pdf' }).click();
  await dialog.getByLabel('完成证明附件', { exact: true }).setInputFiles(file('one'));
  await dialog.getByRole('button', { name: '保存修改' }).click();
  await expect(dialog).toHaveCount(0);
  expect(fileWrites).toEqual([]);
  expect(updated).toEqual([{ note: '核对备注', currency: 'EUR', amountCents: 2500, billDate: '' }]);
});

test('a cycle completion and its proof arrive once in isolated history', async ({ page, context }) => {
  const token = await fixtureToken(context, 'preview-guards@example.invalid');
  const headers = { Authorization: 'Bearer ' + token };
  await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  await page.setViewportSize({ width: 1440, height: 900 });
  const created = await context.request.post(base + endpoint, { headers, data: {
    type: 'generic', name: '合成证明上传', config: { reminderOffsets: [], rule: { frequency: 'once', anchorDate: '2032-02-10' } },
  } });
  expect(created.ok()).toBeTruthy();
  const task = (await created.json()).task;
  try {
    await page.goto(base + '/reminders');
    await page.locator('#reminder-task-' + task.id).getByRole('button', { name: '标记完成', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '登记完成' });
    await dialog.getByLabel('实际完成日期', { exact: true }).fill('2032-02-09');
    await dialog.getByLabel('备注（可选）').fill('合成回执');
    await dialog.getByLabel('金额（元，可选）').fill('0.17');
    await dialog.getByLabel('完成证明附件', { exact: true }).setInputFiles(file('proof'));
    await dialog.getByRole('button', { name: '确认完成' }).click();
    await expect(dialog).toHaveCount(0);
    const history = await context.request.get(base + '/api/history?sourceId=' + task.id, { headers });
    expect(history.ok()).toBeTruthy();
    const { completions } = await history.json();
    expect(completions).toHaveLength(1);
    expect(completions[0]).toMatchObject({ sourceType: 'reminder', sourceId: task.id, instanceId: task.currentCycle.id,
      note: '合成回执', amountCents: 17, currency: 'CNY' });
    expect(completions[0].attachments).toHaveLength(1);
    expect(completions[0].attachments[0].completionId).toBe(completions[0].id);
    expect(completions[0].attachments[0].sha256).toBe(metadata('proof').sha256);
  } finally {
    expect((await context.request.delete(base + endpoint + '/' + task.id, { headers })).ok()).toBeTruthy();
  }
});

test('an edit checks concurrent proof changes and requires an explicit save of the resolved draft', async ({ page, context }) => {
  await setup(page, context, 390);
  const dialog = await editProof(page, []);
  await page.emulateMedia({ colorScheme: 'dark' });
  const current = { ...receipt, currency: 'EUR', amountCents: 2356, note: '另一处的备注', attachments: [] };
  const writes: unknown[] = [];
  let reads = 0;
  await page.route('**/api/history?sourceId=*', route => {
    reads++;
    return route.fulfill({ json: { completions: [current] } });
  });
  await page.route('**/api/completions/confirmed', route => {
    const fields = route.request().postDataJSON();
    writes.push(fields);
    return route.fulfill({ json: { completion: { ...current, ...fields } } });
  });
  await dialog.getByLabel('完成备注').fill('我的备注');
  const save = dialog.getByRole('button', { name: '保存修改' });
  await save.click();
  await expect(dialog.getByRole('alert')).toBeFocused();
  expect(writes).toEqual([]);
  await expect(dialog).toContainText(current.note);
  await expect(dialog).toContainText('23.56');
  await expect(save).toBeDisabled();
  await diagnosticScreenshot(page, { path: test.info().outputPath('proof-compare.png'), animations: 'disabled' });
  await dialog.getByRole('button', { name: '保留我的完成备注' }).click();
  await dialog.getByRole('button', { name: '采用最新金额' }).click();
  await expect(save).toBeFocused();
  await expect(dialog.getByRole('textbox', { name: '完成备注', exact: true })).toHaveValue('我的备注');
  await expect(dialog.getByLabel('金额（EUR）')).toHaveValue('23.56');
  expect(writes).toEqual([]);
  await save.click();
  await expect(dialog).toHaveCount(0);
  expect(reads).toBe(2);
  expect(writes).toEqual([{ note: '我的备注', currency: 'EUR', amountCents: 2356, billDate: '' }]);
});

test('a pending removal is reversible and a full proof never drops a file to make room', async ({ page, context }) => {
  await setup(page, context, 320);
  const names = ['original', 'two', 'three', 'four', 'five'];
  const writes: string[] = [];
  await page.route('**/api/completions/**', route => {
    writes.push(route.request().method());
    return route.fulfill({ json: { attachments: [metadata('new')] } });
  });
  await page.route('**/api/attachments/*', route => {
    writes.push(route.request().method());
    return route.fulfill({ json: { success: true } });
  });
  const dialog = await editProof(page, names.map(metadata));
  const remove = dialog.getByRole('button', { name: '删除附件 original.pdf' });
  await remove.click();
  const picker = dialog.getByLabel('完成证明附件', { exact: true });
  await picker.setInputFiles(file('new'));
  const save = dialog.getByRole('button', { name: '保存修改' });
  await save.click();
  await expect(dialog.getByRole('alert')).toContainText('5 个附件');
  expect(writes).toEqual([]);
  await dialog.getByRole('button', { name: '撤销删除 original.pdf' }).click();
  await expect(remove).toBeVisible();
  await dialog.getByRole('button', { name: '清空所选附件' }).click();
  await picker.setInputFiles(file('original'));
  await save.click();
  await expect(dialog).toHaveCount(0);
  expect(writes).toEqual([]);
});

test('a lost update receipt is read back without repeating the update or deleting an attachment early', async ({ page, context }) => {
  await setup(page, context);
  const original = metadata('original');
  const dialog = await editProof(page, [original]);
  const current = { ...receipt, currency: 'EUR', amountCents: 2500, note: '', attachments: [original] };
  const writes: string[] = [];
  await page.route('**/api/history?sourceId=*', route => route.fulfill({ json: { completions: [current] } }));
  await page.route('**/api/completions/confirmed', route => {
    current.note = route.request().postDataJSON().note;
    writes.push(route.request().method());
    return route.fulfill({ status: 502, json: { error: '未收到回执' } });
  });
  await page.route('**/api/attachments/*', route => {
    writes.push(route.request().method());
    return route.fulfill({ json: { success: true } });
  });
  await dialog.getByLabel('完成备注').fill('附加记录');
  await dialog.getByRole('button', { name: '删除附件 original.pdf' }).click();
  await dialog.getByRole('button', { name: '保存修改' }).click();
  const check = dialog.getByRole('button', { name: '核对完成记录' });
  await expect(check).toBeVisible();
  await expect(dialog.getByLabel('完成备注')).toBeDisabled();
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  expect(writes).toEqual(['PUT']);
  await check.click();
  await expect(dialog.getByRole('alert')).toContainText('待保存');
  expect(writes).toEqual(['PUT']);
  await dialog.getByRole('button', { name: '保存修改' }).click();
  await expect(dialog).toHaveCount(0);
  expect(writes).toEqual(['PUT', 'DELETE']);
});

test('an actual completed item can be edited in Today without changing its currency or time', async ({ page, context }) => {
  const token = await fixtureToken(context, 'preview-guards@example.invalid');
  const headers = { Authorization: 'Bearer ' + token };
  await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  await page.setViewportSize({ width: 430, height: 700 });
  await page.emulateMedia({ colorScheme: 'dark' });
  const title = '合成今日完成记录修改';
  const created = await context.request.post(base + endpoint, { headers, data: {
    type: 'generic', name: title, config: { reminderOffsets: [], rule: { frequency: 'once', anchorDate: '2032-03-12' } },
  } });
  expect(created.ok()).toBeTruthy();
  const { task } = await created.json();
  try {
    const res = await context.request.post(base + '/api/completions', { headers, data: {
      sourceType: 'reminder', sourceId: task.id, instanceId: task.currentCycle.id,
      currency: 'EUR', amountCents: 100, note: '合成', billDate: '2032-03-10',
    } });
    expect(res.ok()).toBeTruthy();
    const { completion } = await res.json();
    await page.goto(base + '/today');
    await page.getByRole('button', { name: /今天已完成/ }).click();
    await page.getByRole('button', { name: '查看已完成事项：' + title }).click();
    await page.getByRole('button', { name: '编辑完成记录', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '编辑完成记录' });
    await dialog.getByRole('textbox', { name: '完成备注' }).fill('');
    await dialog.getByLabel('账单日期', { exact: true }).fill('');
    await dialog.getByLabel('金额（EUR）').fill('0.00');
    const proof = file('合成文件' + '文件说明'.repeat(10));
    const picker = dialog.getByLabel('完成证明附件', { exact: true });
    await picker.setInputFiles(proof);
    await picker.focus();
    await expect(picker).toBeFocused();
    const modal = dialog.locator('.completion-proof-modal');
    const widths = await modal.evaluate(el => [el.clientWidth, el.scrollWidth]);
    expect(widths[1]).toBeLessThanOrEqual(widths[0] + 1);
    const bounds = (await modal.boundingBox())!;
    const close = (await dialog.getByRole('button', { name: '关闭', exact: true }).boundingBox())!;
    expect(Math.min(close.width, close.height)).toBeGreaterThanOrEqual(44);
    expect(close.y).toBeGreaterThanOrEqual(bounds.y);
    expect(close.x + close.width).toBeLessThanOrEqual(bounds.x + bounds.width);
    await diagnosticScreenshot(page, { path: test.info().outputPath('proof-upload.png'), animations: 'disabled' });
    await dialog.getByRole('button', { name: '保存修改' }).click();
    await expect(dialog).toHaveCount(0);
    const history = await context.request.get(base + '/api/history?sourceId=' + task.id, { headers });
    expect(history.ok()).toBeTruthy();
    const { completions } = await history.json();
    expect(completions).toHaveLength(1);
    expect(completions[0]).toMatchObject({ id: completion.id, sourceType: 'reminder', sourceId: task.id,
      completedAt: completion.completedAt, note: null, amountCents: 0, currency: 'EUR', billDate: null });
    expect(completions[0].attachments).toHaveLength(1);
    expect(completions[0].attachments[0].sha256).toBe(createHash('sha256').update(proof.buffer).digest('hex'));
  } finally {
    expect((await context.request.delete(base + endpoint + '/' + task.id, { headers })).ok()).toBeTruthy();
  }
});

test('a second window receiving the same completion only uploads content still absent', async ({ page, context }) => {
  await setup(page, context, 390);
  let registrations = 0, reads = 0;
  const uploads: string[][] = [];
  await page.route('**' + endpoint + '/*/complete', route => {
    registrations++;
    return route.fulfill({ json: { completion: receipt } });
  });
  await page.route('**/api/history?sourceId=*', route => {
    reads++;
    return route.fulfill({ json: { completions: [{ ...receipt,
      attachments: reads === 1 ? [metadata('one')] : [metadata('one'), metadata('two')] }] } });
  });
  await page.route('**/api/completions/*/attachments', route => {
    uploads.push(route.request().postDataJSON().files.map((f: { name: string }) => f.name));
    return route.fulfill({ status: 429, json: { error: '另一个上传进行中' } });
  });
  const dialog = await start(page);
  await dialog.getByLabel('完成证明附件', { exact: true }).setInputFiles(['one', 'two'].map(file));
  await dialog.getByRole('button', { name: '确认完成' }).click();
  await expect(dialog.getByRole('alert')).toContainText('另一个上传进行中');
  expect(uploads).toEqual([['two.pdf']]);
  await expect(dialog).not.toContainText('one.pdf');
  await dialog.getByRole('button', { name: '重试保存附件' }).click();
  await expect(dialog).toHaveCount(0);
  expect({ registrations, reads, uploads }).toEqual({ registrations: 1, reads: 2, uploads: [['two.pdf']] });
});

test('a repeated minimal attachment id cannot confirm two different files', async ({ page, context }) => {
  await setup(page, context);
  await page.route('**' + endpoint, route => route.fulfill({ json: { tasks: [{ ...task, revision: undefined }] } }));
  await page.route('**' + endpoint + '/*/complete', route => route.fulfill({ json: { completion: { id: 'legacy' } } }));
  await page.route('**/api/completions/legacy/attachments', route =>
    route.fulfill({ json: { attachments: [{ id: 'shared' }, { id: 'shared' }] } }));
  const dialog = await start(page);
  await dialog.getByLabel('完成证明附件', { exact: true }).setInputFiles(['one', 'two'].map(file));
  await dialog.getByRole('button', { name: '确认完成' }).click();
  await expect(dialog.getByRole('button', { name: '核对完成记录' })).toBeVisible();
  await expect(dialog).toContainText('附件上传结果待核对');
});

test('proof editors do not ask to discard whitespace or equivalent currency formatting', async ({ page, context }) => {
  await setup(page, context);
  const edit = await editProof(page, []);
  await edit.getByLabel('完成备注').fill('   ');
  await edit.getByLabel('金额（EUR）').fill('25');
  await edit.getByRole('button', { name: '取消' }).click();
  await expect(edit).toHaveCount(0);
  await page.goto(base + '/reminders');
  await page.getByRole('button', { name: '标记完成', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '登记完成' });
  await dialog.getByLabel('备注（可选）').fill('    ');
  await dialog.getByRole('button', { name: '取消' }).click();
  await expect(dialog).toHaveCount(0);
});

test('identical content with a second name can share a legacy attachment id', async ({ page, context }) => {
  await setup(page, context);
  await page.route('**' + endpoint, route => route.fulfill({ json: { tasks: [{ ...task, revision: undefined }] } }));
  await page.route('**' + endpoint + '/*/complete', route => route.fulfill({ json: { completion: { id: 'legacy' } } }));
  await page.route('**/api/completions/legacy/attachments', route =>
    route.fulfill({ json: { attachments: [{ id: 'shared' }, { id: 'shared' }] } }));
  const dialog = await start(page);
  await dialog.getByLabel('完成证明附件', { exact: true }).setInputFiles([file('one'), { ...file('one'), name: 'two.pdf' }]);
  await dialog.getByRole('button', { name: '确认完成' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText('完成记录已保存', { exact: true })).toBeVisible();
});

test('after saving fields and a rejected proof upload only pending files keep the draft dirty', async ({ page, context }) => {
  await setup(page, context);
  const dialog = await editProof(page, []);
  const writes: string[] = [];
  await page.route('**/api/completions/confirmed', route => {
    const fields = route.request().postDataJSON();
    writes.push(route.request().method());
    return route.fulfill({ json: { completion: { ...receipt, ...fields } } });
  });
  await page.route('**/api/completions/confirmed/attachments', route => {
    writes.push(route.request().method());
    return route.fulfill({ status: 400, json: { error: '图片格式无效' } });
  });
  await dialog.getByLabel('金额（EUR）').fill('3.9');
  await dialog.getByLabel('完成证明附件', { exact: true }).setInputFiles(file('one'));
  await dialog.getByRole('button', { name: '保存修改' }).click();
  await expect(dialog.getByRole('alert')).toContainText('图片格式无效');
  await dialog.getByRole('button', { name: '清空所选附件' }).click();
  await dialog.getByRole('button', { name: '取消' }).click();
  await expect(dialog).toHaveCount(0);
  expect(writes).toEqual(['PUT', 'POST']);
});
