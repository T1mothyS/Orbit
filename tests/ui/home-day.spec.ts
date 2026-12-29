import { diagnosticScreenshot } from './visual-check';
import { expect, test, type Page } from '@playwright/test';
import { base, setup } from './home-schedule-fixture';

const day = '2032-12-31', next = '2033-01-01';
const timezone = 'Pacific/Kiritimati';

async function open(page: Page) {
  await page.clock.setFixedTime(new Date(day + 'T23:59:58+14:00'));
  let writes = 0;
  await page.route('**/api/daily-reports?limit=1&*', route => route.fulfill({ json: { reports: [] } }));
  await page.route(base + '/api/home', route => route.fulfill({ json: {
    timezone, date: day, aiAvailable: false,
    items: [{ id: 'one', source: 'schedule', title: '读完一章', explanation: '今晚', href: '/today' }],
  } }));
  await page.route(base + '/api/schedules', route => {
    if (route.request().method() !== 'GET') writes++;
    return route.fulfill({ json: { schedules: [] } });
  });
  await page.goto(base + '/');
  await expect(page.getByRole('link', { name: /读完一章/ })).toBeVisible();
  await expect(page.locator('.home-greeting time')).toHaveAttribute('datetime', day);
  return () => writes;
}

async function advance(page: Page) {
  await page.clock.setFixedTime(new Date(next + 'T00:00:01+14:00'));
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
}

async function manual(page: Page) {
  const input = page.getByRole('textbox', { name: '询问 Orbit', exact: true });
  await input.fill('/schedule');
  await page.getByRole('option', { name: /记日程/ }).click();
  await expect(input).toHaveValue('/schedule ');
  await input.press('Enter');
  const editor = page.getByRole('article', { name: '新建日程', exact: true });
  await expect(editor).toBeVisible();
  return editor;
}

test.describe('Home date defaults at the account day boundary', () => {
  test.use({ timezoneId: 'Pacific/Honolulu' });

  test('a new inline schedule follows the visible day even when the cached list is still from yesterday', async ({ context, page }) => {
    await setup(context, page, 320);
    const writes = await open(page);
    await advance(page);
    await expect(page.locator('.home-greeting time')).toHaveAttribute('datetime', next);
    const editor = await manual(page);
    const date = editor.getByRole('textbox', { name: '日程日期' });
    await expect(date).toHaveValue(next);
    await date.scrollIntoViewIfNeeded();
    await expect(date).toBeInViewport();
    await diagnosticScreenshot(page, { path: test.info().outputPath('home-new-day-320.png'), animations: 'disabled' });
    expect(writes()).toBe(0);
  });

  test('visible Home rolls over promptly without a visibility event or a new read', async ({ page, context }) => {
    await setup(context, page, 390);
    await page.clock.install({ time: new Date(day + 'T23:59:35+14:00') });
    let requests = 0;
    await page.route('**/api/daily-reports?limit=1&*', route => route.fulfill({ json: { reports: [] } }));
    await page.route(base + '/api/home', route => {
      requests++;
      return route.fulfill({ json: { date: day, timezone, aiAvailable: false, items: [
        { id: 'one', source: 'schedule', title: '合成计划', explanation: '今晚', href: '/today' },
      ] } });
    });
    await page.goto(base + '/');
    const heading = page.locator('.home-greeting time');
    await expect(heading).toHaveAttribute('datetime', day);
    await page.clock.fastForward(26_000);
    await expect(heading).toHaveAttribute('datetime', next);
    await expect(heading).toContainText('1月1日');
    expect(requests).toBe(1);
  });

  test('a picked day and title stay put while only the today marker moves', async ({ context, page }) => {
    await setup(context, page, 1440, 'dark');
    const writes = await open(page);
    const editor = await manual(page);
    const title = editor.getByRole('textbox', { name: '日程标题' });
    const date = editor.getByRole('textbox', { name: '日程日期' });
    await title.fill('下一章');
    await expect(date).toHaveValue(day);
    await editor.getByRole('button', { name: '选择日程日期' }).click();
    const popup = page.getByRole('dialog', { name: '选择日程日期' });
    const current = popup.getByRole('button', { name: day });
    await expect(current).toBeFocused();
    await expect(current).toHaveAttribute('aria-current', 'date');
    await current.press('ArrowLeft');
    const prior = popup.getByRole('button', { name: '2032-12-30' });
    await expect(prior).toBeFocused();
    await advance(page);
    await expect(popup.getByRole('button', { name: next })).toHaveAttribute('aria-current', 'date');
    await expect(current).not.toHaveAttribute('aria-current', 'date');
    await expect(prior).toBeFocused();
    await expect(date).toHaveValue(day);
    await expect(title).toHaveValue('下一章');
    await diagnosticScreenshot(page, { path: test.info().outputPath('home-existing-day-1440.png'), animations: 'disabled' });
    expect(writes()).toBe(0);
  });
});

