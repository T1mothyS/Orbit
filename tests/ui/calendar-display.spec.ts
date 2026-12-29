import { calendarContrast } from './calendar-contrast';
import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { base, day, entry, list, setup } from './calendar-fixture';
import { diagnosticScreenshot } from './visual-check';

test.use({ timezoneId: 'Asia/Shanghai', hasTouch: true });
async function open(page: Page, context: BrowserContext, width: number, failure: 'read' | 'write' | 'none') {
  await setup(context, page, width);
  await page.clock.setFixedTime(new Date(day + 'T11:00:00+08:00'));
  const problems: string[] = [];
  page.on('pageerror', error => problems.push(error.name));
  page.on('request', request => {
    if (request.url().startsWith(list) && request.method() !== 'GET') problems.push(request.method());
  });
  await page.addInitScript(({ failure, theme }) => {
    localStorage.setItem('theme', theme);
    const display = (key: string) => /^calendar:show-(?:lunar|festivals):/.test(key);
    const get = Storage.prototype.getItem;
    const set = Storage.prototype.setItem;
    if (failure === 'read') Storage.prototype.getItem = function (key) {
      if (display(key)) throw new DOMException('Unavailable', 'SecurityError');
      return get.call(this, key);
    };
    if (failure === 'write') Storage.prototype.setItem = function (key, value) {
      if (display(key)) throw new DOMException('Unavailable', 'QuotaExceededError');
      return set.call(this, key, value);
    };
  }, { failure, theme: width === 320 ? 'dark' : 'light' });
  await page.route(list, route => route.fulfill({ json: { schedules: [entry] } }));
  await page.goto(base + '/schedule?date=' + day);
  const trigger = page.getByRole('button', { name: '打开日历侧栏' });
  if (width < 900) await trigger.tap({ timeout: 4000 });
  const rail = page.locator('.schedule-left-rail');
  const button = (name: string) => rail.getByRole('button', { name, exact: true });
  await expect(rail).toBeInViewport({ ratio: 1, timeout: 4000 });
  return { rail, button, problems, trigger };
}

for (const width of [320, 390, 768, 900, 1440]) {
  test('calendar filter controls expose state and retain their separate touch areas at ' + width, async ({ page, context }) => {
    const { rail, button, problems } = await open(page, context, width, 'none');
    for (const name of ['全部分类', '出行', '工作', '社交', '生活', '健康', '其他', '农历与节气', '节日']) {
      const target = button(name);
      await expect(target).toHaveAttribute('aria-pressed', 'true', { timeout: 2000 });
      await target.scrollIntoViewIfNeeded();
      const box = await target.boundingBox();
      expect(box?.height, name).toBeGreaterThanOrEqual(44);
      expect(box?.width, name).toBeGreaterThanOrEqual(44);
    }
    await button('全部分类').tap();
    await expect(button('全部分类')).toHaveAttribute('aria-pressed', 'false');
    await expect(button('出行')).toHaveAttribute('aria-pressed', 'true');
    await expect(button('出行')).toBeDisabled();
    await button('出行').press('Space');
    await expect(button('出行')).toHaveAttribute('aria-pressed', 'true');
    await expect(button('其他')).toHaveAttribute('aria-pressed', 'false');
    await button('其他').press('Space');
    await expect(button('其他')).toHaveAttribute('aria-pressed', 'true');
    await expect(button('出行')).toBeEnabled();
    await button('全部分类').tap();
    await expect(button('全部分类')).toHaveAttribute('aria-pressed', 'true');
    await button('农历与节气').tap();
    await expect(button('农历与节气')).toHaveAttribute('aria-pressed', 'false');
    await expect(button('节日')).toHaveAttribute('aria-pressed', 'true');
    await expect(rail.locator('.mini-month-grid button[aria-current="date"] small')).toHaveCount(0);
    await button('节日').tap();
    await expect(button('节日')).toHaveAttribute('aria-pressed', 'false');
    await expect(rail.locator('.mini-month-grid small')).toHaveCount(0);
    await button('节日').tap();
    await expect(button('节日')).toHaveAttribute('aria-pressed', 'true');
    await diagnosticScreenshot(page, { path: test.info().outputPath('display-' + width + '.png'), animations: 'disabled' });
    if (width < 900) await page.keyboard.press('Escape');
    await expect(page.locator('.agenda-day.selected .agenda-date-lunar')).toHaveCount(0);
    await page.reload();
    if (width < 900) await page.getByRole('button', { name: '打开日历侧栏' }).tap();
    await expect(button('农历与节气')).toHaveAttribute('aria-pressed', 'false');
    await expect(button('节日')).toHaveAttribute('aria-pressed', 'true');
    await button('农历与节气').tap();
    await expect(rail.locator('.mini-month-grid small').first()).toBeVisible();
    expect(problems).toEqual([]);
  });
}

