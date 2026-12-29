import { expect, test, type Page } from '@playwright/test';
import { checkVisual } from './visual-check';

const gallery = '/dev/ui?view=primitives';

test.beforeEach(async ({ context }) => {
  await context.route('**/*', route => new URL(route.request().url()).origin === 'http://127.0.0.1:4196' ? route.continue() : route.abort());
});

async function open(page: Page, width = 1440, height = 900) {
  await page.setViewportSize({ width, height });
  await page.goto(gallery);
  await expect(page.getByRole('heading', { name: '交互组合验收' })).toBeVisible();
}

test('date range constrains keyboard, calendar buttons, shortcuts and direct input', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-08T12:00:00'));
  await open(page);
  const field = page.getByRole('textbox', { name: '限日期范围示例', exact: true });
  await field.fill('2026-12-06');
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByText('日期不能早于 2026-12-07', { exact: true })).toBeVisible();
  await field.fill('2026-12-09');
  await expect(page.getByText('日期不能晚于 2026-12-08', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '选择限日期范围示例' }).click();
  const picker = page.getByRole('dialog', { name: '选择限日期范围示例' });
  const last = picker.getByRole('button', { name: '2026-12-08', exact: true });
  const first = picker.getByRole('button', { name: '2026-12-07', exact: true });
  await expect(last).toBeFocused();
  await expect(picker.getByRole('button', { name: '2026-12-06', exact: true })).toBeDisabled();
  await expect(picker.getByRole('button', { name: '2026-12-09', exact: true })).toBeDisabled();
  await expect(picker.getByRole('button', { name: '明天', exact: true })).toBeDisabled();
  await expect(picker.getByRole('button', { name: '今天', exact: true })).toBeEnabled();
  await expect(picker.getByRole('button', { name: '上个月' })).toBeDisabled();
  await expect(picker.getByRole('button', { name: '下个月' })).toBeDisabled();
  await last.press('ArrowRight');
  await expect(last).toBeFocused();
  await expect(picker.getByRole('status')).toHaveText('日期不能晚于 2026-12-08');
  await last.press('ArrowLeft');
  await expect(first).toBeFocused();
  await first.press('ArrowUp');
  await expect(first).toBeFocused();
  await expect(picker.getByRole('status')).toHaveText('日期不能早于 2026-12-07');
  await first.press('Enter');
  await expect(picker).toBeHidden();
  await expect(field).toHaveValue('2026-12-07');
  await expect(field).not.toHaveAttribute('aria-invalid', 'true');
});

test('disclosure is a whole button and long values stay inside the row', async ({ page }) => {
  await open(page, 390, 844);
  const disclosure = page.getByRole('button', { name: /显示范围/ });
  await expect(disclosure).toContainText('粤海街道科技园');
  await disclosure.click({ position: { x: 30, y: 20 } });
  await expect(page.getByRole('status').filter({ hasText: '已打开显示范围示例' })).toBeVisible();
  await page.reload();
  await disclosure.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('status').filter({ hasText: '已打开显示范围示例' })).toBeVisible();
  const value = disclosure.locator('.oui-setting-value');
  expect(await value.evaluate(element => element.scrollWidth > element.clientWidth && getComputedStyle(element).textOverflow === 'ellipsis')).toBe(true);
  expect((await disclosure.boundingBox())!.height).toBeGreaterThanOrEqual(48);
  expect((await disclosure.boundingBox())!.height).toBeLessThanOrEqual(56);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  const alerts = page.getByRole('switch', { name: '接收提醒' });
  await alerts.click();
  await expect(page.getByRole('button', { name: /^提醒时间/ })).toBeDisabled();
});

