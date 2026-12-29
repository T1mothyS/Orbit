import { checkAlert } from './contrast';
import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import { fixtureToken } from './auth-fixture';
import { diagnosticScreenshot } from './visual-check';

const base = 'http://127.0.0.1:4187';
const list = base + '/api/schedules';
const day = '2030-11-03';
const row = {
  id: 'autumn', calendar_id: 'personal', type: 'event', title: '车站接人',
  start_time: day + 'T09:00:00', end_time: day + 'T10:30:00',
  all_day: false, is_unscheduled: false, category: 'other', priority: 'medium',
  is_completed: false, is_repeated: false, reminders: [],
};
async function setup(context: BrowserContext, page: Page, width = 1440) {
  const token = await fixtureToken(context, 'preview-guards@example.invalid');
  await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  await page.setViewportSize({ width, height: width < 390 ? 520 : 820 });
}

test('a calendar read failure never masquerades as an empty agenda and a visible retry can recover', async ({ page, context }) => {
  await setup(context, page, 320);
  let calls = 0;
  await page.route(list, route => ++calls === 1
    ? route.fulfill({ status: 503, json: { error: '合成日程不可用' } })
    : route.fulfill({ json: { schedules: [row] } }));
  await page.goto(base + '/schedule?date=' + day);
  const error = page.getByRole('alert').filter({ hasText: '合成日程不可用' });
  await expect(error).toBeVisible();
  await expect(page.locator('.agenda-empty-day')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
  await diagnosticScreenshot(page, { path: test.info().outputPath('agenda-320.png'), animations: 'disabled' });
  const retry = error.getByRole('button', { name: '重新加载' });
  await expect(retry).toBeInViewport({ ratio: 1 });
  await retry.click();
  await expect(error).toHaveCount(0);
  await expect(page.locator('[data-schedule-id="autumn"]')).toContainText(row.title);
  expect(calls).toBe(2);
});

function pause() {
  let finish!: () => void;
  const promise = new Promise<void>(resolve => { finish = resolve; });
  return { finish, promise };
}

test('a late schedule link cannot replace a more recent selection and discard its edit', async ({ page, context }) => {
  await setup(context, page);
  await page.route(list, route => route.fulfill({ json: { schedules: [row] } }));
  const started = pause(), release = pause();
  const url = list + '/late';
  await page.route(url, async route => {
    started.finish();
    await release.promise;
    return route.fulfill({ json: { schedule: { ...row, id: 'late', title: '慢速链接日程' } } });
  });
  const done = Promise.race([page.waitForResponse(url), page.waitForEvent('requestfailed', req => req.url() === url)]);
  try {
    await page.goto(base + '/schedule?date=' + day + '&schedule=late');
    await started.promise;
    await page.locator('[data-schedule-id="autumn"]').press('Enter');
    await page.getByRole('dialog', { name: row.title }).getByRole('button', { name: '编辑', exact: true }).click();
    const heading = page.getByLabel('日程标题', { exact: true });
    await heading.fill('改在西站见面');
    release.finish();
    await done;
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(heading).toHaveValue('改在西站见面');
    await expect(page.getByRole('dialog', { name: '慢速链接日程' })).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(1);
  } finally { release.finish(); }
});

test('a calendar link checks the exact target, offers retry and never displays the wrong row', async ({ page, context }) => {
  await setup(context, page, 390);
  let reads = 0;
  await page.route(list, route => route.fulfill({ json: { schedules: [row] } }));
  await page.route(list + '/autumn', route => ++reads === 1
    ? route.fulfill({ json: { schedule: { ...row, id: 'winter', title: '另一条日程' } } })
    : route.fulfill({ json: { schedule: row } }));
  await page.goto(base + '/schedule?schedule=autumn');
  await expect.poll(() => reads).toBe(1);
  const error = page.getByRole('alert').filter({ hasText: '所选事项不符' });
  await expect(error).toBeVisible();
  await expect(page.getByRole('dialog', { name: '另一条日程' })).toHaveCount(0);
  await error.getByRole('button', { name: '重新打开' }).click();
  await expect(page.getByRole('dialog', { name: row.title })).toBeVisible();
  await expect(error).toHaveCount(0);
  expect(reads).toBe(2);
  await page.keyboard.press('Escape');
  await expect(page.locator('.agenda-day.selected')).toHaveAttribute('data-agenda-date', day);
});

test('the calendar rejects a duplicate id instead of showing a false count or a second action', async ({ page, context }) => {
  await setup(context, page);
  await page.route(list, route => route.fulfill({ json: { schedules: [row, { ...row, title: '同一个编号' }] } }));
  await page.goto(base + '/schedule?date=' + day);
  await expect(page.getByRole('alert').filter({ hasText: '重新加载' })).toBeVisible();
  await expect(page.locator('[data-schedule-id]')).toHaveCount(0);
  await expect(page.locator('.agenda-empty-day')).toHaveCount(0);
});

test('a list response started before a new schedule was saved cannot erase its confirmed row', async ({ page, context }) => {
  await setup(context, page, 768);
  const started = pause(), release = pause();
  let created: typeof row | undefined;
  let posts = 0;
  await page.route(list, async route => {
    if (route.request().method() === 'POST') {
      posts++;
      created = { ...row, ...route.request().postDataJSON() };
      return route.fulfill({ json: { schedule: created } });
    }
    if (created) return route.fulfill({ json: { schedules: [created] } });
    started.finish();
    await release.promise;
    return route.fulfill({ json: { schedules: [] } });
  });
  const old = (req: { url(): string; method(): string }) => req.url() === list && req.method() === 'GET';
  const done = Promise.race([page.waitForResponse(r => old(r.request())), page.waitForEvent('requestfailed', old)]);
  try {
    await page.goto(base + '/schedule?date=' + day);
    await started.promise;
    await page.getByRole('button', { name: '添加日程', exact: true }).click();
    const editor = page.getByRole('dialog', { name: '新增日程' });
    await editor.getByLabel('日程标题').fill('接站后去书店');
    await editor.getByRole('button', { name: '添加日程' }).click();
    await expect(editor).toHaveCount(0);
    release.finish();
    await done;
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(page.locator('[data-schedule-id="autumn"]')).toContainText('接站后去书店');
    expect(posts).toBe(1);
  } finally { release.finish(); }
});

test('a calendar refresh failure identifies the retained list and reconnects without repeating a write', async ({ page, context }) => {
  await setup(context, page, 430);
  let reads = 0, writes = 0;
  await page.route(list, route => {
    if (++reads === 2) return route.fulfill({ status: 503, json: { error: '合成日历暂时不可用' } });
    return route.fulfill({ json: { schedules: [reads === 1 ? row : { ...row, title: '车站接人，西出口' }] } });
  });
  await page.route(list + '/' + row.id + '/toggle', route => {
    writes++;
    return route.fulfill({ status: 400, json: { error: '事项暂不可改' } });
  });
  await page.goto(base + '/schedule?date=' + day);
  const card = page.locator('[data-schedule-id="autumn"]');
  await card.getByRole('button', { name: '标记完成', exact: true }).click();
  await page.getByRole('alert').filter({ hasText: '事项暂不可改' }).getByRole('button', { name: '重新加载' }).click();
  await expect(card).toContainText(row.title);
  const error = page.getByRole('alert').filter({ hasText: '合成日历暂时不可用' });
  await expect(error).toContainText('上次读取于');
  await expect(error.getByRole('button', { name: '重新加载' })).toBeInViewport({ ratio: 1 });
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(card).toContainText('西出口');
  await expect(error).toHaveCount(0);
  expect([reads, writes]).toEqual([3, 1]);
});

test('a new in-page calendar link wins over the date in that same navigation', async ({ context, page }) => {
  await setup(context, page);
  let reads = 0;
  await page.route(list, route => route.fulfill({ json: { schedules: [row] } }));
  await page.route(list + '/autumn', route => {
    reads++;
    return route.fulfill({ json: { schedule: row } });
  });
  await page.goto(base + '/schedule?date=2030-11-01');
  const selected = page.locator('.agenda-day.selected');
  await expect(selected).toHaveAttribute('data-agenda-date', '2030-11-01');
  for (const date of ['2030-11-02', '2030-11-04']) {
    await page.evaluate(value => {
      history.pushState({ idx: history.state.idx + 1, key: value }, '', '/schedule?schedule=autumn&date=' + value);
      dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
    }, date);
    const detail = page.getByRole('dialog', { name: row.title, exact: true });
    await expect(detail).toBeVisible();
    await expect(selected).toHaveAttribute('data-agenda-date', day);
    await page.keyboard.press('Escape');
    await expect(detail).toHaveCount(0);
  }
  expect(reads).toBe(2);
});

test('an explicit selection in the mini calendar stops an earlier link even on the selected day', async ({ context, page }) => {
  await setup(context, page);
  const started = pause(), release = pause();
  const url = list + '/autumn';
  await page.route(list, route => route.fulfill({ json: { schedules: [row] } }));
  await page.route(url, async route => {
    started.finish();
    await release.promise;
    return route.fulfill({ json: { schedule: row } });
  });
  const done = Promise.race([page.waitForResponse(url), page.waitForEvent('requestfailed', req => req.url() === url)]);
  try {
    await page.goto(base + '/schedule?date=' + day + '&schedule=autumn');
    await started.promise;
    await page.locator('.mini-month-grid button.selected').click();
    release.finish();
    await done;
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByText('正在打开日程…')).toHaveCount(0);
  } finally { release.finish(); }
});

