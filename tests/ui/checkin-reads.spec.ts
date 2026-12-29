import { test, expect, type Page, type BrowserContext } from '@playwright/test';
import { CHECKIN_DEFAULT } from '../../src/utils/checkin';
import { base, setup } from './home-schedule-fixture';
import { diagnosticScreenshot } from './visual-check';

const date = '2032-03-01', prior = '2032-02-29';
const stamp = date + 'T04:00:00.000Z';
const config = { ...CHECKIN_DEFAULT, name: '早间阅读' };
const slot = { instanceId: 'read.2032-03-01.1200', projectId: 'read', config, day: date, state: 'open',
  opensAt: prior + 'T16:00:00.000Z', startsAt: stamp, endsAt: date + 'T16:00:00.000Z' };
const day = { day: date, today: date, oldest: '2032-02-24', timezone: 'Asia/Shanghai', instances: [slot], adHoc: [] };
const project = { id: 'read', projectId: slot.projectId, config, createdAt: stamp, effectiveAt: stamp, timezone: day.timezone };
const dayUrl = base + '/api/checkin/day';
const listUrl = base + '/api/checkin/projects';
const retry = (page: Page) => page.getByRole('button', { name: '重试', exact: true });

async function prepare(context: BrowserContext, page: Page, width: number, advance = false) {
  await setup(context, page, width, width === 320 ? 'dark' : 'light');
  if (advance) await page.clock.install({ time: new Date(stamp) });
  else await page.clock.setFixedTime(new Date(stamp));
  const errors: string[] = [], writes: string[] = [];
  page.on('pageerror', error => errors.push(error.name));
  page.on('request', request => {
    if (request.url().startsWith(base + '/api/checkin/') && request.method() !== 'GET') writes.push(request.method());
  });
  await page.route(listUrl, route => route.fulfill({ json: { projects: [project] } }));
  await page.route(dayUrl + '*', route => route.fulfill({ json: day }));
  return { errors, writes };
}

for (const [scope, status, partial] of [
  ['day', 206, { ...day, instances: [] }],
  ['day', 200, { ...day, instances: [{}] }],
  ['projects', 206, { projects: [] }],
  ['projects', 200, {}],
] as const) {
  test('an incomplete check-in ' + scope + ' at ' + status + ' cannot show an empty list', async ({ page, context }) => {
    const { errors, writes } = await prepare(context, page, 320);
    let recover = false;
    const projects = scope === 'projects';
    await page.route(projects ? listUrl : dayUrl, route => recover ? route.fallback() : route.fulfill({ status, json: partial }));
    await page.goto(base + '/checkin' + (projects ? '?view=projects' : ''));
    await expect(retry(page)).toBeVisible();
    await expect(page.getByText(/这天没有计划打卡|当前没有启用或暂停的项目/)).toHaveCount(0);
    recover = true;
    await retry(page).press('Enter');
    await expect(page.getByText(config.name, { exact: true })).toBeVisible();
    await expect(retry(page)).toHaveCount(0);
    expect(errors).toEqual([]);
    expect(writes).toEqual([]);
  });
}

test('switching history dates never offers yesterday’s actions under another date', async ({ page, context }) => {
  const { errors, writes } = await prepare(context, page, 390);
  let calls = 0, recover = false;
  await page.route(dayUrl + '?date=' + prior, route => {
    calls++;
    return route.fulfill({ json: recover ? { ...day, day: prior, instances: [] } : day });
  });
  await page.goto(base + '/checkin?view=history');
  await expect(page.getByText(config.name, { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '前一天', exact: true }).click();
  await expect.poll(() => calls).toBe(1);
  await expect(retry(page)).toBeVisible();
  await expect(page.getByText(config.name, { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '随手补录' })).toHaveCount(0);
  recover = true;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.getByLabel('历史日期', { exact: true })).toHaveValue(prior);
  await expect(page.getByText('这天没有计划打卡')).toBeVisible();
  expect(calls).toBe(2);
  expect(errors).toEqual([]);
  expect(writes).toEqual([]);
});

