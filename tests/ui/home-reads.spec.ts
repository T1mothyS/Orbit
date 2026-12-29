import { CHECKIN_DEFAULT } from '../../src/utils/checkin';
import { expect, test, type Page } from '@playwright/test';
import { base, setup } from './home-schedule-fixture';
import { diagnosticScreenshot } from './visual-check';

const home = base + '/api/home';
const daily = '**/api/daily-reports?limit=1&*';
const recommended = home + '/recommendations';
const item = { id: 'book', title: '读完上册', explanation: '完成读书计划', source: 'schedule', href: '/today' };
const snapshot = { date: '2031-04-01', timezone: 'Asia/Shanghai', items: [item], aiAvailable: false };

function card(page: Page) {
  return page.getByRole('region', { name: '值得关注' }).getByRole('link');
}

for (const [label, status, changes] of [
  ['partial result', 206, {}],
  ['missing items', 200, { items: null }],
  ['unusable timezone', 200, { timezone: 'No/Such_Zone' }],
  ['incomplete card', 200, { items: [item, { ...item, id: 'other', explanation: {} }] }],
] as const) {
  test('home stays interactive on a failed read and only retries reads – ' + label, async ({ page, context }) => {
    await setup(context, page, 320);
    const errors: string[] = [], methods: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route(daily, route => route.fulfill({ json: { reports: [] } }));
    await page.route(home, route => {
      methods.push(route.request().method());
      return methods.length === 1
        ? route.fulfill({ status, json: { ...snapshot, aiAvailable: true, ...changes } })
        : route.fulfill({ json: snapshot });
    });
    await page.route(recommended, route => {
      methods.push(route.request().method());
      return route.fulfill({ json: { status: 'rules', items: [item] } });
    });
    await page.goto(base + '/');
    const feedback = page.locator('.home-error').filter({ hasText: '暂时无法更新首页' });
    await expect(feedback).toBeVisible();
    await expect(card(page)).toHaveCount(0);
    const input = page.getByRole('textbox', { name: '询问 Orbit', exact: true });
    await input.fill('保留我的草稿');
    const retry = feedback.getByRole('button', { name: /重试/ });
    await expect(retry).toBeInViewport({ ratio: 1 });
    await retry.focus();
    await page.keyboard.press('Enter');
    await expect(card(page)).toContainText(item.title);
    await expect(feedback).toHaveCount(0);
    await expect(input).toHaveValue('保留我的草稿');
    expect(methods).toEqual(['GET', 'GET']);
    expect(errors).toEqual([]);
  });
}

test('home distinguishes a stale set from an empty result and rechecks once online', async ({ page, context }) => {
  await setup(context, page, 390, 'dark');
  let reads = 0;
  await page.route(daily, route => route.fulfill({ json: { reports: [] } }));
  await page.route(home, route => {
    reads++;
    if (reads === 2) return route.fulfill({ status: 503, json: { error: '暂不可用' } });
    return route.fulfill({ json: reads === 1 ? snapshot : { ...snapshot, items: [] } });
  });
  await page.goto(base + '/');
  await expect(card(page)).toContainText(item.title);
  await page.evaluate(() => window.dispatchEvent(new Event('orbit:data-change')));
  const error = page.locator('.home-error');
  await expect(error).toContainText(/上次.*\d{2}:\d{2}/);
  await expect(card(page)).toContainText(item.title);
  await diagnosticScreenshot(page, { path: test.info().outputPath('home-unavailable.png'), animations: 'disabled' });
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(error).toHaveCount(0);
  await expect(card(page)).toHaveCount(0);
  expect(reads).toBe(3);
});

test('a partial ranking cannot replace current rules from a manual request or replay the request', async ({ context, page }) => {
  await setup(context, page, 1440);
  const refresh: unknown[] = [];
  await page.route(daily, route => route.fulfill({ json: { reports: [] } }));
  await page.route(home, route => route.fulfill({ json: { ...snapshot, aiAvailable: true, aiManualOnly: true } }));
  await page.route(recommended, route => {
    refresh.push(route.request().postDataJSON());
    return route.fulfill({ status: 206, json: { status: 'ready', items: [{ ...item, title: '局部内容' }] } });
  });
  await page.goto(base + '/');
  await expect(card(page)).toContainText(item.title);
  expect(refresh).toEqual([]);
  await page.getByRole('button', { name: '用 ChatGPT 刷新首页推荐' }).click();
  await expect(page.getByText(/AI 推荐暂不可用/)).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(card(page)).toContainText(item.title);
  expect(refresh).toEqual([{ refresh: true }]);
});