for (const theme of ['light', 'dark']) test('calendar read warning contrast and actions in ' + theme, async ({ page, context }) => {
  await setup(context, page, 320);
  await context.addInitScript(mode => localStorage.setItem('theme', mode), theme);
  await page.route(list, route => route.fulfill({ status: 503, json: { error: '日程服务暂未响应，请确认网络已连接后再试。' } }));
  await page.goto(base + '/schedule?date=' + day);
  const alert = page.getByRole('alert').filter({ hasText: '日程服务暂未响应' });
  await expect(alert).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(theme === 'dark');
  await checkAlert(alert, 'calendar ' + theme);
  for (const width of [320, 390, 1440]) {
    await page.setViewportSize({ width, height: width === 320 ? 520 : 844 });
    await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all(document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity)
        .map(a => a.finished.catch(() => {})));
    });
    await expect(alert.getByRole('button', { name: '重新加载' })).toBeInViewport({ ratio: 1 });
    expect(await alert.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await diagnosticScreenshot(page, { path: test.info().outputPath(`calendar-warning-${width}-${theme}.png`), animations: 'disabled' });
  }
});

async function followLink(page: Page, id: string) {
  await page.evaluate(target => {
    history.pushState({ idx: history.state.idx + 1, key: target }, '', '/schedule?schedule=' + target);
    dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
  }, id);
}