test('mobile clock wheels start centered, scroll independently and write only on completion', async ({ page }) => {
  await open(page, 390, 844);
  const row = page.getByRole('button', { name: /^提醒时间/ });
  const time = page.getByRole('dialog', { name: '提醒时间选择' });
  await row.click();
  await expect(time).toBeVisible();
  await expect.poll(async () => { const rect = (await time.boundingBox())!; return rect.y + rect.height; }).toBeCloseTo(844, 0);
  const hours = time.getByRole('listbox', { name: '提醒时间：小时' });
  const minutes = time.getByRole('listbox', { name: '提醒时间：分钟' });
  await expect(hours.getByRole('option', { name: '09', selected: true })).toBeVisible();
  await expect(minutes.getByRole('option', { name: '37', selected: true })).toBeVisible();
  const center = async () => minutes.evaluate(list => {
    const bounds = list.getBoundingClientRect(), option = list.querySelector('[aria-selected=true]')!.getBoundingClientRect();
    return Math.abs((bounds.top + bounds.bottom - option.top - option.bottom) / 2);
  });
  await expect.poll(center).toBeLessThan(2);
  await minutes.hover();
  await page.mouse.wheel(0, 132);
  await expect(minutes.getByRole('option', { name: '40', selected: true })).toBeVisible();
  await expect.poll(center).toBeLessThan(2);
  await expect(hours.getByRole('option', { name: '09', selected: true })).toBeVisible();
  await time.getByRole('button', { name: '取消' }).click();
  await expect(time).toBeHidden();
  await expect(row).toContainText('09:37');
  await expect(row).toBeFocused();

  await row.click();
  await expect(minutes.getByRole('option', { name: '37', selected: true })).toBeVisible();
  await hours.press('End');
  await minutes.press('End');
  await time.getByRole('button', { name: '完成' }).click();
  await expect(time).toBeHidden();
  await expect(row).toContainText('23:59');

  await row.click();
  await time.getByRole('button', { name: '直接输入' }).click();
  const direct = time.getByRole('textbox', { name: '输入提醒时间' });
  await direct.fill('24:00');
  await expect(direct).toHaveAttribute('aria-invalid', 'true');
  await expect(time.getByRole('button', { name: '完成' })).toBeDisabled();
  await direct.fill('06:47');
  await time.getByRole('button', { name: '关闭提醒时间选择' }).click();
  await expect(time).toBeHidden();
  await expect(row).toContainText('23:59');

  await row.click();
  await time.getByRole('button', { name: '直接输入' }).click();
  await direct.fill('06:47');
  await direct.press('Enter');
  await expect(time).toBeHidden();
  await expect(row).toContainText('06:47');
});

test.describe('wide screens with a coarse pointer', () => {
  test.use({ hasTouch: true });
  test('use bottom sheets and retain full touch targets', async ({ page }) => {
    await open(page, 1024, 800);
    expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
    const icon = (await page.getByRole('button', { name: '试听提醒', exact: true }).boundingBox())!;
    expect(Math.min(icon.width, icon.height)).toBeGreaterThanOrEqual(44);
    await page.getByRole('button', { name: /^提醒时间/ }).tap();
    const sheet = page.getByRole('dialog', { name: '提醒时间选择', exact: true });
    await expect(sheet.getByRole('button', { name: '完成' })).toBeVisible();
    await expect.poll(async () => { const rect = (await sheet.boundingBox())!; return rect.y + rect.height; }).toBeCloseTo(800, 0);
    await sheet.getByRole('button', { name: '取消' }).tap();
    await expect(sheet).toBeHidden();
  });
});