test('the report slot can retry a malformed list without refreshing home or calling recommendations again', async ({ context, page }) => {
  await setup(context, page, 320, 'dark');
  let reports = 0, rules = 0, rankings = 0;
  await page.route(daily, route => route.fulfill({ json: ++reports === 1 ? {} : { reports: [] } }));
  await page.route(home, route => {
    rules++;
    return route.fulfill({ json: { ...snapshot, aiAvailable: true } });
  });
  await page.route(recommended, route => {
    rankings++;
    return route.fulfill({ json: { status: 'ready', items: [{ ...item, title: '一章一章读' }] } });
  });
  await page.goto(base + '/');
  await expect(card(page)).toContainText('一章一章读');
  const error = page.locator('.home-error').filter({ hasText: '暂时无法更新日报' });
  await expect(error).toBeVisible();
  await error.getByRole('button', { name: /重试/ }).click();
  await expect.poll(() => reports).toBe(2);
  await expect(error).toHaveCount(0);
  await expect(card(page)).toContainText('一章一章读');
  expect([reports, rules, rankings]).toEqual([2, 1, 1]);
});

test('a stale check-in cannot submit before the current list is read successfully', async ({ page, context }) => {
  await setup(context, page, 390, 'dark');
  await page.clock.setFixedTime(new Date('2031-04-01T04:00:00Z'));
  const checkin = { instanceId: 'water-1', projectId: 'water', config: { ...CHECKIN_DEFAULT, name: '喝水', fields: ['done'] },
    startsAt: '2031-04-01T04:00:00Z', opensAt: '2031-04-01T01:00:00Z', endsAt: '2031-04-01T09:00:00Z',
    day: snapshot.date, state: 'open' };
  const items = [{ ...item, id: 'checkin:water-1', title: '喝水', kind: 'checkin', source: 'checkin', href: '/checkin', checkin }];
  let reads = 0, attempts = 0;
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  await page.route(daily, route => route.fulfill({ json: { reports: [] } }));
  await page.route(home, async route => {
    if (++reads === 2) {
      await hold;
      return route.fulfill({ status: 503, json: { error: '合成读取失败' } });
    }
    return route.fulfill({ json: { ...snapshot, items: reads === 1 ? items : [] } });
  });
  await page.route('**/api/checkin/**', route => {
    if (route.request().method() !== 'GET') attempts++;
    return route.abort();
  });
  await page.goto(base + '/');
  const check = page.getByRole('button', { name: '完成打卡：喝水', exact: true });
  await expect(check).toBeEnabled();
  try {
    await page.evaluate(() => window.dispatchEvent(new Event('orbit:data-change')));
    await expect.poll(() => reads).toBe(2);
    await expect(check).toBeDisabled();
  } finally { release(); }
  await expect(page.getByText(/上次读取于/)).toBeVisible();
  await expect(check).toBeDisabled();
  await check.evaluate(button => (button as HTMLButtonElement).click());
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(check).toHaveCount(0);
  await expect(page.getByText(/上次读取于/)).toHaveCount(0);
  expect([reads, attempts]).toEqual([3, 0]);
});

test('a late ranking cannot replace a newer home read', async ({ context, page }) => {
  await setup(context, page, 1440);
  let reads = 0, rankings = 0;
  let release!: () => void, settled!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const done = new Promise<void>(resolve => { settled = resolve; });
  const fresh = { ...item, id: 'fresh', title: '换一本书' };
  await page.route(daily, route => route.fulfill({ json: { reports: [] } }));
  await page.route(home, route => route.fulfill({
    json: ++reads === 1 ? { ...snapshot, aiAvailable: true } : { ...snapshot, items: [fresh] },
  }));
  await page.route(recommended, async route => {
    rankings++;
    await hold;
    try { await route.fulfill({ json: { status: 'ready', items: [{ ...item, title: '旧推荐' }] } }); }
    finally { settled(); }
  });
  await page.goto(base + '/');
  try {
    await expect.poll(() => rankings).toBe(1);
    await expect(card(page)).toContainText(item.title);
    await page.evaluate(() => window.dispatchEvent(new Event('orbit:data-change')));
    await expect(card(page)).toContainText(fresh.title);
  } finally { release(); }
  await done;
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect(card(page)).toContainText(fresh.title);
  await expect(page.getByText('旧推荐')).toHaveCount(0);
  expect([reads, rankings]).toEqual([2, 1]);
});

