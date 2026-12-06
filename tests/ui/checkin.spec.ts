import { expect, test, type Page } from '@playwright/test';
import { CHECKIN_DEFAULT } from '../../src/utils/checkin';
import { localCheckinTime } from '../../src/features/checkin/api';
import { fixtureToken } from './auth-fixture';

const base = 'http://127.0.0.1:4187';
async function verifyLayout(page: Page, width: number, label: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  await page.screenshot({ path: test.info().outputPath(label + '.png'), animations: 'disabled' });
}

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
      await expect(page.getByRole('region', { name: '计划打卡' }).getByText('喝一杯水', { exact: true }).first()).toBeVisible();
      await expect(page.getByRole('region', { name: '随手记' }).getByRole('textbox')).toBeVisible();
      await verifyLayout(page, width, 'checkin-list');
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
      await page.getByRole('button', { name: '上个月' }).click();
      const rhythm = page.getByRole('region', { name: '每日节奏' });
      await expect(rhythm.getByRole('button', { name: /月1日，/ })).toBeVisible();
      await expect(page.getByRole('img', { name: '本月数值走势' }).first()).toBeVisible();
      const days = rhythm.getByRole('group', { name: '选择日期查看完成明细' });
      await days.getByRole('button').first().click();
      await expect(days.getByRole('button').first()).toHaveAttribute('aria-pressed', 'true');
      await page.keyboard.press('ArrowRight');
      await expect(days.getByRole('button').nth(1)).toHaveAttribute('aria-pressed', 'true');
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
    const surface = element.closest('.home-card-stage, .home-cards-expanded')!;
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
  await expect(page.getByRole('group', { name: '选择日期查看完成明细' }).getByRole('button')).toHaveCount(29);
  await expect(page).toHaveURL(/month=2024-02/);
});

test('fixed toolbar, free labels, skip and restore work through the check-in sheets', async ({ page, context, request }) => {
  const token = await fixtureToken(context, 'preview-checkin-actions@example.invalid');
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
  const custom = editRecord.getByRole('textbox', { name: /自定义本次内容/ });
  await custom.fill('自带午餐');
  await custom.press('Enter');
  await expect(editRecord.getByRole('button', { name: '自带午餐' })).toHaveAttribute('aria-pressed', 'true');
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
  await projectSheet.getByRole('button', { name: '保存项目' }).click();
  const row = page.getByRole('listitem').filter({ hasText: project.config.name });
  await row.getByRole('button', { name: '归档', exact: true }).click();
  await page.getByRole('dialog', { name: '归档项目？' }).getByRole('button', { name: '归档', exact: true }).click();
  const archived = page.getByText(/^已归档（\d+）$/);
  await expect(archived).toBeVisible();
  await expect(row).toBeHidden();
  await archived.click();
  await expect(row.getByRole('button', { name: '恢复' })).toHaveClass(/oui-button--quiet/);
  await row.getByRole('button', { name: '恢复' }).click();
  await expect(page.getByRole('status').filter({ hasText: project.config.name + '已恢复' })).toBeVisible();
  await expect(row.getByRole('button', { name: '编辑项目：' + project.config.name })).toBeVisible();
});
