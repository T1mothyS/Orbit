import { diagnosticScreenshot } from './visual-check';
import { expect, test, type Locator, type Page } from '@playwright/test';
import sharp from 'sharp';
import { CHECKIN_DEFAULT, type CheckinDay, type CheckinEntry } from '../../src/utils/checkin';
import { localCheckinTime } from '../../src/features/checkin/api';
import { fixtureToken } from './auth-fixture';

const base = 'http://127.0.0.1:4187';
async function verifyLayout(page: Page, width: number, label: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  await diagnosticScreenshot(page, { path: test.info().outputPath(label + '.png'), animations: 'disabled' });
}

async function uploadCheckinPhoto(sheet: Locator) {
  const buffer = await sharp({
    create: { width: 96, height: 96, channels: 3, background: '#e2a468' },
  }).png().toBuffer();
  await sheet.locator('input[type="file"][aria-label="选照片"]').setInputFiles({ name: 'checkin-fixture.png', mimeType: 'image/png', buffer });
  const preview = sheet.getByRole('img', { name: '打卡图片' });
  await expect(preview).toHaveJSProperty('naturalWidth', 96);
  return preview;
}

// These cases share one preview owner. Its API accepts one simultaneous photo upload.
test.describe('Check-in preview account', () => {
test.describe.configure({ mode: 'default' });
for (const [width, height] of [[390, 844], [430, 932], [768, 1024], [1440, 900]]) {
  for (const theme of ['light', 'dark']) {
    test(`Check-in matrix ${width}×${height} ${theme}`, async ({ page, context }) => {
      const token = await fixtureToken(context, 'preview-checkin@example.invalid');
      await context.addInitScript(({ token, theme }) => {
        localStorage.setItem('aicalendar_token', token);
        localStorage.setItem('theme', theme);
      }, { token, theme });
      await page.setViewportSize({ width, height });
      await page.goto(base + '/');
      const dock = page.getByRole('navigation', { name: '产品导航' });
      await dock.getByRole('button', { name: '打卡', exact: true }).click();
      await expect(page.getByRole('heading', { name: '打卡', exact: true })).toBeVisible();
      await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /\bdark\b/ : /^(?!.*\bdark\b)/);
      await expect(dock.getByRole('button', { name: '打卡' })).toHaveAttribute('aria-current', 'page');
      await expect(page.getByRole('button', { name: '时间线' })).toHaveCount(0);
      const plans = page.getByRole('region', { name: '计划打卡' });
      await expect(plans.getByText('喝一杯水', { exact: true }).first()).toBeVisible();
      await expect(plans).not.toContainText(/开放至|可记录至/);
      await expect(page.getByRole('region', { name: '随手记' }).getByRole('textbox')).toBeVisible();
      await verifyLayout(page, width, 'checkin-list');
      if (width !== 768) {
        const meal = plans.locator('li.checkin-row').filter({ has: page.getByRole('button', { name: /^记录：饮食记录 · / }) }).first();
        const mealTime = await meal.locator('time').innerText();
        expect(mealTime).toMatch(/^(?:(?:昨日|次日) )?\d{2}:\d{2}$/);
        await meal.getByRole('button', { name: '记录：饮食记录 · ' + mealTime, exact: true }).click();
        const sheet = page.getByRole('dialog', { name: '饮食记录' });
        const presets = sheet.getByRole('group', { name: '预置标签' });
        await sheet.getByRole('textbox', { name: '自定义标签' }).fill('自带便当');
        await presets.getByRole('button', { name: '蛋白质' }).click();
        await presets.getByRole('button', { name: '蔬菜' }).click();
        await sheet.getByRole('textbox', { name: '备注' }).fill('午餐有鸡肉和时蔬');
        const photo = await uploadCheckinPhoto(sheet);
        await expect(sheet.getByRole('textbox', { name: '自定义标签' })).toBeInViewport();
        await expect(photo).toBeInViewport();
        await verifyLayout(page, width, 'w3-checkin-record');
        await sheet.getByRole('button', { name: '取消' }).click();
        await expect(page.getByRole('button', { name: '继续编辑' })).toBeFocused();
        await page.getByRole('button', { name: '继续编辑' }).click();
        await expect(sheet.getByRole('textbox', { name: '备注' })).toHaveValue('午餐有鸡肉和时蔬');
        await page.keyboard.press('Escape');
        await page.getByRole('button', { name: '放弃修改' }).click();
        await expect(sheet).toBeHidden();
      }
      await page.getByRole('tab', { name: '历史' }).click();
      await page.getByRole('button', { name: '前一天' }).click();
      await expect(page.getByRole('button', { name: '后一天' })).toBeEnabled();
      await verifyLayout(page, width, 'checkin-history');
      await page.getByRole('tab', { name: '项目' }).click();
      await page.getByRole('button', { name: '编辑项目：饮食记录' }).click();
      const edit = page.getByRole('dialog', { name: '编辑项目' });
      await expect(edit.getByRole('textbox', { name: '项目名称' })).toHaveValue('饮食记录');
      await verifyLayout(page, width, 'checkin-project-sheet');
      await page.keyboard.press('Escape');
      await expect(edit).toBeHidden();
      await page.getByRole('tab', { name: '统计' }).click();
      await expect(page.getByRole('region', { name: '月度总览' })).toBeVisible();
      await verifyLayout(page, width, 'checkin-statistics-current');
      const previousMonth = page.waitForResponse(response => {
        const url = new URL(response.url());
        return url.pathname === '/api/checkin/month' && url.searchParams.has('month') && response.ok();
      });
      await page.getByRole('button', { name: '上个月' }).click();
      await previousMonth;
      const rhythm = page.getByRole('region', { name: '每日节奏' });
      await expect(page.getByRole('img', { name: '本月数值走势' }).first()).toBeVisible();
      const days = rhythm.getByRole('slider', { name: '选择日期查看完成明细' });
      await days.press('Home');
      await expect(days).toHaveAttribute('aria-valuetext', /月1日，/);
      await days.press('ArrowRight');
      await expect(days).toHaveAttribute('aria-valuenow', '2');
      await days.press('End');
      await expect(rhythm.getByRole('button', { name: '查看后一天' })).toBeDisabled();
      await days.press('Home');
      await rhythm.getByRole('button', { name: '查看后一天' }).click();
      await expect(days).toHaveAttribute('aria-valuenow', '2');
      await rhythm.getByText('查看逐日数据').click();
      await expect(rhythm.locator('tbody tr')).toHaveCount(Number(await days.getAttribute('aria-valuemax')));
      await rhythm.getByText('查看逐日数据').click();
      await verifyLayout(page, width, 'checkin-statistics-month');
      const scroller = page.locator('.checkin-page');
      await scroller.evaluate(element => { element.scrollTop = 0; });
      await expect.poll(() => scroller.evaluate(element => element.scrollHeight - element.clientHeight)).toBeGreaterThan(0);
      await scroller.hover();
      await page.mouse.wheel(0, 360);
      await expect.poll(() => scroller.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
      await page.getByRole('region', { name: '项目轨道' }).scrollIntoViewIfNeeded();
      await verifyLayout(page, width, 'checkin-statistics-tracks');
      const filter = page.getByRole('combobox', { name: '筛选打卡项目' });
      await expect(filter).toContainText('全部项目');
      await filter.click();
      await page.getByRole('option', { name: '饮食记录', exact: true }).click();
      await expect(page.getByRole('region', { name: '常选内容' })).toContainText('蔬菜');
      await expect(page.getByRole('region', { name: '项目轨道' }).getByRole('listitem')).toHaveCount(1);
      await page.getByRole('region', { name: '常选内容' }).scrollIntoViewIfNeeded();
      await verifyLayout(page, width, 'checkin-statistics-options');

    });
  }
}

});

