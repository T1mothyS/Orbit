import { test, expect } from '@playwright/test';
import { base, day, entry, list, setup, url } from './calendar-fixture';
import { checkAlert } from './contrast';
import { diagnosticScreenshot } from './visual-check';

for (const source of ['list', 'link']) {
  test('calendar editing uses the selected revision and preserves remote changes from the ' + source, async ({ context, page }) => {
    await setup(context, page);
    const snapshot = { ...entry, location: '书店' };
    const saves: Record<string, unknown>[] = [];
    let reads = 0;
    await page.route(list, route => route.fulfill({ json: { schedules: [entry] } }));
    await page.route(url, route => {
      if (route.request().method() === 'GET') {
        reads++;
        return route.fulfill({ json: { schedule: snapshot, expectedState: 'current' } });
      }
      const changes = route.request().postDataJSON();
      saves.push(changes);
      return route.fulfill({ json: { schedule: { ...snapshot, ...changes } } });
    });
    await page.goto(base + '/schedule?date=' + day + (source === 'link' ? '&schedule=book' : ''));
    const card = page.locator('[data-schedule-id="book"]');
    if (source === 'list') await card.press('Enter');
    await page.getByRole('dialog', { name: entry.title }).getByRole('button', { name: '编辑', exact: true }).click();
    const editor = page.getByRole('dialog', { name: '编辑日程' });
    await editor.getByLabel('日程标题').fill('整理书籍');
    const save = editor.getByRole('button', { name: '保存修改' });
    if (source === 'list') {
      await save.click();
      const accept = editor.getByRole('button', { name: '更新草稿' });
      await expect(accept).toBeVisible();
      expect(saves).toHaveLength(0);
      await accept.click();
    }
    await expect(editor.getByPlaceholder('添加地点')).toHaveValue('书店');
    await save.click();
    await expect(editor).toHaveCount(0);
    expect([reads, saves.length]).toEqual([1, 1]);
    expect(saves[0]).toMatchObject({ expectedState: 'current', location: '书店', title: '整理书籍',
      start_time: entry.start_time, end_time: entry.end_time, reminders: ['17', '30'] });
    await expect(card).toContainText('整理书籍');
  });
}

test('a new calendar item needs a complete receipt or an explicit check against a valid list', async ({ context, page }) => {
  await setup(context, page, 390);
  let posts = 0, checks = 0;
  let saved = entry;
  await page.route(list, route => {
    if (route.request().method() === 'POST') {
      posts++;
      saved = { ...entry, ...route.request().postDataJSON() };
      return route.fulfill({ json: { schedule: { id: 'short' } } });
    }
    if (!posts) return route.fulfill({ json: { schedules: [] } });
    if (++checks === 1) return route.fulfill({ json: { schedules: [{ id: 'partial' }] } });
    return route.fulfill({ json: { schedules: [saved] } });
  });
  await page.goto(base + '/schedule?date=' + day);
  await expect(page.locator('.agenda-day.selected')).toBeVisible();
  await page.getByRole('button', { name: '添加日程', exact: true }).click();
  const editor = page.getByRole('dialog', { name: '新增日程' });
  await editor.getByLabel('日程标题').fill('整理借阅卡');
  const submit = editor.getByRole('button', { name: '添加日程' });
  const verify = editor.getByRole('button', { name: '核对日程' });
  await submit.click();
  await expect(verify).toBeVisible();
  await verify.click();
  await expect(editor.getByRole('alert')).toContainText('暂时无法核对');
  await expect(submit).toHaveCount(0);
  await expect(editor.getByLabel('日程标题')).toHaveValue('整理借阅卡');
  await verify.click();
  await expect(editor).toContainText('找到相似日程');
  await editor.getByRole('button', { name: '已保存，关闭' }).click();
  await expect(editor).toHaveCount(0);
  await expect(page.locator('[data-schedule-id="book"]')).toContainText('整理借阅卡');
  expect([posts, checks]).toEqual([1, 3]);
});