test('desktop input blocks an invalid time and the compact popover accepts keyboard actions', async ({ page }) => {
  await open(page);
  const time = page.getByRole('textbox', { name: '手动时间' });
  const row = page.getByRole('button', { name: /^提醒时间/ });
  await time.fill('18:43');
  await expect(row).toContainText('18:43');
  await time.fill('29:79');
  await time.press('Enter');
  await expect(time).toHaveAttribute('aria-invalid', 'true');
  await expect(row).toContainText('18:43');

  const trigger = page.getByRole('button', { name: '选择手动时间' });
  await trigger.press('Space');
  const popup = page.getByRole('group', { name: '手动时间选择', exact: true });
  const hour = popup.getByRole('listbox', { name: /小时/ });
  const minute = popup.getByRole('listbox', { name: /分钟/ });
  await expect(popup).toBeInViewport({ ratio: 1 });
  await expect(hour).toBeFocused();
  await hour.press('End');
  await hour.press('Space');
  await expect(minute).toBeFocused();
  await minute.press('End');
  await minute.press('Enter');
  await expect(popup.getByRole('button', { name: '确定' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(popup).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect(row).toContainText('18:43');
  await time.press('ArrowDown');
  await expect(popup).toBeVisible();
  await popup.getByRole('button', { name: '确定' }).click();
  await expect(time).toHaveValue('18:43');
  await expect(time).not.toHaveAttribute('aria-invalid', 'true');
});

for (const width of [390, 1440]) {
  test(`${width}: dates use shortcuts, date grid, keyboard and valid local strings`, async ({ page }) => {
    await page.clock.setFixedTime(new Date(2026, 11, 8, 12));
    await open(page, width, width === 390 ? 844 : 900);
    const field = page.getByRole('textbox', { name: '计划日期', exact: true });
    const fieldHeight = (await field.boundingBox())!.height;
    expect(fieldHeight).toBeGreaterThanOrEqual(width === 390 ? 44 : 36);
    expect(fieldHeight).toBeLessThanOrEqual(width === 390 ? 48 : 40);
    const trigger = page.getByRole('button', { name: '选择计划日期', exact: true });
    await trigger.click();
    const picker = page.getByRole('dialog', { name: '选择计划日期', exact: true });
    await picker.getByRole('button', { name: '明天', exact: true }).click();
    await expect(field).toHaveValue('2026-12-09');
    await expect(picker).toBeHidden();
    await trigger.click();
    await picker.getByRole('button', { name: '上个月' }).click();
    await picker.getByRole('button', { name: '2026-11-20' }).click();
    await expect(field).toHaveValue('2026-11-20');
    await field.fill('2026-02-30');
    await field.press('Enter');
    await expect(field).toHaveAttribute('aria-invalid', 'true');
    await trigger.click();
    const active = picker.getByRole('button', { name: '2026-11-20' });
    await active.focus();
    await active.press('ArrowRight');
    await expect(picker.getByRole('button', { name: '2026-11-21' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(field).toHaveValue('2026-11-21');
    await field.fill('2024-02-29');
    await expect(field).not.toHaveAttribute('aria-invalid', 'true');
    await trigger.click();
    await expect(picker.getByRole('gridcell', { selected: true })).toContainText('29');
    await picker.getByRole('button', { name: '清除日期' }).click();
    await expect(field).toHaveValue('');

    const startDate = page.getByRole('textbox', { name: '开始日期', exact: true });
    const startTime = page.getByRole('textbox', { name: '开始时间', exact: true });
    await startDate.fill('2027-01-15');
    await startTime.fill('21:57');
    await expect(startDate).toHaveValue('2027-01-15');
    await expect(startTime).toHaveValue('21:57');
    await startTime.fill('21:99');
    await expect(startTime).toHaveAttribute('aria-invalid', 'true');
  });
}

test('city search filters, selects by keyboard, clears and reports no matches', async ({ page }) => {
  await open(page);
  const trigger = page.getByRole('button', { name: /提醒城市/ });
  await trigger.click();
  const picker = page.getByRole('dialog', { name: '提醒城市', exact: true });
  const search = picker.getByRole('searchbox', { name: '搜索提醒城市' });
  await expect(search).toBeFocused();
  await search.fill('上海');
  await expect(picker.getByRole('option')).toHaveCount(1);
  await search.press('ArrowDown');
  await picker.getByRole('listbox').press('Enter');
  await expect(trigger).toContainText('上海');
  await expect(trigger).toBeFocused();
  await trigger.click();
  await expect(picker.getByRole('option', { name: '上海', selected: true })).toBeVisible();
  await search.fill('没有这样的城市');
  await expect(picker.getByText('没有匹配的结果')).toBeVisible();
  await picker.getByRole('button', { name: '清除搜索' }).click();
  await expect(search).toBeFocused();
  await expect(search).toHaveValue('');
  await picker.getByRole('button', { name: '清除选择' }).click();
  await expect(trigger).toContainText('选择城市');
});

test('async multi-select exposes loading, retry, selection and clear', async ({ page }) => {
  await open(page, 390, 844);
  await page.getByRole('button', { name: /异步城市多选/ }).click();
  const picker = page.getByRole('dialog', { name: '异步城市多选', exact: true });
  const search = picker.getByRole('searchbox');
  await search.fill('深圳');
  await expect(picker.getByText('正在查找选项…')).toBeVisible();
  await expect(picker.getByRole('alert')).toContainText('搜索失败');
  await picker.getByRole('button', { name: '重试搜索' }).click();
  await expect(search).toHaveValue('深圳');
  await picker.getByRole('option', { name: '深圳', exact: true }).click();
  await expect(picker.getByRole('option', { name: '深圳', exact: true, selected: true })).toBeVisible();
  await expect(picker.getByRole('button', { name: '移除上海' })).toBeVisible();
  await picker.getByRole('button', { name: '清除选择' }).click();
  await expect(picker.getByRole('option', { selected: true })).toHaveCount(0);
  await picker.getByRole('button', { name: '完成' }).click();
  await expect(picker).toBeHidden();
});

for (const draftMode of ['local', 'controlled']) {
  test(`${draftMode} tag toggles preserve both drafts and custom tags validate independently`, async ({ page }) => {
    await open(page, 390, 844);
    if (draftMode === 'controlled') await page.goto(`${gallery}&tagDraft=controlled`);
    const tags = page.getByRole('group', { name: '提醒标签', exact: true });
    const draft = tags.getByRole('textbox', { name: '自定义标签' });
    const memo = page.getByRole('textbox', { name: '备注' });
    const note = '备注第一行\n第二行仍保持原样  😀';
    await draft.fill('自定义草稿  😀');
    await memo.fill(note);
    for (const label of ['日常', '工作', '日常', '出行', '工作', '阅读']) {
      await tags.getByRole('button', { name: label, exact: true }).click();
      await expect(draft).toHaveValue('自定义草稿  😀');
      await expect(memo).toHaveValue(note);
    }
    await draft.press('Enter');
    await expect(tags.getByRole('button', { name: '移除标签 自定义草稿  😀' })).toBeVisible();
    await expect(draft).toHaveValue('');
    await tags.getByRole('button', { name: '日常', exact: true }).click();
    await expect(tags.getByRole('alert')).toContainText('最多可选 3 个标签');
    await tags.getByRole('button', { name: '移除标签 出行' }).click();
    await draft.fill('超过十二位自定义标签的验证用例');
    await tags.getByRole('button', { name: '添加', exact: true }).click();
    await expect(tags.getByRole('alert')).toContainText('最多可输入 12 个字符');
    await expect(draft).toHaveValue('超过十二位自定义标签的验证用例');
    await expect(memo).toHaveValue(note);
  });
}

for (const width of [390, 1440]) {
  test(`${width}: trigger-only date picker commits and clears without an input`, async ({ page }) => {
    await open(page, width, width === 390 ? 844 : 900);
    const trigger = page.getByRole('button', { name: /^下次提醒日期/ });
    const picker = page.getByRole('dialog', { name: '选择下次提醒日期', exact: true });
    await expect(page.getByRole('textbox', { name: '下次提醒日期', exact: true })).toHaveCount(0);
    await trigger.press('Enter');
    await expect(picker).toBeVisible();
    await picker.getByRole('button', { name: '今天', exact: true }).click();
    await expect(picker).toBeHidden();
    await expect(trigger).toHaveText(/\d{4}-\d{2}-\d{2}/);
    await expect(trigger).toBeFocused();
    await trigger.click();
    const clear = picker.getByRole('button', { name: '清除日期', exact: true });
    await expect(clear).toHaveCSS('text-decoration-line', 'none');
    await clear.click();
    await expect(picker).toBeHidden();
    await expect(trigger).toContainText('选择日期');
  });
}

test('soft circle has an accessible name, a full touch target and a 36px face', async ({ page }) => {
  await open(page, 390, 844);
  const icon = page.getByRole('button', { name: '试听提醒', exact: true });
  const rect = (await icon.boundingBox())!;
  expect(rect.width).toBeGreaterThanOrEqual(44);
  expect(rect.height).toBeGreaterThanOrEqual(44);
  const face = (await icon.locator('.oui-icon-face').boundingBox())!;
  expect([face.width, face.height]).toEqual([36, 36]);
  await icon.click({ position: { x: 2, y: 22 } });
  await expect(page.getByText('已试听示例提醒')).toBeVisible();
  const loading = page.getByRole('button', { name: '提醒动作加载中' });
  await expect(loading).toHaveAttribute('aria-busy', 'true');
  await expect(loading).toBeDisabled();
  await loading.scrollIntoViewIfNeeded();
  await checkVisual(page, 'w11-loading-icon-390.png', false, false);
  const loadingFace = loading.locator('.oui-icon-face');
  await expect(loadingFace.locator('.oui-spinner')).toBeVisible();
  const rendered = await loadingFace.evaluate(face => {
    const rect = face.getBoundingClientRect(), style = getComputedStyle(face);
    return { width: rect.width, height: rect.height, radius: parseFloat(style.borderRadius), fill: style.backgroundColor };
  });
  expect([rendered.width, rendered.height]).toEqual([36, 36]);
  expect(rendered.radius).toBeGreaterThanOrEqual(18);
  expect(rendered.fill).not.toMatch(/^(transparent|rgba\(0, 0, 0, 0\))$/);
});

test('closing a popover does not steal focus from the next picker or input', async ({ page }) => {
  await open(page);
  const timeTrigger = page.getByRole('button', { name: /^提醒时间/ });
  const cityTrigger = page.getByRole('button', { name: /^提醒城市/ });
  const time = page.getByRole('dialog', { name: '提醒时间选择', exact: true });
  const timePopup = page.locator('.oui-picker-popover').filter({ hasText: '提醒时间选择' });
  await timeTrigger.click();
  await expect(time.getByRole('listbox', { name: /小时/ })).toBeFocused();
  const timeExit = await timePopup.elementHandle();
  await page.keyboard.press('Escape');
  await cityTrigger.click({ position: { x: 40, y: 20 } });
  const search = page.getByRole('searchbox', { name: '搜索提醒城市' });
  await expect.poll(() => timeExit!.evaluate(element => !element.isConnected)).toBe(true);
  await checkVisual(page, 'w11-focus-to-city-1440.png', false, false);
  await expect(search).toBeFocused();

  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: '提醒城市', exact: true })).toBeHidden();
  const invalid = page.getByRole('textbox', { name: '日期错误示例' });
  const asyncTrigger = page.getByRole('button', { name: /异步城市多选/ });
  await asyncTrigger.click();
  await expect(page.getByRole('searchbox', { name: '搜索异步城市多选' })).toBeFocused();
  const asyncExit = await page.locator('.oui-picker-popover').filter({ hasText: '异步城市多选' }).elementHandle();
  await page.keyboard.press('Escape');
  await invalid.focus();
  await expect.poll(() => asyncExit!.evaluate(element => !element.isConnected)).toBe(true);
  await checkVisual(page, 'w11-focus-to-invalid-1440.png', false, false);
  await expect(invalid).toBeFocused();
  expect(await invalid.evaluate(input => input.matches(':focus-visible'))).toBe(true);
});

for (const width of [390, 1440]) {
  test(`${width}: picker search has a single focus halo with room on every side`, async ({ page }) => {
    await open(page, width, width === 390 ? 844 : 900);
    await page.getByRole('button', { name: /^提醒城市/ }).click();
    const popup = page.getByRole('dialog', { name: '提醒城市', exact: true });
    const search = popup.getByRole('searchbox');
    await expect(search).toBeFocused();
    await expect(popup).not.toHaveAttribute('data-starting-style', '');
    await expect(popup).toBeInViewport({ ratio: 1 });
    await checkVisual(page, `w11-search-halo-${width}.png`, false, false);
    const focus = await search.evaluate(input => {
      const style = getComputedStyle(input);
      const rect = input.getBoundingClientRect();
      const scroller = input.closest('.oui-popup-body, .oui-popover')!.getBoundingClientRect();
      return {
        outline: style.outlineStyle, shadow: style.boxShadow,
        gap: Math.min(rect.left - scroller.left, rect.top - scroller.top, scroller.right - rect.right, scroller.bottom - rect.bottom),
      };
    });
    expect(focus.outline).toBe('none');
    expect(focus.shadow).not.toBe('none');
    expect(focus.gap).toBeGreaterThanOrEqual(3);
  });
}

test('segmented control moves focus and selection, skips disabled options, and respects reduced motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page);
  const control = page.getByRole('group', { name: '提醒频率' });
  const first = control.getByRole('button', { name: '每天' });
  const weekdays = control.getByRole('button', { name: '工作日' });
  await expect(first).toHaveAttribute('aria-pressed', 'true');
  await first.press('ArrowRight');
  await expect(weekdays).toBeFocused();
  await expect(weekdays).toHaveAttribute('aria-pressed', 'true');
  await weekdays.press('ArrowRight');
  await expect(first).toBeFocused();
  await expect(control.getByRole('button', { name: '自定义' })).toBeDisabled();
  const indicator = control.locator('.oui-segmented-indicator');
  expect(await indicator.evaluate(el => getComputedStyle(el).transitionDuration)).toBe('0s');
  await expect(indicator).toHaveCSS('transition-property', 'transform');
  await control.evaluate(element => { element.setAttribute('dir', 'rtl'); });
  await first.press('ArrowLeft');
  await expect(weekdays).toBeFocused();
  const [marker, selected] = await Promise.all([indicator.boundingBox(), weekdays.boundingBox()]);
  expect(marker!.x).toBeCloseTo(selected!.x, 0);
  expect(marker!.width).toBeCloseTo(selected!.width, 0);
});

for (const [width, height] of [[390, 844], [1440, 900]]) {
  for (const theme of ['light', 'dark']) {
    test(`evidence ${width} ${theme} — rendered interactive states`, async ({ page }) => {
      const errors: string[] = [];
      const api: string[] = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
      page.on('request', request => { if (new URL(request.url()).pathname.startsWith('/api/')) api.push(request.url()); });
      await page.addInitScript(value => localStorage.setItem('theme', value), theme);
      await open(page, width, height);
      await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /\bdark\b/ : /^(?!.*\bdark\b).*$/);
      const shot = (name: string) => page.screenshot({
        path: test.info().outputPath('batch-1', `${width}-${theme}-${name}.png`), animations: 'disabled',
      });
      await shot('first');
      await page.getByRole('button', { name: /^提醒时间/ }).click();
      const time = page.getByRole('dialog', { name: '提醒时间选择', exact: true });
      await expect(time).toBeInViewport({ ratio: 1 });
      await expect(time).not.toHaveAttribute('data-starting-style', '');
      await shot(width === 390 ? 'clock-sheet' : 'clock-popover');
      await page.keyboard.press('Escape');
      await expect(page.getByRole('group', { name: '提醒时间选择', exact: true })).toBeHidden();
      await page.getByRole('button', { name: /提醒城市/ }).click();
      await page.getByRole('searchbox', { name: '搜索提醒城市' }).fill('深圳');
      await expect(page.getByRole('option', { name: '深圳', exact: true })).toBeVisible();
      await expect(page.getByRole('dialog', { name: '提醒城市', exact: true })).toBeInViewport({ ratio: 1 });
      await shot('search-open');
      await page.keyboard.press('Escape');
      const asyncTrigger = page.getByRole('button', { name: /异步城市多选/ });
      await asyncTrigger.click();
      await page.getByRole('searchbox', { name: '搜索异步城市多选' }).fill('深圳');
      await expect(page.getByRole('alert')).toContainText('搜索失败');
      await expect(page.getByRole('dialog', { name: '异步城市多选', exact: true })).toBeInViewport({ ratio: 1 });
      await shot('search-error');
      await page.keyboard.press('Escape');
      const invalid = page.getByRole('textbox', { name: '日期错误示例' });
      await invalid.scrollIntoViewIfNeeded();
      // Reset pointer modality before recording the actual keyboard focus ring.
      await page.keyboard.press('Tab');
      await invalid.focus();
      await expect(invalid).toHaveAttribute('aria-invalid', 'true');
      expect(await invalid.evaluate(el => el.matches(':focus-visible'))).toBe(true);
      await shot('date-error-focus');
      await page.evaluate(() => { document.activeElement instanceof HTMLElement && document.activeElement.blur(); window.scrollTo(0, document.documentElement.scrollHeight); });
      await expect(page.getByText('示例数据，不连接真实业务')).toBeInViewport();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await shot('bottom');
      expect(api).toEqual([]);
      expect(errors).toEqual([]);
    });
  }
}

test('settings action rows expose one action, while status and read-only values stay static', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('/dev/ui?demo=settings');
  const group = page.getByRole('region', { name: '设置操作与状态', exact: true });
  const download = group.getByRole('button', { name: '下载示例', exact: true });
  await expect(download.locator('[aria-hidden=true] svg')).toBeVisible();
  expect((await download.boundingBox())!.height).toBeGreaterThanOrEqual(52);
  expect(await download.locator('button, a, input').count()).toBe(0);
  await download.focus(); await page.keyboard.press('Enter');
  await expect(page.getByText('示例操作已触发', { exact: true })).toBeVisible();
  const loading = group.getByRole('button', { name: '下载中示例' });
  await expect(loading).toBeDisabled();
  await expect(loading).toHaveAttribute('aria-busy', 'true');
  await expect(group.getByRole('button', { name: /规则前缀|同步状态/ })).toHaveCount(0);
  await expect(group.getByText('demo_2026…')).toHaveCSS('font-family', /mono/i);
  await expect(group.getByText('同步完成', { exact: true })).toBeVisible();
  await expect(group.getByRole('button', { name: '撤销示例权限' }).locator('svg')).toHaveCount(0);
  const confirm = group.getByRole('button', { name: '确认示例' });
  expect((await confirm.boundingBox())!.width).toBeGreaterThanOrEqual((await group.boundingBox())!.width - 2);
  await expect(group.getByText('操作行的图标和加载状态位于同一个点击目标内。')).toBeVisible();
});