test('Home completes and undoes simple plans and saves complex records without leaving Home', async ({ page, context, request }) => {
  const token = await fixtureToken(context, 'preview-checkin-actions@example.invalid');
  const headers = { Authorization: 'Bearer ' + token };
  expect((await request.get(base + '/api/checkin/day')).status()).toBe(401);
  const time = localCheckinTime(new Date(), 'Asia/Shanghai').split('T')[1];
  for (const project of [
    { ...CHECKIN_DEFAULT, name: '合成喝水', times: [time] },
    { ...CHECKIN_DEFAULT, name: '合成体重', times: [time], fields: ['number','note'], required: ['number'], unit: 'kg' },
  ]) {
    expect((await request.post(base + '/api/checkin/projects', { data: project, headers })).ok()).toBeTruthy();
  }
  await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  await page.goto(base + '/');
  const simple = page.getByRole('button', { name: '完成打卡：合成喝水' });
  await expect(page.getByRole('region', { name: '值得关注' })).toBeVisible();
  await page.mouse.move(0, 0);
  if (!(await simple.isVisible())) await page.locator('.home-attention-actions').getByRole('button', { name: '展开全部提醒' }).click();
  const card = await simple.evaluate(element => {
    const surface = element.closest('.home-deck-card, .home-cards-expanded')!;
    const style = getComputedStyle(surface);
    const probe = document.createElement('div');
    probe.style.backgroundColor = 'var(--orbit-floating)';
    probe.style.borderRadius = 'var(--orbit-radius-overlay)';
    element.parentElement!.appendChild(probe);
    const token = getComputedStyle(probe);
    const values = { actual: [style.backgroundColor, style.borderRadius], expected: [token.backgroundColor, token.borderRadius] };
    probe.remove();
    return values;
  });
  expect(card.actual[0]).not.toBe('rgba(0, 0, 0, 0)');
  expect(card.actual).toEqual(card.expected);
  await simple.click();
  const undo = page.getByRole('button', { name: '撤销' });
  await expect(undo).toBeVisible();
  await expect(simple).toBeHidden();
  await undo.click();
  const complex = page.getByRole('button', { name: '记录打卡：合成体重' });
  await expect(page.getByRole('status').filter({ hasText: '已撤销打卡' })).toBeVisible();
  await expect(simple).toBeVisible();
  if (!(await complex.isVisible())) await page.locator('.home-attention-actions').getByRole('button', { name: '展开全部提醒' }).click();
  await complex.click();
  const sheet = page.getByRole('dialog', { name: '合成体重' });
  await sheet.getByRole('spinbutton', { name: /数值/ }).fill('65.4');
  await sheet.getByRole('textbox', { name: '备注' }).fill('合成数据');
  const refreshedHome = page.waitForResponse(response => response.url() === base + '/api/home' && response.ok());
  await page.evaluate(() => window.dispatchEvent(new Event('orbit:data-change')));
  await (await refreshedHome).finished();
  await expect(sheet.getByRole('spinbutton', { name: /数值/ })).toHaveValue('65.4');
  await expect(sheet.getByRole('textbox', { name: '备注' })).toHaveValue('合成数据');
  await sheet.getByRole('button', { name: '保存记录' }).click();
  await expect(sheet).toBeHidden();
  await expect(page).toHaveURL(base + '/');
  await page.getByRole('navigation', { name: '产品导航' }).getByRole('button', { name: '打卡', exact: true }).click();
  await expect(page.getByText(/65.4 kg · 合成数据/)).toBeVisible();
  const day = await (await request.get(base + '/api/checkin/day', { headers })).json();
  const open = day.instances.find((item: { config: { name: string } }) => item.config.name === '合成喝水');
  const payload = { projectId: open.projectId, instanceId: open.instanceId, outcome: 'completed' };
  const saved = await Promise.all([0, 1].map(async () => {
    const response = await request.post(base + '/api/checkin/records', { headers, data: payload });
    expect(response.ok()).toBeTruthy();
    return response.json();
  }));
  expect(saved[0].record.id).toBe(saved[1].record.id);
  expect(saved.map(result => result.created).sort()).toEqual([false, true]);
});

