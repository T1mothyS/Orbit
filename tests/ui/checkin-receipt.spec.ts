import { test, expect, type Page, type BrowserContext } from '@playwright/test';
import { CHECKIN_DEFAULT } from '../../src/utils/checkin';
import { base, setup } from './home-schedule-fixture';
import { diagnosticScreenshot } from './visual-check';

const date = '2032-03-01';
const stamp = date + 'T04:00:00.000Z';
const timezone = 'Asia/Shanghai';
const config = { ...CHECKIN_DEFAULT, name: '合成步数', fields: ['number'], unit: '步', required: ['number'] };
const slot = { instanceId: 'walk.2032-03-01.1200', projectId: 'walk', config, day: date, state: 'open',
  opensAt: '2032-02-29T16:00:00.000Z', startsAt: stamp, endsAt: date + 'T16:00:00.000Z' };
const saved = { id: 'earlier', instanceId: slot.instanceId, projectId: slot.projectId, revisionId: 'walk', day: date,
  plannedAt: stamp, actualAt: stamp, submittedAt: stamp, updatedAt: stamp, version: 1, outcome: 'completed',
  numberValue: 4200, choices: [], note: '', photoIds: [] };
const simple = { ...slot, config: { ...CHECKIN_DEFAULT, name: '合成晨读' } };
const existing = { ...saved, numberValue: null, outcome: 'incomplete' };
const post = base + '/api/checkin/records';

async function prepare(context: BrowserContext, page: Page, width: number, detailed = false) {
  await setup(context, page, width, width === 390 ? 'dark' : 'light');
  await page.clock.setFixedTime(new Date(stamp));
  const entry = detailed ? slot : simple;
  const writes: string[] = [], errors: string[] = [];
  page.on('pageerror', e => errors.push(e.name));
  page.on('request', r => {
    if (r.url().startsWith(base + '/api/checkin/') && r.method() !== 'GET') writes.push(r.method());
  });
  await page.route(base + '/api/checkin/projects', route => route.fulfill({ json: { projects: [] } }));
  await page.route(base + '/api/checkin/day*', route => route.fulfill({
    json: { timezone, day: date, today: date, oldest: '2032-02-24', instances: [entry], adHoc: [] },
  }));
  await page.route(base + '/api/home', route => route.fulfill({
    json: { date, timezone, aiAvailable: false, items: [{ id: 'checkin:walk', title: entry.config.name, source: 'checkin',
      explanation: '计划', href: '/checkin', kind: 'checkin', checkin: entry }] },
  }));
  await page.route('**/api/daily-reports?limit=1&*', route => route.fulfill({ json: { reports: [] } }));
  return { writes, errors };
}

for (const [surface, width] of [['home', 320], ['checkin', 390], ['command', 1440]] as const) {
  test('a one-tap check-in never claims another completion – ' + surface, async ({ context, page }) => {
    const { writes, errors } = await prepare(context, page, width);
    await page.route(post, route => route.fulfill({ json: { created: false, record: existing } }));
    await page.goto(base + (surface === 'checkin' ? '/checkin' : '/'));
    if (surface === 'command') {
      const input = page.locator('.home-composer input');
      await input.fill('/checkin 合成晨读');
      await input.press('Enter');
      await page.getByRole('article', { name: '今日可打卡' }).getByRole('button', { name: '完成', exact: true }).click();
    } else await page.getByRole('button', { name: /完成.*合成晨读/ }).click();
    await expect(page.getByText(/该时段已有记录/)).toBeVisible();
    await expect(page.getByText(/合成晨读已完成|已记录打卡/)).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^撤销(打卡)?$/ })).toHaveCount(0);
    expect(writes).toEqual(['POST']);
    expect(errors).toEqual([]);
  });
}

test('when a saved slot has another value the open draft is retained with no undo', async ({ page, context }) => {
  const { writes, errors } = await prepare(context, page, 390, true);
  await page.route(post, route => route.fulfill({ json: { created: false, record: saved } }));
  await page.goto(base + '/');
  await page.getByRole('button', { name: /记录打卡：合成步数/ }).click();
  const sheet = page.getByRole('dialog', { name: '合成步数' });
  const number = sheet.getByRole('spinbutton');
  await number.fill('8200');
  const save = sheet.getByRole('button', { name: '保存记录' });
  await save.click();
  await expect(sheet).toContainText('该时段已有记录');
  await expect(sheet).toContainText('4200');
  await expect(number).toHaveValue('8200');
  await expect(save).toBeDisabled();
  await number.press('Enter');
  await expect(page.getByText('打卡已记录')).toHaveCount(0);
  await diagnosticScreenshot(page, { path: test.info().outputPath('checkin-existing-390.png'), animations: 'disabled' });
  expect(writes).toEqual(['POST']);
  expect(errors).toEqual([]);
});

