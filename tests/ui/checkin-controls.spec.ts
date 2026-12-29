import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { CHECKIN_DEFAULT } from '../../src/utils/checkin';
import { fixtureToken } from './auth-fixture';
import { diagnosticScreenshot } from './visual-check';

const base = 'http://127.0.0.1:4187';

async function prepare(context: BrowserContext, theme = 'light') {
  const token = await fixtureToken(context, 'preview-checkin@example.invalid');
  await context.addInitScript(({ token, theme }) => {
    localStorage.setItem('aicalendar_token', token);
    localStorage.setItem('theme', theme);
  }, { token, theme });
  // Isolate the form from the lists exercised by the shared end-to-end fixture.
  await context.route(base + '/api/checkin/day', route => route.fulfill({ json: {
    day: '2026-12-05', today: '2026-12-05', oldest: '2026-11-29', timezone: 'Asia/Shanghai',
    instances: [], adHoc: [],
  } }));
  await context.route(base + '/api/checkin/projects', route => route.request().method() === 'GET'
    ? route.fulfill({ json: { projects: [] } }) : route.fallback());
}

async function openProject(page: Page) {
  await page.goto(base + '/checkin');
  await page.getByRole('button', { name: '新建项目', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '新建打卡项目' })).toBeVisible();
}

test('Enter submits the project once and connects a name error to the focused draft', async ({ page, context }) => {
  await prepare(context);
  await openProject(page);
  let writes = 0;
  await page.route('**/api/checkin/projects', route => {
    if (route.request().method() !== 'POST') return route.fallback();
    writes++;
    return route.fulfill({ status: 422, json: { error: '请更换项目名称' } });
  });
  const name = page.locator('#checkin-project-name');
  await name.fill('散步');
  await name.press('Enter');
  await expect(page.getByText('请更换项目名称', { exact: true })).toBeVisible();
  await expect(name).toBeFocused();
  await expect(name).toHaveAttribute('aria-invalid', 'true');
  await expect(name).toHaveAccessibleDescription('请更换项目名称');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '继续编辑' }).click();
  await expect(name).toHaveValue('散步');
  await name.fill('游泳');
  await expect(name).not.toHaveAttribute('aria-invalid', 'true');
  await expect(name).toHaveAccessibleDescription('');
  expect(writes).toBe(1);
});

async function anchor(control: Locator) {
  await control.scrollIntoViewIfNeeded();
  const rect = await control.boundingBox();
  expect(rect).toBeTruthy();
  expect(rect!.width).toBeGreaterThanOrEqual(44);
  expect(rect!.height).toBeGreaterThanOrEqual(44);
  return rect!;
}

for (const theme of ['light', 'dark']) {
  test(`weekday targets keep natural order, drafts and independent edges in 4+3 or 7, ${theme}`, async ({ page, context }) => {
    await prepare(context, theme);
    await page.setViewportSize({ width: 320, height: 640 });
    await openProject(page);
    const section = page.getByRole('group', { name: '重复星期' });
    const presets = section.getByRole('group', { name: '常用组合' });
    const weekdays = section.getByRole('button', { name: /^星期/ });
    await expect(weekdays).toHaveCount(7);
    await presets.getByRole('button', { name: '周末' }).click();
    const current = () => weekdays.evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-pressed') === 'true'));
    const selected = [true, false, false, false, false, false, true];
    for (const width of [320, 360, 390, 430, 767, 768, 1440]) {
      await page.setViewportSize({ width, height: 720 });
      await section.scrollIntoViewIfNeeded();
      await page.evaluate(() => document.fonts.ready);
      await expect(weekdays).toHaveText(['日', '一', '二', '三', '四', '五', '六']);
      expect(await current()).toEqual(selected);
      const grid = section.locator('.checkin-weekdays');
      const row = await grid.evaluate(el => {
        const gap = parseFloat(getComputedStyle(el).columnGap);
        return { width: el.getBoundingClientRect().width, gap };
      });
      const count = row.width >= 7 * 44 + 6 * row.gap ? 7 : 4;
      const buttons = await weekdays.evaluateAll(elements => elements.map(el => {
        const { x, y, width, height } = el.getBoundingClientRect();
        return { x, y, width, height };
      }));
      if ([320, 390, 1440].includes(width)) {
        await diagnosticScreenshot(page, { path: test.info().outputPath(`checkin-weekdays-${width}-${theme}.png`), animations: 'disabled' });
      }
      for (const [index, rect] of buttons.entries()) {
        const label = `${width} ${index}`;
        expect(rect.width, label).toBeGreaterThanOrEqual(44);
        expect(rect.height, label).toBeGreaterThanOrEqual(44);
        expect(rect.x, label).toBeGreaterThanOrEqual(0);
        expect(rect.x + rect.width, label).toBeLessThanOrEqual(width);
        expect(rect.y, label).toBe(index < count ? buttons[0].y : buttons[count].y);
        if (index === count) expect(rect.y, label).toBeGreaterThanOrEqual(buttons[0].y + buttons[0].height);
        else if (index) expect(rect.x, label).toBeGreaterThanOrEqual(buttons[index - 1].x + buttons[index - 1].width);
      }
      if ([320, 430].includes(width)) {
        for (const [index, rect] of buttons.entries()) {
          for (const x of [rect.x + 2, rect.x + rect.width - 2]) {
            await page.mouse.click(x, rect.y + rect.height / 2);
            selected[index] = !selected[index];
            expect(await current()).toEqual(selected);
            await expect(presets.getByRole('button', { name: '周末' })).toHaveAttribute('aria-pressed', String(selected[0] && selected[6] && !selected.slice(1, 6).some(Boolean)));
          }
        }
      }
    }
  });
}