test('the second calendar link replaces a read-only detail without closing the first one by hand', async ({ context, page }) => {
  await setup(context, page);
  const second = { ...row, id: 'next', title: '新站接人', start_time: '2030-11-04T09:00:00' };
  const reads: string[] = [];
  await page.route(list, route => route.fulfill({ json: { schedules: [row, second] } }));
  for (const schedule of [row, second]) await page.route(list + '/' + schedule.id, route => {
    reads.push(schedule.id);
    return route.fulfill({ json: { schedule } });
  });
  await page.goto(base + '/schedule?schedule=autumn');
  const previous = page.getByRole('dialog', { name: row.title });
  await expect(previous).toBeVisible();
  await followLink(page, 'next');
  const current = page.getByRole('dialog', { name: second.title });
  await expect(current).toBeVisible();
  await expect(previous).toHaveCount(0);
  await expect(page.locator('.agenda-day.selected')).toHaveAttribute('data-agenda-date', '2030-11-04');
  expect(reads).toEqual(['autumn', 'next']);
  await current.getByRole('button', { name: '编辑', exact: true }).click();
  const title = page.getByLabel('日程标题', { exact: true });
  await title.fill('带伞');
  await followLink(page, 'autumn');
  await expect(page).toHaveURL(/schedule=autumn$/);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(title).toHaveValue('带伞');
  await expect(previous).toHaveCount(0);
  expect(reads).toEqual(['autumn', 'next']);
});