test('a partial check-in result requires a full read of the same open slot before an explicit retry', async ({ context, page }) => {
  const { writes, errors } = await prepare(context, page, 320, true);
  const receipt = { created: true, record: { ...saved, id: 'new' } };
  await page.route(post, route => route.fulfill({ status: writes.length === 1 ? 202 : 200, json: receipt }));
  await page.goto(base + '/checkin');
  await page.getByRole('button', { name: /记录.*合成步数/ }).click();
  const sheet = page.getByRole('dialog', { name: '合成步数' });
  const number = sheet.getByRole('spinbutton');
  await number.fill('4200');
  const save = sheet.getByRole('button', { name: '保存记录' });
  await save.click();
  const check = sheet.getByRole('button', { name: '核对打卡' });
  await expect(check).toBeVisible();
  await expect(save).toBeDisabled();
  let reads = 0;
  await page.route(base + '/api/checkin/day*', route => {
    const count = ++reads;
    const item = count === 2 ? { ...slot, instanceId: 'another' } : slot;
    return route.fulfill({ status: count === 1 ? 206 : 200, json: {
      timezone, today: date, day: date, oldest: '2032-02-24', instances: [item], adHoc: [],
    } });
  });
  await check.press('Enter');
  await expect(sheet).toContainText('未能核对');
  await expect(save).toBeDisabled();
  await check.click();
  await expect.poll(() => reads).toBe(2);
  await expect(check).toBeEnabled();
  await expect(save).toBeDisabled();
  await expect(number).toHaveValue('4200');
  await diagnosticScreenshot(page, { path: test.info().outputPath('checkin-verify-320.png'), animations: 'disabled' });
  await check.click();
  await expect(save).toBeEnabled();
  expect([reads, writes.length]).toEqual([3, 1]);
  await save.click();
  await expect(sheet).toHaveCount(0);
  expect(writes).toEqual(['POST', 'POST']);
  expect(errors).toEqual([]);
});

test('a mismatched receipt can only be checked, no second write on reconnect', async ({ context, page }) => {
  const { writes, errors } = await prepare(context, page, 1440);
  await page.route(post, route => route.fulfill({
    json: { created: true, record: { ...existing, outcome: 'completed', projectId: 'other' } },
  }));
  await page.goto(base + '/');
  const button = page.getByRole('button', { name: /完成打卡：合成晨读/ });
  await button.click();
  const check = page.getByRole('button', { name: '核对打卡' });
  await expect(check).toBeVisible();
  await expect(button).toBeDisabled();
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.route(base + '/api/checkin/day*', route => route.fulfill({ json: {
    day: date, today: date, timezone, instances: [{ ...simple, state: 'recorded', record: existing }], adHoc: [],
  } }));
  await check.click();
  await expect(page.getByText(/该时段已有记录/)).toBeVisible();
  await expect(page.getByRole('button', { name: '撤销' })).toHaveCount(0);
  expect(writes).toEqual(['POST']);
  expect(errors).toEqual([]);
});

test('checking a previous result only refreshes rules and avoids competing retry messages', async ({ context, page }) => {
  const { writes, errors } = await prepare(context, page, 390, true);
  const item = { id: 'checkin:walk', title: slot.config.name, source: 'checkin',
    explanation: '计划', href: '/checkin', kind: 'checkin', checkin: slot };
  let reads = 0, rankings = 0, checks = 0;
  await page.route(base + '/api/home', route => route.fulfill({ json: {
    date, timezone, aiAvailable: true, items: ++reads === 1 ? [item] : [],
  } }));
  await page.route(base + '/api/home/recommendations', route => {
    rankings++;
    return route.fulfill({ json: { status: 'ready', items: reads === 1 ? [item] : [] } });
  });
  await page.route(base + '/api/checkin/day*', route => {
    checks++;
    return route.fulfill({ json: { day: date, today: date, timezone, instances: [
      { ...slot, state: 'recorded', record: saved },
    ] } });
  });
  await page.route(post, route => route.fulfill({ status: 206, json: { created: true, record: saved } }));
  await page.goto(base + '/');
  await expect.poll(() => rankings).toBe(1);
  await page.getByRole('button', { name: /记录打卡：合成步数/ }).click();
  const sheet = page.getByRole('dialog', { name: '合成步数' });
  await sheet.getByRole('spinbutton').fill('6100');
  await sheet.getByRole('button', { name: '保存记录' }).click();
  await sheet.getByRole('button', { name: '核对打卡' }).click();
  await expect(sheet).toContainText('该时段已有记录');
  await expect(sheet.getByRole('spinbutton')).toHaveValue('6100');
  await expect(sheet.getByRole('button', { name: '重试首页' })).toHaveCount(0);
  await expect(sheet.getByRole('button', { name: '保存记录' })).toBeDisabled();
  await sheet.getByRole('button', { name: '取消' }).click();
  await page.getByRole('dialog', { name: '放弃打卡记录的修改？' }).getByRole('button', { name: '放弃修改' }).click();
  await expect(sheet).toBeHidden();
  await expect.poll(() => reads).toBe(2);
  await expect(page.locator('.home-checkin-card')).toHaveCount(0);
  expect(rankings).toBe(1);
  expect(checks).toBe(1);
  expect(writes).toEqual(['POST']);
  expect(errors).toEqual([]);
});

test('fast taps wait for the same result and a partial revision ID never grants an undo', async ({ context, page }) => {
  const { writes, errors } = await prepare(context, page, 390);
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route(post, async route => {
    await pending;
    await route.fulfill({ json: {
      created: true, record: { ...existing, outcome: 'completed', revisionId: 'walk.' + date },
    } });
  });
  await page.goto(base + '/');
  const button = page.getByRole('button', { name: /完成打卡：合成晨读/ });
  try {
    await button.dblclick();
    await expect(button).toBeDisabled();
    await expect.poll(() => writes).toEqual(['POST']);
  } finally {
    release();
  }
  await expect(page.getByRole('button', { name: '核对打卡' })).toBeVisible();
  await expect(page.getByText('合成晨读已完成')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '撤销' })).toHaveCount(0);
  await expect(button).toBeDisabled();
  expect(writes).toEqual(['POST']);
  expect(errors).toEqual([]);
});