test('a failed same-day refresh preserves the last reading and draft until a good read', async ({ page, context }) => {
  const { errors, writes } = await prepare(context, page, 320);
  let fail = false;
  await page.route(dayUrl, route => fail ? route.fulfill({ status: 503, json: { error: '打卡暂时无法同步' } }) : route.fallback());
  await page.goto(base + '/checkin');
  const draft = page.getByRole('textbox', { name: '随手记正文' });
  await draft.fill('保留的内容');
  const complete = page.getByRole('button', { name: /完成：早间阅读/ });
  await expect(complete).toBeEnabled();
  fail = true;
  await page.evaluate(() => window.dispatchEvent(new Event('orbit:data-change')));
  await expect(retry(page)).toBeVisible();
  await expect(page.getByText(/上次读取于/)).toBeVisible();
  await expect(draft).toHaveValue('保留的内容');
  await expect(complete).toBeDisabled();
  await diagnosticScreenshot(page, { path: test.info().outputPath('checkin-retry-320.png'), animations: 'disabled' });
  fail = false;
  await retry(page).press('Enter');
  await expect(complete).toBeEnabled();
  await expect(draft).toHaveValue('保留的内容');
  expect(errors).toEqual([]);
  expect(writes).toEqual([]);
});

test('today keeps checking the clock after one failed automatic refresh', async ({ page, context }) => {
  const { errors, writes } = await prepare(context, page, 430, true);
  let reads = 0;
  await page.route(dayUrl, route => ++reads === 2 ? route.fulfill({ status: 503, json: { error: '请稍候' } }) : route.fallback());
  await page.goto(base + '/checkin');
  const action = page.getByRole('button', { name: /完成：早间阅读/ });
  await expect(action).toBeEnabled();
  await page.clock.fastForward(61_000);
  await expect(retry(page)).toBeVisible();
  await expect(action).toBeDisabled();
  await page.clock.fastForward(61_000);
  await expect.poll(() => reads).toBe(3);
  await expect(action).toBeEnabled();
  expect(writes).toEqual([]);
  expect(errors).toEqual([]);
});

test('a failed list refresh pauses editing and retries only the project read', async ({ page, context }) => {
  const { errors, writes } = await prepare(context, page, 390);
  let projects = 0, days = 0;
  await page.route(listUrl, route => ++projects === 2
    ? route.fulfill({ json: { projects: [{ ...project, config: { ...config, weekdays: [7] } }] } })
    : route.fallback());
  await page.route(dayUrl, route => { days++; return route.fallback(); });
  await page.goto(base + '/checkin?view=projects');
  const row = page.getByRole('button', { name: '编辑项目：早间阅读' });
  await expect(row).toBeEnabled();
  await page.evaluate(() => window.dispatchEvent(new Event('orbit:data-change')));
  await expect(retry(page)).toBeVisible({ timeout: 2500 });
  await expect(row).toBeDisabled();
  await expect(page.getByText(/上次读取于/)).toBeVisible();
  await retry(page).click();
  await expect(row).toBeEnabled();
  expect(projects).toBe(3);
  expect(days).toBe(0);
  expect(errors).toEqual([]);
  expect(writes).toEqual([]);
});