test('check-in labels preserve the draft through selection, upload, refresh, submit and edit', async ({ page, context, request }) => {
  const token = await fixtureToken(context, 'empty@example.invalid');
  const headers = { Authorization: 'Bearer ' + token };
  const timezone = 'Asia/Shanghai';
  const time = localCheckinTime(new Date(), timezone).slice(11);
  const project = { ...CHECKIN_DEFAULT, name: '午餐补充记录', times: [time], fields: ['choice', 'note', 'number', 'photo'],
    required: ['choice'], options: ['主食', '蔬菜', '蛋白质'], multi: true, unit: '份' };
  const created = await request.post(base + '/api/checkin/projects', { data: project, headers });
  expect(created.ok()).toBeTruthy();
  await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(base + '/checkin');
  await page.getByRole('button', { name: '记录：' + project.name }).first().click();
  const sheet = page.getByRole('dialog', { name: project.name });
  const custom = sheet.getByRole('textbox', { name: '自定义标签' });
  const note = sheet.getByRole('textbox', { name: '备注' });
  const presets = sheet.getByRole('group', { name: '预置标签' });
  const protein = presets.getByRole('button', { name: '蛋白质' });
  const vegetables = presets.getByRole('button', { name: '蔬菜' });
  const staple = presets.getByRole('button', { name: '主食' });

  await test.step('1. Enter a custom label and note before selecting a preset', async () => {
    await custom.fill('先输入的便当');
    await note.fill('一份便当，饭后散步');
    await protein.click();
    await expect(protein).toHaveAttribute('aria-pressed', 'true');
    await expect(custom).toHaveValue('先输入的便当');
    await expect(note).toHaveValue('一份便当，饭后散步');
  });
  await test.step('2. Enter text with a preset already selected', async () => {
    await custom.fill('青菜便当');
    await expect(custom).toHaveValue('青菜便当');
    await expect(protein).toHaveAttribute('aria-pressed', 'true');
  });
  await test.step('3. Toggle several presets with uncommitted text', async () => {
    await vegetables.click();
    await staple.click();
    await expect(vegetables).toHaveAttribute('aria-pressed', 'true');
    await expect(staple).toHaveAttribute('aria-pressed', 'true');
    await expect(custom).toHaveValue('青菜便当');
  });
  await test.step('4. Deselect a preset and remove a selected chip', async () => {
    await protein.click();
    await sheet.getByRole('button', { name: '移除标签 主食' }).click();
    await expect(protein).toHaveAttribute('aria-pressed', 'false');
    await expect(staple).toHaveAttribute('aria-pressed', 'false');
    await expect(custom).toHaveValue('青菜便当');
    await expect(note).toHaveValue('一份便当，饭后散步');
  });
  const photo = await test.step('5. Upload an image and change the tags', async () => {
    const photo = await uploadCheckinPhoto(sheet);
    await protein.click();
    await expect(photo).toHaveJSProperty('naturalWidth', 96);
    await expect(custom).toHaveValue('青菜便当');
    return photo;
  });

  const [date, clock] = localCheckinTime(new Date(Date.now() - 2 * 60_000), timezone).split('T');
  await test.step('8. Change multiple fields while the day is reloaded', async () => {
    const number = sheet.getByRole('spinbutton', { name: /数值/ });
    await number.fill('2.5');
    await sheet.getByRole('button', { name: '填写实际发生时间' }).click();
    const refreshed = page.waitForResponse(response => response.url() === base + '/api/checkin/day' && response.ok());
    await page.evaluate(() => window.dispatchEvent(new Event('orbit:data-change')));
    const dayInput = sheet.getByRole('textbox', { name: '实际发生日期' });
    if ((await dayInput.inputValue()) !== date) await dayInput.fill(date);
    const timeInput = sheet.getByRole('textbox', { name: '实际发生时间' });
    await timeInput.fill('25:00');
    await expect(sheet.getByRole('button', { name: '保存记录' })).toBeDisabled();
    await timeInput.fill(clock);
    await staple.click();
    await note.fill('两份半便当，饭后散步');
    await (await refreshed).finished();
    await expect(timeInput).toHaveValue(clock);
    await expect(number).toHaveValue('2.5');
    await expect(staple).toHaveAttribute('aria-pressed', 'true');
    await expect(note).toHaveValue('两份半便当，饭后散步');
    await expect(custom).toHaveValue('青菜便当');
    await expect(photo).toHaveJSProperty('naturalWidth', 96);
  });

  const row = () => page.getByRole('region', { name: '计划打卡' }).getByRole('listitem').filter({ hasText: project.name })
    .filter({ has: page.getByText('两份半便当，饭后散步', { exact: false }) });
  const stored = async () => {
    const response = await request.get(base + '/api/checkin/day', { headers });
    expect(response.ok()).toBeTruthy();
    const day: CheckinDay = await response.json();
    return day.instances.find(item => item.config.name === project.name && item.record)?.record;
  };
  const saved = await test.step('6. Save without accepting the custom draft, then reload and verify persistence', async () => {
    await sheet.getByRole('checkbox', { name: '顺便加入该项目常用选项' }).check();
    await sheet.getByRole('button', { name: '保存记录' }).click();
    await expect(sheet).toBeHidden();
    await page.reload();
    await expect(row()).toContainText('2.5 份 · 蔬菜、蛋白质、主食、青菜便当 · 两份半便当，饭后散步 · 1 张图片');
    const record = await stored();
    expect(record).toMatchObject({ choices: ['蔬菜', '蛋白质', '主食', '青菜便当'], numberValue: 2.5,
      note: '两份半便当，饭后散步', photoIds: [expect.any(String)], actualAt: new Date(date + 'T' + clock + ':00+08:00').toISOString() });
    expect((await (await request.get(base + '/api/checkin/projects', { headers })).json()).projects
      .find((entry: { config: { name: string } }) => entry.config.name === project.name).config.options).toContain('青菜便当');
    return record!;
  });
  await test.step('7. Reopen and change the saved tags without replacing other fields', async () => {
    await row().getByRole('button', { name: '编辑记录：' + project.name }).click();
    const edit = page.getByRole('dialog', { name: '编辑记录' });
    await edit.getByRole('button', { name: '移除标签 蛋白质' }).click();
    const entry = edit.getByRole('textbox', { name: '自定义标签' });
    await entry.fill('糙米饭');
    await entry.press('Enter');
    await expect(edit.getByRole('button', { name: '移除标签 糙米饭' })).toBeVisible();
    await expect(edit.getByRole('textbox', { name: '备注' })).toHaveValue(saved.note);
    await expect(edit.getByRole('spinbutton', { name: /数值/ })).toHaveValue('2.5');
    await expect(edit.getByRole('img', { name: '打卡图片' })).toHaveJSProperty('naturalWidth', 96);
    await expect(edit.getByRole('textbox', { name: '实际发生时间' })).toHaveValue(clock);
    await edit.getByRole('button', { name: '保存记录' }).click();
    await expect(edit).toBeHidden();
    await expect(row()).toContainText('蔬菜、主食、青菜便当、糙米饭');
    expect(await stored()).toMatchObject({ id: saved.id, actualAt: saved.actualAt, note: saved.note, numberValue: 2.5,
      photoIds: saved.photoIds, choices: ['蔬菜', '主食', '青菜便当', '糙米饭'] });
  });
});