for (const action of ['edit', 'complete']) {
  test('a linked row missing from the earlier snapshot appears after a confirmed ' + action, async ({ context, page }) => {
    await setup(context, page);
    const writes: string[] = [];
    await page.route(list, route => route.fulfill({ json: { schedules: [] } }));
    await page.route(list + '/autumn', route => {
      if (route.request().method() === 'GET') {
        return route.fulfill({ json: { schedule: row, expectedState: 'created-remotely' } });
      }
      writes.push(route.request().method());
      return route.fulfill({ json: { schedule: { ...row, ...route.request().postDataJSON() } } });
    });
    await page.route(list + '/autumn/toggle', route => {
      writes.push(route.request().method());
      return route.fulfill({ json: { schedule: { ...row, is_completed: true } } });
    });
    await page.goto(base + '/schedule?date=' + day);
    await expect(page.locator('.agenda-day.selected .agenda-empty-day')).toBeVisible();
    await followLink(page, 'autumn');
    const detail = page.getByRole('dialog', { name: row.title });
    if (action === 'edit') {
      await detail.getByRole('button', { name: '编辑', exact: true }).click();
      const editor = page.getByRole('dialog', { name: '编辑日程', exact: true });
      await editor.getByLabel('日程标题').fill('去车站东门');
      await editor.getByRole('button', { name: '保存修改', exact: true }).click();
      await expect(editor).toHaveCount(0);
    } else await detail.getByRole('button', { name: '标记完成', exact: true }).click();
    await expect(detail).toHaveCount(0);
    const card = page.locator('[data-schedule-id="autumn"]');
    await expect(card).toHaveCount(1);
    await expect(card).toContainText(action === 'edit' ? '去车站东门' : row.title);
    await expect(card.getByRole('button', { name: action === 'edit' ? '标记完成' : '标记未完成', exact: true })).toBeVisible();
    expect(writes).toEqual([action === 'edit' ? 'PUT' : 'POST']);
  });
}

test.describe('Calendar date navigation', () => {
  test.use({ timezoneId: 'America/New_York' });
  test('a Wednesday count includes the following Sunday night and ends before next Monday', async ({ context, page }) => {
    await setup(context, page);
    const schedules = [
      { ...row, type: 'todo', id: 'monday', start_time: '2030-10-28', all_day: true, end_time: '' },
      { ...row, type: 'todo', id: 'sunday', start_time: '2030-11-04T04:30:00Z', end_time: '' },
      { ...row, type: 'todo', id: 'next', start_time: '2030-11-04T05:00:00Z', end_time: '' },
    ];
    await page.route(list, route => route.fulfill({ json: { schedules, timezone: 'Asia/Tokyo' } }));
    await page.goto(base + '/schedule?date=2030-10-30');
    await page.getByRole('radio', { name: '切换到周视图', exact: true }).click();
    const count = page.locator('.calendar-toolbar-todo');
    await expect(count).toHaveText('本周待办 2 项');
    await expect(page.locator('[data-schedule-id="monday"]')).toBeVisible();
    await page.getByRole('button', { name: '下一周', exact: true }).click();
    await expect(count).toHaveText('本周待办 1 项');
  });

  test('invalid dates in a calendar link cannot move a draft into another month', async ({ context, page }) => {
    await setup(context, page);
    await page.clock.setFixedTime(new Date('2030-04-02T14:00:00Z'));
    await page.route(list, route => route.fulfill({ json: { schedules: [] } }));
    await page.goto(base + '/schedule?date=2030-02-29');
    await expect(page.locator('.agenda-day.selected')).toHaveAttribute('data-agenda-date', '2030-04-02');
    await page.getByRole('button', { name: '添加日程', exact: true }).click();
    await expect(page.getByRole('dialog', { name: '新增日程' }).getByLabel('日期', { exact: true })).toHaveValue('2030-04-02');
  });

  test('the mini calendar preserves a four-digit historical year and moves just one month', async ({ context, page }) => {
    await setup(context, page);
    await page.route(list, route => route.fulfill({ json: { schedules: [] } }));
    await page.goto(base + '/schedule?date=0099-12-23');
    await expect(page.locator('.agenda-day.selected')).toHaveAttribute('data-agenda-date', '0099-12-23');
    const mini = page.locator('.mini-month');
    await expect(mini.locator('.mini-month-grid button.selected')).toHaveCount(1);
    await expect(mini.locator('.mini-month-head strong')).toHaveText(/^0*99年12月$/);
    await mini.getByRole('button', { name: '下个月' }).click();
    await expect(mini.locator('.mini-month-head strong')).toHaveText(/^0*100年1月$/);
    await expect(page.locator('.agenda-day.selected')).toHaveAttribute('data-agenda-date', '0099-12-23');
  });

  test('midnight refreshes agenda and mini-month today while a dated draft stays put', async ({ context, page }) => {
    await setup(context, page);
    await page.clock.setFixedTime(new Date('2030-11-03T03:59:58Z'));
    let loads = 0;
    await page.route(list, route => {
      loads++;
      return route.fulfill({ json: { schedules: [], timezone: 'Asia/Tokyo' } });
    });
    await page.goto(base + '/schedule');
    const today = page.locator('.agenda-day.today');
    const mini = page.locator('.mini-month-grid [aria-current="date"] span');
    await expect(today).toHaveAttribute('data-agenda-date', '2030-11-02');
    await expect(mini).toHaveText('2');
    await page.getByRole('button', { name: '添加日程', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '新增日程' });
    const field = dialog.getByLabel('日程标题');
    await field.fill('明天再整理');
    await page.clock.setFixedTime(new Date('2030-11-03T04:00:02Z'));
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(mini).toHaveText('3');
    await expect(today).toHaveAttribute('data-agenda-date', day);
    await expect(page.locator('.agenda-day.selected')).toHaveAttribute('data-agenda-date', '2030-11-02');
    await expect(field).toHaveValue('明天再整理');
    await expect(field).toBeFocused();
    await expect(dialog.getByLabel('日期', { exact: true })).toHaveValue('2030-11-02');
    expect(loads).toBe(1);
  });
});