test('short remove-option buttons keep a full target and remove only one tag', async ({ page, context }) => {
  await prepare(context);
  await page.setViewportSize({ width: 320, height: 600 });
  await openProject(page);
  await page.getByRole('checkbox', { name: '选项', exact: true }).check();
  const input = page.locator('#checkin-options');
  for (const label of ['水', 'A']) {
    await input.fill(label);
    await input.press('Enter');
  }
  const remove = page.getByRole('button', { name: '移除选项：A', exact: true });
  const rect = await anchor(remove);
  await page.mouse.click(rect.x + 2, rect.y + rect.height / 2);
  await expect(remove).toHaveCount(0);
  await expect(page.getByRole('button', { name: '移除选项：水', exact: true })).toBeVisible();
});

async function openRepeatedCheckin(page: Page, context: BrowserContext) {
  await prepare(context);
  await page.clock.setFixedTime(new Date('2026-12-05T19:00:00+08:00'));
  const day = '2026-12-05';
  const instances = ['2026-12-05T16:00', '2026-12-06T02:00'].map((instant, index) => {
    const start = +new Date(instant + ':00+08:00');
    return {
      instanceId: 'water-' + index, projectId: 'water', day: instant.slice(0, 10), state: 'open',
      startsAt: new Date(start).toISOString(), opensAt: new Date(start - 43_200_000).toISOString(), endsAt: new Date(start + 43_200_000).toISOString(),
      config: { ...CHECKIN_DEFAULT, name: '饮水', fields: ['choice'], options: ['水', 'A'] },
    };
  });
  await page.route('**/api/checkin/day', route => route.fulfill({ json: {
    day, today: day, oldest: '2026-11-29', timezone: 'Asia/Shanghai', instances, adHoc: [],
  } }));
  await page.goto(base + '/checkin');
  const list = page.getByRole('region', { name: '计划打卡' });
  const later = list.getByRole('button', { name: '记录：饮水 · 次日 02:00', exact: true });
  await expect(list.getByRole('button', { name: '记录：饮水 · 16:00', exact: true })).toBeVisible();
  await later.press('Enter');
  const sheet = page.getByRole('dialog', { name: '饮水' });
  const preset = sheet.getByRole('group', { name: '预置标签' }).getByRole('button', { name: 'A', exact: true });
  return { later, preset };
}

test('repeated check-in actions include the displayed time and relative day in the button name', async ({ page, context }) => {
  const { later, preset } = await openRepeatedCheckin(page, context);
  await expect(preset).toBeVisible();
  const rect = (await preset.boundingBox())!;
  expect(rect.width).toBeGreaterThanOrEqual(44);
  const controlHeight = await preset.evaluate(node => parseFloat(getComputedStyle(node).getPropertyValue('--orbit-control-height')));
  expect(controlHeight).toBe(36);
  expect(rect.height).toBeGreaterThanOrEqual(controlHeight);
  // The 44px touch requirement also applies in a compact window with a mouse.
  await page.setViewportSize({ width: 320, height: 640 });
  await anchor(preset);
  await page.keyboard.press('Escape');
  await expect(later).toBeFocused();
});