test('an older recorded time outside the new window remains visible and becomes read only at expiry', async ({ page, context }) => {
  const { errors, writes } = await prepare(context, page, 390);
  await page.clock.setFixedTime(new Date(date + 'T18:00:00Z'));
  const planned = { ...slot, day: date, instanceId: 'read.2032-03-01.1700', state: 'recorded',
    config: { ...config, fields: ['note'], required: [] },
    startsAt: date + 'T17:00:00.000Z', opensAt: date + 'T05:00:00.000Z', endsAt: '2032-03-02T05:00:00.000Z' };
  const record = { id: 'earlier', revisionId: project.id, projectId: planned.projectId, instanceId: planned.instanceId,
    day: date, version: 1, plannedAt: planned.startsAt, actualAt: date + 'T03:00:00.000Z', submittedAt: stamp, updatedAt: stamp,
    note: '原有补录', outcome: 'completed', choices: [], photoIds: [], numberValue: null };
  await page.route(dayUrl, route => route.fulfill({ json: { ...day, timezone: 'UTC', instances: [{ ...planned, record }] } }));
  await page.goto(base + '/checkin?view=history');
  const edit = page.getByRole('button', { name: '编辑记录：早间阅读 · 17:00', exact: true });
  await expect(edit).toBeVisible();
  await edit.click();
  await expect(page.getByRole('dialog').getByRole('textbox', { name: '备注' })).toHaveValue('原有补录');
  await page.getByRole('dialog').getByRole('button', { name: '取消' }).click();
  await page.clock.setFixedTime(new Date(planned.endsAt));
  await page.evaluate(() => window.dispatchEvent(new Event('orbit:data-change')));
  const view = page.getByRole('button', { name: '查看记录：早间阅读 · 17:00', exact: true });
  await expect(view).toBeVisible({ timeout: 3000 });
  await view.click();
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByText('原有补录', { exact: true })).toBeVisible();
  await expect(sheet.getByRole('button', { name: '保存记录' })).toHaveCount(0);
  expect(writes).toEqual([]);
  expect(errors).toEqual([]);
});

test('a second confirmed status replaces the first while the following list is unavailable', async ({ page, context }) => {
  const { errors, writes } = await prepare(context, page, 390);
  const revisions: string[] = [];
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  let reads = 0;
  await page.route(listUrl + '/' + project.projectId, route => {
    const data = route.request().postDataJSON();
    revisions.push(data.revisionId);
    return route.fulfill({ json: { ...project, id: 'v' + (revisions.length + 1), config: { ...config, status: data.status } } });
  });
  await page.route(listUrl, async route => {
    const request = ++reads;
    if (request === 2) await hold;
    if (request === 3) return route.fulfill({ status: 503, json: { error: '项目清单不可用' } });
    await route.fallback();
  });
  try {
    await page.goto(base + '/checkin?view=projects');
    const pause = page.getByRole('button', { name: '暂停', exact: true });
    await pause.click();
    await expect.poll(() => reads).toBe(2);
    await page.getByRole('button', { name: '恢复', exact: true }).click();
    await expect(page.getByText('项目清单不可用', { exact: true })).toBeVisible();
    await expect(pause).toBeVisible({ timeout: 2000 });
    await expect(pause).toBeDisabled();
    await expect(page.getByRole('button', { name: '恢复', exact: true })).toHaveCount(0);
    expect(writes).toEqual(['PATCH', 'PATCH']);
    expect(revisions).toEqual([project.id, 'v2']);
    expect(reads).toBe(3);
    expect(errors).toEqual([]);
  } finally { release(); }
});

for (const action of ['归档', '编辑项目：早间阅读', '随手补录', '记录：早间阅读'] as const) {
  test('an open check-in panel pauses while its reading is unavailable – ' + action, async ({ page, context }) => {
    const { errors, writes } = await prepare(context, page, 390);
    const isRecord = action === '记录：早间阅读';
    const isPicker = action === '随手补录';
    let fail = false;
    await page.route(listUrl, route => fail && !isRecord
      ? route.fulfill({ status: 503, json: { error: '项目清单不可用' } }) : route.fallback());
    await page.route(dayUrl, route => fail && isRecord
      ? route.fulfill({ status: 503, json: { error: '打卡内容不可用' } })
      : route.fulfill({ json: { ...day, instances: [{ ...slot, config: { ...config, fields: ['note'], required: [] } }] } }));
    await page.goto(base + '/checkin?view=' + (isRecord ? 'today' : isPicker ? 'history' : 'projects'));
    await page.getByRole('button', { name: action, exact: !isRecord }).click();
    const panel = page.getByRole('dialog');
    const title = isRecord ? '保存记录' : isPicker ? '继续' : action === '归档' ? '归档' : '保存项目';
    const submit = panel.getByRole('button', { name: title, exact: true });
    const draft = title.startsWith('保存') ? panel.getByRole('textbox', { name: isRecord ? '备注' : '项目名称' }) : undefined;
    await draft?.fill('保留原稿');
    await expect(submit).toBeEnabled();
    fail = true;
    await page.evaluate(() => window.dispatchEvent(new Event('orbit:data-change')));
    await expect(panel.getByText(isRecord ? '打卡内容不可用' : '项目清单不可用', { exact: false })).toBeVisible({ timeout: 2200 });
    if (isPicker) await expect(submit).toHaveCount(0);
    else await expect(submit).toBeDisabled();
    fail = false;
    await panel.getByRole('button', { name: /重试/ }).click();
    await expect(submit).toBeEnabled();
    if (draft) await expect(draft).toHaveValue('保留原稿');
    expect(errors).toEqual([]);
    expect(writes).toEqual([]);
  });
}