for (const [width, height] of [[320, 520], [667, 320]]) {
  test(`multiple candidates remain readable before declining an uncertain save at ${width}`, async ({ context, page }) => {
    await setup(context, page);
    await page.setViewportSize({ width, height });
    await context.addInitScript(value => localStorage.setItem('theme', value), width === 320 ? 'dark' : 'light');
    let posts = 0;
    const name = '本次手动日程';
    const rows = Array.from({ length: 10 }, (_, n) => ({
      ...entry, id: 'previous-' + n, title: name, notes: '阅读' + n + '，' + 'Q'.repeat(80),
    }));
    await page.route(list, route => {
      if (route.request().method() === 'POST') {
        posts++;
        return route.abort();
      }
      return route.fulfill({ json: { schedules: posts ? rows : [] } });
    });
    await page.goto(base + '/schedule?date=' + day);
    await expect(page.locator('.agenda-day.selected')).toBeVisible();
    await page.getByRole('button', { name: '添加日程', exact: true }).click();
    const editor = page.getByRole('dialog', { name: '新增日程' });
    const title = editor.getByLabel('日程标题');
    await title.fill(name);
    const submit = editor.getByRole('button', { name: '添加日程' });
    await submit.click();
    await editor.getByRole('button', { name: '核对日程' }).click();
    await expect(editor.getByRole('alert')).toContainText('找到相似日程');
    await expect(title).toBeDisabled();
    await expect(submit).toHaveCount(0);
    const panel = editor.locator('.schedule-verification');
    await expect(panel.locator('p')).toHaveCount(10);
    await expect(panel.locator('p').last()).toContainText('阅读9');
    const alert = editor.getByRole('alert');
    await expect(alert).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(panel).toBeFocused();
    await page.keyboard.press('End');
    await expect(panel.locator('p').last()).toBeInViewport();
    const decline = panel.getByRole('button', { name: '都不是本次新增' });
    await decline.focus();
    await page.evaluate(() => document.fonts.ready);
    await diagnosticScreenshot(page, { path: test.info().outputPath(`calendar-review-${width}.png`), animations: 'disabled' });
    await expect(decline).toBeInViewport({ ratio: 1 });
    await expect.poll(() => decline.evaluate(button => {
      const box = button.getBoundingClientRect();
      const bounds = button.parentElement!.getBoundingClientRect();
      return Math.min(bounds.bottom - box.bottom, box.top - bounds.top);
    })).toBeGreaterThanOrEqual(4);
    expect(await panel.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await page.keyboard.press('Shift+Tab');
    await expect(panel).toBeFocused();
    await decline.press('Enter');
    await expect(title).toBeEnabled();
    await expect(title).toBeFocused();
    await expect(title).toBeInViewport({ ratio: 1 });
    await expect(title).toHaveValue(name);
    await expect(submit).toBeEnabled();
    expect(posts).toBe(1);
    await submit.click();
    await expect(alert).toContainText('保存结果待核对');
    await checkAlert(alert, 'calendar editor ' + width);
    expect(posts).toBe(2);
  });
}

test('partial matches cannot establish that a pending creation is absent', async ({ page, context }) => {
  await setup(context, page, 390);
  let posts = 0, reads = 0;
  await page.route(list, route => {
    if (route.request().method() === 'POST') {
      posts++;
      return route.abort();
    }
    if (posts && ++reads === 1) {
      return route.fulfill({ status: 206, json: { schedules: [{ ...entry, start_time: '2030-12-01' }] } });
    }
    return route.fulfill({ json: { schedules: [] } });
  });
  await page.goto(base + '/schedule?date=' + day);
  await expect(page.locator('.agenda-day.selected')).toBeVisible();
  await page.getByRole('button', { name: '添加日程', exact: true }).click();
  const editor = page.getByRole('dialog', { name: '新增日程' });
  await editor.getByLabel('日程标题').fill('查看新书');
  const save = editor.getByRole('button', { name: '添加日程' });
  const check = editor.getByRole('button', { name: '核对日程' });
  await save.click();
  await check.click();
  await expect(editor.getByRole('alert')).toContainText('暂时无法核对');
  await expect(editor.getByLabel('日程标题')).toHaveValue('查看新书');
  await expect(save).toHaveCount(0);
  await check.click();
  await expect(save).toBeEnabled();
  expect([posts, reads]).toEqual([1, 2]);
});