test.describe('check-in touch targets', () => {
  test.use({ hasTouch: true });
  test('one letter retains a full touch area on a wide touchscreen and a phone', async ({ page, context }) => {
    const { later, preset } = await openRepeatedCheckin(page, context);
    await anchor(preset);
    for (const width of [1440, 768, 430, 390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await anchor(preset);
    }
    await preset.tap();
    await expect(preset).toHaveAttribute('aria-pressed', 'true');
    await preset.tap();
    await expect(preset).toHaveAttribute('aria-pressed', 'false');
    await page.keyboard.press('Escape');
    await expect(later).toBeFocused();
  });
});

for (const failure of ['请更换项目名称', '保存服务暂时不可用']) {
  test('template change keeps only relevant feedback for ' + failure, async ({ page, context }) => {
    await prepare(context);
    await openProject(page);
    let writes = 0;
    await page.route(base + '/api/checkin/projects', route => {
      if (route.request().method() !== 'POST') return route.fallback();
      writes++;
      return route.fulfill({ status: failure === '请更换项目名称' ? 422 : 503, json: { error: failure } });
    });
    const name = page.locator('#checkin-project-name');
    const message = page.getByText(failure, { exact: true });
    await name.fill('散步');
    await page.getByRole('button', { name: '保存项目' }).click();
    await expect(message).toBeVisible();
    await page.getByRole('combobox', { name: '模板' }).click();
    await page.getByRole('option', { name: '饮食记录', exact: true }).click();
    await expect(name).toHaveValue('饮食记录');
    await expect(name).not.toHaveAttribute('aria-invalid', 'true');
    if (failure === '请更换项目名称') {
      await expect(message).toHaveCount(0);
    } else {
      await expect(message).toBeVisible({ timeout: 2000 });
      const options = page.locator('#checkin-options');
      await options.fill('A'.repeat(61));
      await page.getByRole('button', { name: '保存项目' }).click();
      await expect(options).toBeFocused();
      await expect(options).toHaveAccessibleDescription('每个选项最多 60 字');
      await expect(message).toBeVisible();
      await options.fill('豆奶');
      await options.press('Enter');
      await expect(page.getByRole('button', { name: '移除选项：豆奶' })).toBeVisible();
      await expect(page.getByText('每个选项最多 60 字')).toHaveCount(0);
      await expect(message).toBeVisible();
    }
    expect(writes).toBe(1);
  });
}

test('removing an option rechecks capacity without losing the pending text', async ({ page, context }) => {
  await prepare(context);
  await openProject(page);
  await page.getByRole('checkbox', { name: '选项', exact: true }).check();
  const input = page.locator('#checkin-options');
  await input.evaluate(element => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', Array.from({ length: 24 }, (_, index) => '选项' + (index + 1)).join('\n'));
    element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
  });
  const options = page.getByRole('button', { name: /^移除选项：/ });
  await expect(options).toHaveCount(24);
  await input.fill('待加入');
  await input.press('Enter');
  await expect(input).toHaveAccessibleDescription('常用选项最多 24 项');
  await options.last().click();
  await expect(options).toHaveCount(23);
  await expect(input).toHaveValue('待加入');
  await expect(input).not.toHaveAttribute('aria-invalid', 'true', { timeout: 2000 });
  await expect(page.getByText('常用选项最多 24 项')).toHaveCount(0);
  await input.press('Enter');
  await expect(options).toHaveCount(24);
  await expect(page.getByRole('button', { name: '移除选项：待加入', exact: true })).toBeVisible();
});

for (const keyboard of [false, true]) {
  test('removing a choice keeps the pending input focused through the next frame, keyboard ' + keyboard, async ({ page, context }) => {
    await prepare(context, keyboard ? 'dark' : 'light');
    if (keyboard) await page.setViewportSize({ width: 320, height: 600 });
    await openProject(page);
    await page.getByRole('checkbox', { name: '选项', exact: true }).check();
    const input = page.locator('#checkin-options');
    await input.fill('阅读');
    await input.press('Enter');
    await input.fill('听书');
    await input.press('Enter');
    const adjacent = page.getByRole('button', { name: '移除选项：听书', exact: true });
    await expect(adjacent).toBeVisible();
    await input.fill('摘录');
    const remove = page.getByRole('button', { name: '移除选项：阅读', exact: true });
    if (keyboard) {
      await remove.focus();
      await page.keyboard.press('Enter');
    } else await remove.click();
    await expect(remove).toHaveCount(0);
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    await expect(input).toBeFocused({ timeout: 1800 });
    await expect(input).toHaveValue('摘录');
    await diagnosticScreenshot(page, { path: test.info().outputPath('choice-focus-' + (keyboard ? 'keyboard' : 'pointer') + '.png'), animations: 'disabled' });
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: '移除选项：摘录', exact: true })).toBeVisible();
    await expect(adjacent).toBeVisible();
    await expect(page.getByRole('button', { name: /^移除选项：/ })).toHaveCount(2);
    await expect(input).toHaveValue('');
  });
}

test('keyboard removal without a pending value follows the remaining choices, then the field', async ({ page, context }) => {
  await prepare(context);
  await openProject(page);
  await page.getByRole('checkbox', { name: '选项', exact: true }).check();
  const input = page.locator('#checkin-options');
  for (const value of ['早', '中', '晚']) {
    await input.fill(value);
    await input.press('Enter');
  }
  const remove = (name: string) => page.getByRole('button', { name: '移除选项：' + name, exact: true });
  await remove('中').focus();
  for (const [removed, remaining] of [['中', '晚'], ['晚', '早'], ['早', '']]) {
    await page.keyboard.press('Space');
    await expect(remove(removed)).toHaveCount(0);
    await expect(remaining ? remove(remaining) : input).toBeFocused({ timeout: 1800 });
  }
  await expect(input).toHaveValue('');
});