test('a visible day advances its clock each minute and retains the selected day after midnight', async ({ page, context }) => {
  await setup(context, page);
  const instant = await page.evaluate(() => new Date('2030-11-02T23:58:00').getTime());
  await page.clock.install({ time: new Date(instant - 30_000) });
  await page.clock.pauseAt(new Date(instant));
  let reads = 0;
  await page.route(list, route => { reads++; return route.fulfill({ json: { schedules: [] } }); });
  await page.goto(base + '/schedule?date=2030-11-02');
  const dayView = page.getByRole('radio', { name: '切换到日视图', exact: true });
  await dayView.press('Enter');
  const marker = page.locator('.calendar-now-marker');
  const position = () => marker.first().evaluate(node => parseFloat(node.parentElement!.style.top));
  await expect(marker).toHaveCount(2);
  expect(await position()).toBeCloseTo(58 * 100 / 60, 2);
  await page.clock.runFor(60_000);
  await expect.poll(position).toBeCloseTo(59 * 100 / 60, 2);
  await page.clock.runFor(60_000);
  await expect(marker).toHaveCount(0);
  await expect(dayView).toBeFocused();
  await expect(page.locator('.mini-month-grid button.selected span')).toHaveText('2');
  await expect(page.locator('.mini-month-grid [aria-current="date"] span')).toHaveText('3');
  expect(reads).toBe(1);
});

test('an occupied editor ignores a different item link without changing the selected week or filters', async ({ context, page }) => {
  await setup(context, page, 1440);
  await page.clock.setFixedTime(new Date('2030-12-28T04:00:00Z'));
  const traffic: string[] = [];
  await page.route(list, route => route.fulfill({ json: { schedules: [row] } }));
  await page.route(list + '/*', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/autumn') && route.request().method() === 'GET') return route.fulfill({ json: { schedule: row } });
    traffic.push(route.request().method() + ' ' + path);
    return route.abort();
  });
  await page.goto(base + '/schedule?date=' + day);
  const week = page.getByRole('radio', { name: '切换到周视图' });
  const life = page.locator('.schedule-left-rail').getByRole('button', { name: '生活', exact: true });
  await week.click();
  await life.click();
  await expect(life).toHaveAttribute('aria-pressed', 'false');
  const item = page.locator('.calendar-week-view [data-schedule-id="autumn"]');
  await item.click();
  await page.getByRole('dialog', { name: row.title }).getByRole('button', { name: '编辑', exact: true }).click();
  const title = page.getByLabel('日程标题', { exact: true });
  await title.fill('留在原周');
  await followLink(page, 'next');
  await expect(page).toHaveURL(/schedule=next$/);
  await page.keyboard.press('Escape');
  const prompt = page.getByRole('dialog', { name: '放弃未保存的修改？' });
  await prompt.getByRole('button', { name: '取消', exact: true }).click();
  await expect(title).toHaveValue('留在原周');
  await page.keyboard.press('Escape');
  await prompt.getByRole('button', { name: '放弃修改' }).click();
  await expect(title).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect.soft(week).toBeChecked({ timeout: 1600 });
  await expect.soft(life).toHaveAttribute('aria-pressed', 'false', { timeout: 1600 });
  await expect(item).toBeVisible({ timeout: 1800 });
  expect(traffic).toEqual([]);
});