test.describe('a home rule refresh after opening an editor', () => {
  test.use({ timezoneId: 'Pacific/Honolulu' });

  test('a cold first read arriving after a manual pick changes only the today marker', async ({ page, context }) => {
    await setup(context, page, 430, 'dark');
    await page.clock.setFixedTime(new Date('2032-12-31T22:30:00+14:00'));
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    let reads = 0;
    await page.route('**/api/daily-reports?limit=1&*', route => route.fulfill({ json: { reports: [] } }));
    await page.route(base + '/api/home', async route => {
      reads++;
      await pending;
      return route.fulfill({ json: { timezone, date: day, aiAvailable: false, items: [] } });
    });
    const chosen = '2032-12-28';
    const editor = page.getByRole('article', { name: '新建日程' });
    const date = editor.getByRole('textbox', { name: '日程日期' });
    const openPicker = editor.getByRole('button', { name: '选择日程日期' });
    const popup = page.getByRole('dialog', { name: '选择日程日期' });
    const button = popup.getByRole('button', { name: chosen });
    try {
      await page.goto(base + '/');
      await expect.poll(() => reads).toBe(1);
      await manual(page);
      await expect(date).toHaveValue('2032-12-30');
      await openPicker.click();
      await button.click();
      await expect(date).toHaveValue(chosen);
      await openPicker.click();
      await expect(button).toBeFocused();
      await expect(popup.getByRole('button', { name: '2032-12-30' })).toHaveAttribute('aria-current', 'date');
    } finally { release(); }
    await expect(popup.getByRole('button', { name: day })).toHaveAttribute('aria-current', 'date');
    await expect(button).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(date).toHaveValue(chosen);
    expect(reads).toBe(1);
  });

  test('the marker follows the latest account timezone without overwriting an open date', async ({ page, context }) => {
    await setup(context, page, 390);
    await page.clock.setFixedTime(new Date('2032-12-31T22:30:00+14:00'));
    const firstDay = '2032-12-30';
    let calls = 0;
    await page.route('**/api/daily-reports?limit=1&*', route => route.fulfill({ json: { reports: [] } }));
    await page.route(base + '/api/home', route => route.fulfill({ json: {
      timezone: ++calls === 1 ? 'Pacific/Honolulu' : timezone, date: calls === 1 ? firstDay : day, aiAvailable: false,
      items: [{ id: 'one', source: 'schedule', title: '读完一章', explanation: '今晚', href: '/today' }],
    } }));
    await page.goto(base + '/');
    await expect(page.getByRole('link', { name: /读完一章/ })).toBeVisible();
    const editor = await manual(page);
    const title = editor.getByRole('textbox', { name: '日程标题' });
    const date = editor.getByRole('textbox', { name: '日程日期' });
    await title.fill('保留原计划');
    await expect(date).toHaveValue(firstDay);
    await editor.getByRole('button', { name: '选择日程日期' }).click();
    const popup = page.getByRole('dialog', { name: '选择日程日期' });
    const selected = popup.getByRole('button', { name: firstDay });
    await expect(selected).toHaveAttribute('aria-current', 'date');
    await page.evaluate(() => window.dispatchEvent(new Event('orbit:data-change')));
    await expect(popup.getByRole('button', { name: day })).toHaveAttribute('aria-current', 'date');
    await expect(selected).toBeFocused();
    await diagnosticScreenshot(page, { path: test.info().outputPath('home-timezone-change-390.png'), animations: 'disabled' });
    await page.keyboard.press('Escape');
    await expect(date).toHaveValue(firstDay);
    await expect(title).toHaveValue('保留原计划');
    expect(calls).toBe(2);
  });
});
