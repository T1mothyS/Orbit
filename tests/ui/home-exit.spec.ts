import { CHECKIN_DEFAULT } from '../../src/utils/checkin';
import { expect, test, type Page } from '@playwright/test';
import { diagnosticScreenshot } from './visual-check';
import { base, setup } from './home-schedule-fixture';
import { answerConfirmation } from './confirmation';

const reset = (page: Page) => page.locator('.home-session-bar').getByRole('button', { name: '首页', exact: true });
const composer = (page: Page) => page.getByRole('textbox', { name: '询问 Orbit', exact: true });

async function card(page: Page, command: string, label: RegExp) {
  const input = composer(page);
  await input.fill('/' + command);
  await page.getByRole('option', { name: label }).click();
  await expect(input).toHaveValue('/' + command + ' ');
  await input.press('Enter');
  await expect(input).toHaveValue('');
}

async function schedule(page: Page) {
  await card(page, 'schedule', /记日程/);
  const title = page.getByRole('textbox', { name: '日程标题' });
  await title.fill('下周一整理笔记');
  return title;
}

test('Home reset keeps drafts from two different cards until discard is confirmed', async ({ page, context }) => {
  await setup(context, page, 320, 'dark');
  let writes = 0;
  page.on('request', req => {
    if (req.method() === 'POST' && /\/api\/(schedules|note-items)$/.test(req.url())) writes++;
  });
  await page.goto(base + '/');
  const title = await schedule(page);
  await card(page, 'note', /速记/);
  const note = page.getByRole('textbox', { name: '速记内容' });
  await note.fill('核对诗集版本\n找到旧版');
  await reset(page).click();
  const dialog = page.getByRole('dialog', { name: '放弃未保存的修改？' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('首页');
  await diagnosticScreenshot(page, { path: test.info().outputPath('home-exit-320-dark.png'), animations: 'disabled' });
  await page.keyboard.press('Escape');
  await expect(reset(page)).toBeFocused();
  await expect(note).toHaveValue('核对诗集版本\n找到旧版');
  await expect(title).toHaveValue('下周一整理笔记');
  await title.clear();
  await answerConfirmation(page, false, () => reset(page).click());
  await expect(note).toHaveValue('核对诗集版本\n找到旧版');
  await answerConfirmation(page, true, () => reset(page).click());
  await expect(note).toHaveCount(0);
  await expect(title).toHaveCount(0);
  await expect(composer(page)).toBeFocused();
  expect(writes).toBe(0);
});

test('Home protects card drafts on dock navigation without guarding a reverted draft', async ({ page, context }) => {
  await setup(context, page, 1440);
  await page.goto(base + '/');
  const title = await schedule(page);
  const target = page.getByRole('navigation', { name: '产品导航' }).getByRole('button', { name: '日程', exact: true });
  await answerConfirmation(page, false, () => target.click());
  await expect(page).toHaveURL(base + '/');
  await expect(title).toHaveValue('下周一整理笔记');
  await title.clear();
  await reset(page).click();
  await expect(title).toHaveCount(0);
  await expect(composer(page)).toBeFocused();
  await schedule(page);
  await answerConfirmation(page, true, () => target.click());
  await expect(page).toHaveURL(base + '/schedule');
});

test('Home restores the same history entry and draft after cancelling browser Back', async ({ page, context }) => {
  await setup(context, page, 390);
  await page.goto(base + '/schedule');
  await page.getByRole('navigation', { name: '产品导航' }).getByRole('button', { name: '首页', exact: true }).click();
  const title = await schedule(page);
  const back = () => page.evaluate(() => window.history.back());
  await answerConfirmation(page, false, back);
  await expect(page).toHaveURL(base + '/');
  await expect(title).toHaveValue('下周一整理笔记');
  await answerConfirmation(page, true, back);
  await expect(page).toHaveURL(base + '/schedule');
  await page.goForward();
  await expect(page).toHaveURL(base + '/');
  await expect(page.locator('.home-session-bar')).toHaveCount(0);
  await expect(composer(page)).toBeVisible();
});

test('Home does not silently lose the name transferred to a reminder card', async ({ page, context }) => {
  await setup(context, page, 768);
  await page.goto(base + '/');
  await composer(page).fill('/reminder 读书笔记');
  await composer(page).press('Enter');
  const name = page.getByRole('textbox', { name: /任务名称/ });
  await expect(name).toHaveValue('读书笔记');
  await answerConfirmation(page, false, () => reset(page).click());
  await expect(name).toHaveValue('读书笔记');
  await answerConfirmation(page, true, () => reset(page).click());
  await expect(name).toHaveCount(0);
});

test('an inline check-in can still discard just its own input', async ({ page, context }) => {
  await setup(context, page, 390);
  const now = new Date('2032-03-01T04:00:00Z');
  await page.clock.setFixedTime(now);
  const date = '2032-03-01';
  const config = { ...CHECKIN_DEFAULT, name: '步行', fields: ['number'], required: ['number'], unit: '步' };
  const slot = { instanceId: 'walk.' + date + '.1200', day: date, projectId: 'walk', config,
    state: 'open', opensAt: '2032-02-29T16:00:00.000Z', endsAt: date + 'T16:00:00.000Z', startsAt: now.toISOString() };
  const writes: string[] = [];
  page.on('request', request => {
    if (request.url().includes('/api/checkin/') && request.method() !== 'GET') writes.push(request.method());
  });
  await page.route(base + '/api/checkin/day', route => route.fulfill({ json: {
    day: date, today: date, oldest: '2032-02-24', timezone: 'Asia/Shanghai', instances: [slot], adHoc: [],
  } }));
  await page.goto(base + '/');
  await composer(page).fill('/checkin 步行');
  await composer(page).press('Enter');
  const checkin = page.getByRole('article', { name: '今日可打卡' });
  await checkin.getByRole('button', { name: '记录', exact: true }).click();
  const field = checkin.getByRole('spinbutton');
  await field.fill('8300');
  await answerConfirmation(page, false, () => reset(page).click());
  await expect(field).toHaveValue('8300');
  await checkin.getByRole('button', { name: '取消', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '放弃打卡记录的修改？' });
  await dialog.getByRole('button', { name: '放弃修改' }).click();
  await expect(field).toHaveCount(0);
  await reset(page).click();
  await expect(checkin).toHaveCount(0);
  expect(writes).toEqual([]);
});

test('a failed long note is still a draft after submitting, including direct note commands', async ({ context, page }) => {
  await setup(context, page, 430);
  let posts = 0;
  await page.route(base + '/api/note-items', route => {
    if (route.request().method() !== 'POST') return route.continue();
    posts++;
    return route.fulfill({ status: 422, json: { error: '请修改合成正文' } });
  });
  await page.goto(base + '/');
  await composer(page).fill('@记事 修改摘要');
  await composer(page).press('Enter');
  const edit = page.getByRole('button', { name: '编辑正文' });
  await expect(edit).toBeVisible();
  await answerConfirmation(page, false, () => reset(page).click());
  await edit.click();
  await expect(page.getByRole('textbox', { name: '速记内容' })).toHaveValue('修改摘要');
  expect(posts).toBe(1);
});

test('Home treats an unfinished date as a draft until the original day is restored', async ({ page, context }) => {
  await setup(context, page, 390);
  let writes = 0;
  page.on('request', request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/schedules') writes++;
  });
  await page.goto(base + '/');
  await card(page, 'schedule', /记日程/);
  const date = page.getByRole('textbox', { name: '日程日期', exact: true });
  const original = await date.inputValue();
  await date.fill('2032-04-');
  await expect(date).toHaveAttribute('aria-invalid', 'true');
  await answerConfirmation(page, false, () => reset(page).click());
  await expect(date).toHaveValue('2032-04-');
  await date.fill(original);
  await reset(page).click();
  await expect(date).toHaveCount(0);
  await expect(composer(page)).toBeFocused();
  expect(writes).toBe(0);
});

for (const [chunk, command, loading, discard] of [
  ['AiSchedulePanel', '@记事 手写提纲', '正在打开对话…', true],
  ['ReminderPage', '/reminder 手写提纲', '正在打开表单…', false],
] as const) {
  test(`Home owns transferred text while ${chunk} is loading`, async ({ page, context }) => {
    await setup(context, page, 390);
    let release!: () => void;
    const load = new Promise<void>(resolve => { release = resolve; });
    let waiting = false, posts = 0;
    await page.route(`**/assets/${chunk}-*.js`, async route => {
      waiting = true;
      await load;
      return route.continue();
    });
    await page.route(base + '/api/note-items', route => {
      if (route.request().method() !== 'POST') return route.continue();
      posts++;
      return route.fulfill({ status: 422, json: { error: '本测试不可提交' } });
    });
    await page.goto(base + '/');
    await composer(page).fill(command);
    await composer(page).press('Enter');
    try {
      await expect(composer(page)).toHaveValue('');
      await expect.poll(() => waiting).toBe(true);
      await expect(page.getByText(loading, { exact: true })).toBeVisible();
      await answerConfirmation(page, discard, () => reset(page).click());
    } finally { release(); }
    if (discard) {
      await expect(reset(page)).toHaveCount(0);
      // Another command waits for the same chunk, making late submissions observable.
      await card(page, 'schedule', /记日程/);
      await expect(page.getByRole('textbox', { name: '日程标题' })).toBeVisible();
      await expect(page.getByText('手写提纲', { exact: false })).toHaveCount(0);
      await reset(page).click();
    } else {
      const field = page.getByRole('textbox', { name: /任务名称/ });
      await expect(field).toHaveValue('手写提纲');
      await answerConfirmation(page, false, () => reset(page).click());
      await field.clear();
      await reset(page).click();
    }
    await expect(composer(page)).toBeFocused();
    expect(posts).toBe(0);
  });
}

test('Home reminder drafts compare submitted values, protecting invalid offsets', async ({ page, context }) => {
  await setup(context, page, 768);
  await page.goto(base + '/');
  await card(page, 'reminder', /周期提醒/);
  const name = page.getByRole('textbox', { name: /任务名称/ });
  await name.fill('   ');
  await page.getByText('更多设置', { exact: true }).click();
  const offsets = page.getByRole('textbox', { name: '提前提醒天数', exact: true });
  await expect(offsets).toHaveValue('7,1');
  await offsets.fill('7,x');
  await answerConfirmation(page, false, () => reset(page).click());
  await expect(offsets).toHaveValue('7,x');
  await offsets.fill('7，1');
  await reset(page).click();
  await expect(name).toHaveCount(0);
  await expect(composer(page)).toBeFocused();
});

test('cancelling Home navigation from the closed account drawer restores the menu button', async ({ page, context }) => {
  await setup(context, page, 390);
  await page.goto(base + '/');
  const title = await schedule(page);
  const menu = page.getByRole('button', { name: '个人菜单', exact: true });
  await menu.click();
  const drawer = page.getByRole('dialog', { name: '个人菜单' });
  await answerConfirmation(page, false, async () => {
    await drawer.getByRole('button', { name: '周期提醒', exact: true }).click();
    await expect(drawer).toHaveCount(0);
  });
  await expect(title).toHaveValue('下周一整理笔记');
  await expect(menu).toBeFocused();
});