test('a report error cannot prevent a foreground refresh of the home list', async ({ context, page }) => {
  await setup(context, page, 430);
  let reports = 0, reads = 0, rankings = 0;
  await page.route(daily, route => route.fulfill({ json: ++reports === 1 ? {} : { reports: [] } }));
  await page.route(home, route => route.fulfill({ json: ++reads === 1 ? snapshot : {
    ...snapshot, items: [{ ...item, title: '返前台后的新安排' }], aiAvailable: true,
  } }));
  await page.route(recommended, route => {
    rankings++;
    return route.fulfill({ json: { status: 'ready', items: [item] } });
  });
  await page.goto(base + '/');
  await expect(card(page)).toContainText(item.title);
  await expect(page.getByText(/暂时无法更新日报/)).toBeVisible();
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(card(page)).toContainText('返前台后的新安排');
  await expect(page.getByText(/暂时无法更新日报/)).toHaveCount(0);
  await expect(page.getByRole('button', { name: '刷新首页推荐', exact: true })).toBeEnabled();
  expect([reads, reports, rankings]).toEqual([2, 2, 0]);
});

test('a slow first read leaves the composer available and can be superseded without a second recommendation', async ({ context, page }) => {
  await setup(context, page, 320);
  await page.clock.install({ time: new Date('2031-04-01T04:00:00Z') });
  let reads = 0, rankings = 0, release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  await page.route(daily, route => route.fulfill({ json: { reports: [] } }));
  await page.route(recommended, route => { rankings++; return route.abort(); });
  await page.route(home, async route => {
    if (++reads === 1) {
      await hold;
      return route.fulfill({ json: { ...snapshot, items: [] } });
    }
    return route.fulfill({ json: { ...snapshot, aiAvailable: true } });
  });
  try {
    await page.goto(base + '/');
    await expect.poll(() => reads).toBe(1);
    await page.clock.fastForward(16_000);
    await expect(page.getByText(/首页读取较慢/)).toBeVisible();
    await page.locator('.home-composer input').fill('临时想法');
    await page.getByRole('button', { name: '重试首页' }).click();
    await expect(card(page)).toContainText(item.title);
  } finally { release(); }
  await expect(page.locator('.home-composer input')).toHaveValue('临时想法');
  await expect(card(page)).toContainText(item.title);
  expect([reads, rankings]).toEqual([2, 0]);
});

function walkSlot() {
  const checkin = { instanceId: 'walk-1', projectId: 'walk', config: { ...CHECKIN_DEFAULT, name: '步数', fields: ['number'], required: ['number'] },
    startsAt: '2031-04-01T04:00:00Z', opensAt: '2031-04-01T01:00:00Z', endsAt: '2031-04-01T09:00:00Z',
    day: snapshot.date, state: 'open' };
  const items = [{ ...item, id: 'checkin:walk-1', title: '步数', kind: 'checkin', source: 'checkin', href: '/checkin', checkin }];
  return { checkin, items };
}

test('an open check-in keeps its draft and requires the original time slot after a refresh', async ({ page, context }) => {
  await setup(context, page, 390, 'dark');
  await page.clock.setFixedTime(new Date('2031-04-01T04:00:00Z'));
  const { checkin, items } = walkSlot();
  let reads = 0, attempts = 0, dayReads = 0, release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  await page.route(daily, route => route.fulfill({ json: { reports: [] } }));
  await page.route(home, async route => {
    if (++reads === 2) {
      await hold;
      return route.fulfill({ status: 503, json: {} });
    }
    return route.fulfill({ json: { ...snapshot, items: reads === 1 ? items : [] } });
  });
  await page.route('**/api/checkin/day', route => {
    const row = ++dayReads === 1 ? { ...checkin, instanceId: 'walk-2' } : checkin;
    return route.fulfill({ json: { day: snapshot.date, timezone: snapshot.timezone, today: snapshot.date, instances: [row] } });
  });
  await page.route('**/api/checkin/records', route => { attempts++; return route.abort(); });
  await page.goto(base + '/');
  await page.getByRole('button', { name: '记录打卡：步数' }).click();
  const sheet = page.getByRole('dialog', { name: '步数' });
  const number = sheet.getByRole('spinbutton');
  const save = sheet.getByRole('button', { name: '保存记录' });
  await number.fill('8800');
  try {
    await page.evaluate(() => window.dispatchEvent(new Event('orbit:data-change')));
    await expect.poll(() => reads).toBe(2);
    await expect(save).toBeDisabled();
    await number.press('Enter');
    await sheet.locator('form.checkin-form').evaluate(form => (form as HTMLFormElement).requestSubmit());
  } finally { release(); }
  await sheet.getByRole('button', { name: '重试首页' }).click();
  await expect(sheet).toContainText('未能核对原打卡时段');
  await expect(save).toBeDisabled();
  await expect(number).toHaveValue('8800');
  await diagnosticScreenshot(page, { path: test.info().outputPath('home-record-stale.png'), animations: 'disabled' });
  await sheet.getByRole('button', { name: '重试首页' }).click();
  await expect(save).toBeEnabled();
  await expect(number).toHaveValue('8800');
  expect([reads, dayReads, attempts]).toEqual([4, 2, 0]);
  // The clock can jump before the next render or timer callback.
  await page.clock.setFixedTime(new Date(checkin.endsAt));
  await sheet.locator('form.checkin-form').evaluate(form => (form as HTMLFormElement).requestSubmit());
  await expect(sheet).toContainText('打卡时段已结束');
  await expect(save).toBeDisabled();
  await expect(number).toHaveValue('8800');
  expect(attempts).toBe(0);
});