test('Home inline check-in keeps its draft when the list is refreshed', async ({ page, context }) => {
  const token = await fixtureToken(context, 'preview-checkin@example.invalid');
  await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  await page.goto(base + '/');
  const composer = page.getByRole('textbox', { name: '询问 Orbit' });
  await composer.fill('/checkin 饮食记录');
  await composer.press('Enter');
  const card = page.getByRole('article', { name: '今日可打卡' });
  await card.getByRole('button', { name: '记录', exact: true }).first().click();
  const custom = card.getByRole('textbox', { name: '自定义标签' });
  const note = card.getByRole('textbox', { name: '备注' });
  await custom.fill('豆腐便当');
  await note.fill('留在首页的草稿');
  const refresh = page.waitForResponse(response => response.url() === base + '/api/checkin/day' && response.ok());
  await page.evaluate(() => window.dispatchEvent(new Event('orbit:data-change')));
  const label = card.getByRole('group', { name: '预置标签' }).getByRole('button', { name: '蔬菜' });
  await label.click();
  await (await refresh).finished();
  await expect(label).toHaveAttribute('aria-pressed', 'true');
  await expect(custom).toHaveValue('豆腐便当');
  await expect(note).toHaveValue('留在首页的草稿');
});

test('today marks cross-date planned times and shows concise availability states', async ({ page, context }) => {
  const token = await fixtureToken(context, 'preview-checkin@example.invalid');
  await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  await page.clock.setFixedTime(new Date('2026-12-05T19:00:00+08:00'));
  const day = '2026-12-05';
  const entry = (name: string, day: string, time: string, state: CheckinEntry['state']): CheckinEntry => {
    const start = +new Date(day + 'T' + time + ':00+08:00');
    return { instanceId: name, projectId: name, day, config: { ...CHECKIN_DEFAULT, name, fields: ['note'] }, state,
      startsAt: new Date(start).toISOString(), opensAt: new Date(start - 43_200_000).toISOString(), endsAt: new Date(start + 43_200_000).toISOString() };
  };
  const instances = [
    entry('早间护理', day, '06:00', 'missed'),
    entry('次日打卡', '2026-12-06', '02:00', 'open'),
  ];
  await page.route('**/api/checkin/day', route => route.fulfill({ json: { day, today: day, oldest: '2026-11-29', timezone: 'Asia/Shanghai', instances, adHoc: [] } }));
  await page.goto(base + '/checkin');
  const list = page.getByRole('region', { name: '计划打卡' });
  const expired = list.getByRole('listitem').filter({ hasText: '早间护理' });
  await expect(expired.locator('time')).toHaveText('06:00');
  await expect(expired).toContainText('已过期');
  await expect(expired.getByRole('button')).toHaveCount(0);
  const nextDay = list.getByRole('listitem').filter({ hasText: '次日打卡' });
  await expect(nextDay.locator('time')).toHaveText('次日 02:00');
  await nextDay.getByRole('button', { name: '记录：次日打卡' }).click();
  const sheet = page.getByRole('dialog', { name: '次日打卡' });
  await expect(sheet).toBeVisible();
  await sheet.getByRole('button', { name: '取消' }).click();

  await page.clock.setFixedTime(new Date('2026-12-06T01:00:00+08:00'));
  instances.splice(0, instances.length,
    entry('昨日宵夜', day, '23:00', 'open'),
    entry('夜间护理', '2026-12-06', '22:00', 'upcoming'));
  await page.unroute('**/api/checkin/day');
  await page.route('**/api/checkin/day', route => route.fulfill({ json: {
    day: '2026-12-06', today: '2026-12-06', oldest: '2026-11-30', timezone: 'Asia/Shanghai', instances, adHoc: [],
  } }));
  await page.reload();
  const previousDay = list.getByRole('listitem').filter({ hasText: '昨日宵夜' });
  await expect(previousDay.locator('time')).toHaveText('昨日 23:00');
  await expect(previousDay.getByRole('button', { name: '记录：昨日宵夜' })).toBeEnabled();
  const upcoming = list.getByRole('listitem').filter({ hasText: '夜间护理' });
  await expect(upcoming).toContainText('未开放');
  await expect(upcoming.getByRole('button')).toHaveCount(0);
  await expect(list).not.toContainText(/开放至|可记录至|\d{2}:\d{2} 开放/);
});