test('step slider previews a drag, discards cancellation and keeps radio keyboard behavior', async ({ page }) => {
  await open(page, 390, 844);
  const group = page.getByRole('group', { name: '阅读频率' });
  const middle = group.getByRole('radio', { name: '默认' });
  const high = group.getByRole('radio', { name: '多看' });
  const low = group.getByRole('radio', { name: '少看' });
  await expect(middle).toBeChecked();
  const colors = await group.locator('.step-option').evaluateAll(labels => labels.map(el => getComputedStyle(el).color));
  expect(new Set(colors).size).toBe(3);
  await middle.press('ArrowRight');
  await expect(high).toBeChecked();
  await group.scrollIntoViewIfNeeded();
  const start = (await high.boundingBox())!, end = (await low.boundingBox())!;
  await page.mouse.move(start.x + start.width / 2, start.y + 16);
  await page.mouse.down();
  await page.mouse.move(end.x + end.width / 2, end.y + 16, { steps: 6 });
  await expect(low).toBeChecked();
  await low.dispatchEvent('pointercancel', { pointerId: 1 });
  await page.mouse.up();
  await expect(high).toBeChecked();
  await low.click();
  await expect(low).toBeChecked();
  await low.press('ArrowRight');
  await expect(middle).toBeChecked();
});

test.describe('local picker dates', () => {
  test.use({ timezoneId: 'America/Los_Angeles' });
  test('visible shortcuts and today advance together while selection and focus stay put', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2032-12-31T23:59:59-08:00'));
    await open(page);
    const field = page.getByRole('textbox', { name: '计划日期', exact: true });
    await field.fill('2032-12-31');
    await page.getByRole('button', { name: '选择计划日期', exact: true }).click();
    const picker = page.getByRole('dialog', { name: '选择计划日期', exact: true });
    const focused = picker.getByRole('button', { name: '2032-12-31' });
    await expect(focused).toBeFocused();
    await expect(focused).toHaveAttribute('aria-current', 'date');
    await page.clock.setFixedTime(new Date('2033-01-01T00:00:03-08:00'));
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(picker.getByRole('button', { name: '2033-01-01' })).toHaveAttribute('aria-current', 'date');
    await expect(focused).toBeFocused();
    await expect(field).toHaveValue('2032-12-31');
    await picker.getByRole('button', { name: '明天', exact: true }).click();
    await expect(field).toHaveValue('2033-01-02');
  });
});