for (const failure of ['read', 'write'] as const) {
  test('calendar remains usable when preference ' + failure + ' fails', async ({ page, context }) => {
    const { rail, button, problems } = await open(page, context, 1440, failure);
    await expect(rail.locator('.mini-month-grid small').first()).toBeVisible();
    if (failure === 'read') await expect(rail.getByText(/仅在本页生效/)).toBeVisible();
    await button('农历与节气').press('Enter');
    await expect(button('农历与节气')).toHaveAttribute('aria-pressed', 'false', { timeout: 3000 });
    await expect(button('节日')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.agenda-day.selected .agenda-date-lunar')).toHaveCount(0);
    if (failure === 'write') await expect(rail.getByText(/仅在本页生效/)).toBeVisible();
    await button('农历与节气').tap();
    await expect(page.locator('.agenda-day.selected .agenda-date-lunar')).toBeVisible();
    expect(problems).toEqual([]);
  });
}

for (const [lunar, festivals] of [[true, true], [true, false], [false, true], [false, false]]) {
  test(`all calendar surfaces honour lunar and term ${lunar}, festivals ${festivals}`, async ({ page, context }) => {
    await setup(context, page, 1440);
    await page.clock.setFixedTime(new Date('2030-05-05T09:00:00+08:00'));
    await page.route(list, route => route.fulfill({ json: { schedules: [] } }));
    await page.goto(base + '/schedule?date=2030-05-05');
    const side = page.locator('.schedule-left-rail');
    const agenda = page.locator('.agenda-view');
    await expect(agenda.locator('.agenda-day.selected')).toHaveAttribute('data-agenda-date', '2030-05-05');
    if (!lunar) await side.getByRole('button', { name: '农历与节气', exact: true }).click();
    if (!festivals) await side.getByRole('button', { name: '节日', exact: true }).click();

    const labels = [festivals ? '劳动节' : lunar ? '廿九' : '', lunar ? '立夏' : ''];
    const visible = async (locator: Locator, label: string) => {
      expect.soft(await locator.allTextContents()).toEqual(label ? [label] : []);
      if (label) await expect.soft(locator).toBeVisible({ timeout: 1000 });
    };
    await visible(agenda.locator('[data-agenda-date="2030-05-01"] .agenda-system-item strong'), festivals ? '劳动节' : '');
    await visible(agenda.locator('[data-agenda-date="2030-05-05"] .agenda-system-item strong'), lunar ? '立夏' : '');
    await visible(agenda.locator('.agenda-day.selected .agenda-date-lunar'), lunar ? '四月初四' : '');
    await visible(page.locator('.calendar-toolbar-meta'), lunar ? '四月初四 · 立夏' : '');
    for (const [index, d] of [1, 5].entries()) {
      const mini = side.locator(`.mini-month-grid button[aria-label^="2030/5/${d} "]`);
      await expect(mini).toHaveCount(1);
      await visible(mini.locator('small'), labels[index]);
    }
    for (const mode of ['日', '周', '月']) {
      await page.getByRole('radio', { name: `切换到${mode}视图`, exact: true }).click();
      await visible(page.locator('.calendar-toolbar-meta'), lunar ? '四月初四 · 立夏' : '');
      if (mode === '日') continue;
      for (const [index, d] of [1, 5].entries()) {
        const button = page.locator(`.calendar-open-day[aria-label^="查看 2030/05/0${d} "]`);
        await expect(button).toHaveCount(1);
        await visible(button.locator('.calendar-cell-meta'), labels[index]);
        const suffix = (labels[index] ? ' ' + labels[index] : '') + (mode === '月' && d === 5 ? ' 已选' : '');
        await expect.soft(button).toHaveAccessibleName(`查看 2030/05/0${d} 周${d === 1 ? '三' : '日'}${suffix}`, { timeout: 900 });
      }
    }
  });
}

test('calendar display toggles keep a distant agenda selection in view', async ({ page, context }) => {
  await setup(context, page, 1440);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.clock.setFixedTime(new Date('2030-05-05T09:00:00+08:00'));
  await page.route(list, route => route.fulfill({ json: { schedules: [] } }));
  await page.goto(base + '/schedule?date=' + day);
  const rail = page.locator('.schedule-left-rail');
  const selected = page.locator('.agenda-day.selected');
  await expect(selected).toHaveAttribute('data-agenda-date', day);
  await expect(selected).toBeInViewport({ ratio: 0.8 });
  for (const [i, name] of ['农历与节气', '节日', '农历与节气', '节日'].entries()) {
    await rail.getByRole('button', { name, exact: true }).click();
    await expect.soft(selected).toHaveAttribute('data-agenda-date', day);
    await expect.soft(selected).toBeInViewport({ ratio: 0.8, timeout: 1500 });
    const metrics = await selected.evaluate(node => ({
      top: node.getBoundingClientRect().top, day: node.getAttribute('data-agenda-date'),
      count: node.closest('.agenda-view')!.querySelectorAll('.agenda-day').length,
    }));
    console.log('agenda selection', i, metrics);
    if (i === 2) await diagnosticScreenshot(page, { path: test.info().outputPath('distant.png'), animations: 'disabled' });
  }
});

for (const width of [320, 1440]) {
  test('unchecked calendar boxes stay distinct from the background at ' + width, async ({ page, context }) => {
    const { rail, button } = await open(page, context, width, 'none');
    await button('其他').tap();
    await button('农历与节气').tap();
    const selectors = [
      '.schedule-category-options button:first-child',
      '.schedule-category-options button:last-child',
      '.system-calendar-items button',
    ].map(item => item + '[aria-pressed=false] .system-calendar-check');
    const borders = await calendarContrast(rail, selectors, 'borderTopColor');
    console.log('border contrast', width, JSON.stringify(borders));
    expect.soft(borders.filter(entry => entry.ratio < 3)).toEqual([]);
    for (const selector of selectors) {
      await expect(rail.locator(selector)).toHaveCSS('border-top-width', '1px');
    }
  });
}