test('monthly chart can retry failure, preserves filters and shows an empty month', async ({ page, context }) => {
  const token = await fixtureToken(context, 'preview-checkin@example.invalid');
  await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  let healthy = false;
  await page.route('**/api/checkin/month?*', route => healthy ? route.continue() : route.fulfill({ status: 503, json: { error: '统计暂时无法更新' } }));
  await page.goto(base + '/checkin?view=statistics&month=2024-02');
  await expect(page.getByText('统计暂时无法更新')).toBeVisible();
  healthy = true;
  await page.getByRole('button', { name: '重试', exact: true }).click();
  await expect(page.getByRole('region', { name: '月度总览' })).toBeVisible();
  await expect(page.getByText('这个月暂无项目记录')).toBeVisible();
  await expect(page.getByRole('slider', { name: '选择日期查看完成明细' })).toHaveAttribute('aria-valuemax', '29');
  await expect(page).toHaveURL(/month=2024-02/);
});

test('fixed toolbar, free labels, skip and restore work through the check-in sheets', async ({ page, context, request }) => {
  const token = await fixtureToken(context, test.info().retry
    ? 'preview-checkin-retry@example.invalid' : 'preview-checkin-actions@example.invalid');
  const headers = { Authorization: 'Bearer ' + token };
  const project = await (await request.post(base + '/api/checkin/projects', { headers, data: {
    ...CHECKIN_DEFAULT, name: '三餐自定义记录', fields: ['choice'], required: ['choice'], options: ['早餐'], multi: true,
  } })).json();
  await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(base + '/checkin');
  await expect(page.getByRole('button', { name: '新建项目', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '随手记录', exact: true })).toHaveCount(0);
  const notes = page.getByRole('region', { name: '随手记' });
  const quick = notes.getByRole('textbox', { name: '随手记正文' });
  await quick.fill('不关联项目的随手记');
  await quick.press('Enter');
  const free = notes.getByRole('listitem').filter({ hasText: '不关联项目的随手记' });
  await expect(free).toContainText('自由记');
  await free.getByRole('button', { name: '编辑' }).click();
  const editor = notes.getByRole('listitem').filter({ has: page.getByRole('textbox', { name: '编辑随手记正文' }) });
  await editor.getByRole('textbox').fill('编辑后的随手记');
  await editor.getByRole('button', { name: '保存' }).click();
  const edited = notes.getByRole('listitem').filter({ hasText: '编辑后的随手记' });
  await expect(edited).toBeVisible();
  await edited.getByRole('button', { name: '删除', exact: true }).click();
  await page.getByRole('dialog', { name: '删除这条随手记？' }).getByRole('button', { name: '删除', exact: true }).click();
  await expect(edited).toHaveCount(0);
  await notes.getByRole('combobox', { name: '关联项目' }).click();
  await page.getByRole('option', { name: project.config.name }).click();
  await quick.fill('带项目标签的随手记');
  await notes.getByRole('button', { name: '保存随手记' }).click();
  await expect(notes.getByRole('listitem').filter({ hasText: '带项目标签的随手记' })).toContainText(project.config.name);
  await notes.getByRole('button', { name: '撤销', exact: true }).click();
  await expect(notes.getByRole('listitem').filter({ hasText: '带项目标签的随手记' })).toHaveCount(0);

  await page.getByRole('tab', { name: '历史' }).click();
  await page.getByRole('button', { name: '随手补录' }).click();
  const picker = page.getByRole('dialog', { name: '随手补录' });
  await picker.getByRole('combobox').click();
  await page.getByRole('option', { name: project.config.name }).click();
  await picker.getByRole('button', { name: '继续' }).click();
  const record = page.getByRole('dialog', { name: project.config.name });
  await record.getByRole('button', { name: '未完成·跳过', exact: true }).click();
  await expect(record.getByText(/无需填写必填项/)).toBeVisible();
  await record.getByRole('textbox', { name: '备注' }).fill('有一顿没吃');
  await record.getByRole('button', { name: '保存记录' }).click();
  await expect(page.getByRole('region', { name: '随手记' })).toContainText('有一顿没吃');
  await page.getByRole('region', { name: '随手记' }).getByRole('listitem').filter({ hasText: project.config.name })
    .getByRole('button', { name: '编辑' }).click();
  const editRecord = page.getByRole('dialog', { name: '编辑记录' });
  await editRecord.getByRole('button', { name: '未达标', exact: true }).click();
  await expect(editRecord.getByRole('button', { name: '未达标', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await editRecord.getByRole('button', { name: '已完成', exact: true }).click();
  const custom = editRecord.getByRole('textbox', { name: '自定义标签' });
  await custom.fill('自带午餐');
  await custom.press('Enter');
  await expect(editRecord.getByRole('button', { name: '移除标签 自带午餐' })).toBeVisible();
  await editRecord.getByRole('checkbox', { name: '顺便加入该项目常用选项' }).check();
  await editRecord.getByRole('button', { name: '保存记录' }).click();
  await expect(page.getByRole('region', { name: '随手记' })).toContainText('自带午餐');
  await page.getByRole('tab', { name: '项目' }).click();
  await page.getByRole('button', { name: '编辑项目：' + project.config.name }).click();
  const projectSheet = page.getByRole('dialog', { name: '编辑项目' });
  await projectSheet.getByRole('button', { name: '移除选项：自带午餐' }).click();
  const input = projectSheet.getByRole('textbox', { name: '常用选项' });
  await input.evaluate(element => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', '午餐\n晚餐');
    element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
  });
  await expect(projectSheet.getByRole('button', { name: '移除选项：午餐' })).toBeVisible();
  await expect(projectSheet.getByRole('button', { name: '移除选项：晚餐' })).toBeVisible();
  // Archive before the list refresh can return. The save response already carries the new revision.
  let resume!: () => void;
  const hold = new Promise<void>(resolve => { resume = resolve; });
  await page.route('**/api/checkin/projects', async route => {
    await hold;
    await route.continue();
  }, { times: 1 });
  const row = page.getByRole('listitem').filter({ hasText: project.config.name });
  const patch = () => page.waitForResponse(response =>
    response.request().method() === 'PATCH' && response.url() === base + '/api/checkin/projects/' + project.projectId);
  try {
    const savedResponse = patch();
    await projectSheet.getByRole('button', { name: '保存项目' }).click();
    const saved = await (await savedResponse).json();
    expect(saved.config.options).toEqual(['早餐', '午餐', '晚餐']);
    await row.getByRole('button', { name: '归档', exact: true }).click();
    const archiveResponse = patch();
    await page.getByRole('dialog', { name: '归档项目？' }).getByRole('button', { name: '归档', exact: true }).click();
    const response = await archiveResponse;
    expect(response.status()).toBe(200);
    expect(response.request().postDataJSON()).toMatchObject({
      revisionId: saved.id, options: saved.config.options, status: 'archived',
    });
  } finally { resume(); }
  const archived = page.getByText(/^已归档（\d+）$/);
  await expect(archived).toBeVisible();
  await expect(row).toBeHidden();
  await archived.click();
  await expect(row.getByRole('button', { name: '恢复' })).toHaveClass(/oui-button--quiet/);
  await row.getByRole('button', { name: '恢复' }).click();
  await expect(page.getByRole('status').filter({ hasText: project.config.name + '已恢复' })).toBeVisible();
  await expect(row.getByRole('button', { name: '编辑项目：' + project.config.name })).toBeVisible();
});

test('checkin project validation returns focus and protects only changed values', async ({ page, context }) => {
  const token = await fixtureToken(context, 'preview-checkin@example.invalid');
  await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  await page.goto(base + '/checkin');
  await page.getByRole('button', { name: '新建项目', exact: true }).click();
  await page.route('**/api/checkin/projects', route => route.fulfill({status:422, json:{error:'请更换项目名称'}}));
  const name = page.locator('#checkin-project-name');
  await name.fill('散步');
  await page.getByRole('button', { name: '保存项目' }).click();
  await expect(name).toBeFocused();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '继续编辑' }).click();
  await expect(name).toHaveValue('散步');
  await name.fill('');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test.describe('check-in picker dates', () => {
  test.use({ timezoneId: 'Pacific/Kiritimati', viewport: { width: 768, height: 850 } });
  test('history and actual time show the same reference day as the check-in window', async ({ page, context }) => {
    const token = await fixtureToken(context, 'preview-checkin@example.invalid');
    await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
    const day = '2032-02-29';
    await page.clock.setFixedTime(new Date(day + 'T16:05:00-08:00'));
    await page.route('**/api/checkin/day', route => route.fulfill({ json: {
      day, today: day, timezone: 'America/Los_Angeles', oldest: '2032-02-23', adHoc: [],
      instances: [{ instanceId: 'leap', projectId: 'february', day, state: 'open',
        config: { ...CHECKIN_DEFAULT, name: '闰日记录', fields: ['note'] },
        startsAt: '2032-03-01T00:00:00Z', opensAt: '2032-02-29T12:00:00Z', endsAt: '2032-03-01T12:00:00Z' }],
    } }));
    await page.goto(base + '/checkin?view=history');
    await page.getByRole('button', { name: '选择历史日期' }).click();
    const grid = page.getByRole('dialog', { name: '选择历史日期' });
    await expect(grid.getByRole('button', { name: day })).toHaveAttribute('aria-current', 'date');
    await expect(grid.getByRole('button', { name: '2032-03-01' })).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(grid).toHaveCount(0);
    await page.getByRole('button', { name: '记录：闰日记录' }).click();
    const sheet = page.getByRole('dialog', { name: '闰日记录' });
    await sheet.getByRole('button', { name: '填写实际发生时间' }).click();
    await expect(sheet.getByRole('textbox', { name: '实际发生日期' })).toHaveValue(day);
    await sheet.getByRole('button', { name: '选择实际发生日期' }).click();
    const actual = page.getByRole('dialog', { name: '选择实际发生日期' });
    const current = actual.getByRole('button', { name: day });
    await expect(current).toHaveAttribute('aria-current', 'date');
    await expect(current).toBeFocused();
    await current.click({ trial: true });
    await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all(document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity)
        .map(a => a.finished.catch(() => {})));
    });
    await verifyLayout(page, 768, 'checkin-date');
    await page.keyboard.press('Escape');
    await expect(actual).toHaveCount(0);
    await expect(sheet.getByRole('button', { name: '选择实际发生日期' })).toBeFocused();
  });
});