test('a replacement project revision must not receive the draft from an open panel', async ({ page, context }) => {
  const { errors, writes } = await prepare(context, page, 320);
  let refreshed = false;
  await page.route(listUrl, route => route.fulfill({ json: { projects: [refreshed ? { ...project, id: 'changed' } : project] } }));
  await page.goto(base + '/checkin?view=projects');
  await page.getByRole('button', { name: '编辑项目：早间阅读' }).click();
  const panel = page.getByRole('dialog');
  const name = panel.getByRole('textbox', { name: '项目名称' });
  await name.fill('保留草稿');
  refreshed = true;
  await page.evaluate(() => window.dispatchEvent(new Event('orbit:data-change')));
  await expect(panel.getByText(/项目已变更/)).toBeVisible();
  await expect(panel.getByRole('button', { name: '保存项目' })).toBeDisabled();
  await name.press('Enter');
  await expect(name).toHaveValue('保留草稿');
  expect(writes).toEqual([]);
  expect(errors).toEqual([]);
});

for (const concurrent of [false, true]) {
  test('a list completing between two statuses cannot undo the last receipt or replace another revision – ' + concurrent, async ({ page, context }) => {
    const { errors, writes } = await prepare(context, page, 390);
    let releaseRead!: () => void, releaseSave!: () => void;
    const holdRead = new Promise<void>(resolve => { releaseRead = resolve; });
    const holdSave = new Promise<void>(resolve => { releaseSave = resolve; });
    const revisions: string[] = [];
    const paused = { ...project, id: 'v2', config: { ...config, status: 'paused' } };
    const other = { ...project, id: 'other', projectId: 'another', config: { ...config, name: '回读完成' } };
    let reads = 0;
    await page.route(listUrl + '/' + project.projectId, async route => {
      const data = route.request().postDataJSON();
      revisions.push(data.revisionId);
      if (revisions.length === 1) return route.fulfill({ json: paused });
      await holdSave;
      await route.fulfill({ json: { ...project, id: 'v3' } });
    });
    await page.route(listUrl, async route => {
      const index = ++reads;
      if (index === 2) {
        await holdRead;
        const latest = concurrent ? { ...paused, id: 'v4', config: { ...paused.config, name: '另一窗口更新' } } : paused;
        return route.fulfill({ json: { projects: [latest, other] } });
      }
      if (index === 3) return route.fulfill({ status: 503, json: { error: '项目读取中断' } });
      await route.fallback();
    });
    try {
      await page.goto(base + '/checkin?view=projects');
      await page.getByRole('button', { name: '暂停', exact: true }).click();
      await expect.poll(() => reads).toBe(2);
      await page.getByRole('button', { name: '恢复', exact: true }).click();
      await expect.poll(() => revisions).toEqual([project.id, 'v2']);
      releaseRead();
      await expect(page.getByText('回读完成', { exact: true })).toBeVisible();
      releaseSave();
      await expect(page.getByText('项目读取中断', { exact: true })).toBeVisible();
      const row = page.getByRole('listitem').filter({ hasText: concurrent ? '另一窗口更新' : config.name });
      await expect(row.getByRole('button', { name: concurrent ? '恢复' : '暂停', exact: true })).toBeDisabled({ timeout: 2200 });
      expect(reads).toBe(3);
      expect(writes).toEqual(['PATCH', 'PATCH']);
      expect(errors).toEqual([]);
    } finally { releaseRead(); releaseSave(); }
  });
}