test('a check-in sheet pauses at its closing instant between minute samples', async ({ page, context }) => {
  await setup(context, page, 320);
  await page.clock.install({ time: new Date('2031-04-01T08:59:30Z') });
  const { items } = walkSlot();
  await page.route(daily, route => route.fulfill({ json: { reports: [] } }));
  await page.route(home, route => route.fulfill({ json: { ...snapshot, items } }));
  await page.goto(base + '/');
  await page.getByRole('button', { name: '记录打卡：步数' }).click();
  const sheet = page.getByRole('dialog', { name: '步数' });
  await sheet.getByRole('spinbutton').fill('1100');
  const save = sheet.getByRole('button', { name: '保存记录' });
  await expect(save).toBeEnabled();
  await page.clock.fastForward(31_000);
  await expect(save).toBeDisabled();
  await expect(sheet).toContainText('打卡时段已结束');
  await expect(sheet.getByRole('spinbutton')).toHaveValue('1100');
});

for (const [width, height, theme, count, reportFirst] of [
  [390, 844, 'light', 1, true], [320, 600, 'dark', 3, false],
  [768, 900, 'light', 3, true], [1440, 900, 'dark', 1, false],
] as const) {
  test('home greeting stays in place across staggered card and report results at ' + width, async ({ context, page }) => {
    await setup(context, page, width, theme);
    await page.setViewportSize({ width, height });
    await page.clock.setFixedTime(new Date('2031-04-01T04:00:00Z'));
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.name));
    let showCards!: () => void, showError!: () => void, showReport!: () => void;
    const cards = new Promise<void>(resolve => { showCards = resolve; });
    const failedReport = new Promise<void>(resolve => { showError = resolve; });
    const retriedReport = new Promise<void>(resolve => { showReport = resolve; });
    let reports = 0, rules = 0;
    await page.route(home, async route => {
      rules++;
      await cards;
      const items = Array.from({ length: count }, (_, index) => ({ ...item, id: 'book' + index }));
      await route.fulfill({ json: { ...snapshot, items } });
    });
    await page.route(daily, async route => {
      if (++reports > 1) {
        await retriedReport;
        return route.fulfill({ json: { reports: [{
          id: 'edition', date: snapshot.date, headline: '合成日报', source: 'local', deliveryStatus: 'RECEIVED',
        }] } });
      }
      await failedReport;
      await route.fulfill({ status: 503, json: { error: '日报暂时不可用' } });
    });
    try {
      await page.goto(base + '/');
      const greeting = page.locator('.home-greeting h1');
      const retry = page.getByRole('button', { name: '重试日报', exact: true });
      const attention = page.getByRole('region', { name: '值得关注' });
      const top = async () => (await greeting.boundingBox())!.y;
      await expect(greeting).toBeVisible();
      await expect.poll(() => [rules, reports]).toEqual([1, 1]);
      const initial = await top();
      let intermediate: number;
      if (reportFirst) {
        showError();
        await expect(retry).toBeVisible();
        await expect(attention).toHaveCount(0);
        intermediate = await top();
        showCards();
      } else {
        showCards();
        await expect(attention).toBeVisible();
        await expect(retry).toHaveCount(0);
        intermediate = await top();
        showError();
      }
      await expect(attention).toBeVisible();
      await expect(retry).toBeVisible();
      await expect(greeting).toBeInViewport();
      await expect(retry).toBeInViewport();
      const withError = await top();
      await diagnosticScreenshot(page, { path: test.info().outputPath('home-report-' + width + '.png'), animations: 'disabled' });
      await retry.click();
      await expect.poll(() => reports).toBe(2);
      await expect(retry).toHaveCount(0);
      await expect(attention).toBeVisible();
      const retrying = await top();
      showReport();
      await expect(attention.getByRole('button', {
        name: '切换到下一条提醒，当前第 1 条，共 ' + (count + 1) + ' 条', exact: true,
      })).toBeVisible();
      await expect(retry).toHaveCount(0);
      const recovered = await top();
      expect(intermediate).toBeCloseTo(initial);
      expect(withError).toBeCloseTo(initial);
      expect(retrying).toBeCloseTo(initial);
      expect(recovered).toBeCloseTo(initial);
      expect([rules, reports]).toEqual([1, 2]);
      expect(errors).toEqual([]);
    } finally { showCards(); showError(); showReport(); }
  });
}
