import { test, expect } from '@playwright/test';
import { fixtureToken } from './auth-fixture';
import { checkVisual } from './visual-check';
const base = 'http://127.0.0.1:4187';
test('plan validation keeps the first error focused and failed changes editable', async ({page,context}) => {
  const token=await fixtureToken(context,'preview-guards@example.invalid');await context.addInitScript(token=>localStorage.setItem('aicalendar_token',token),token);
  const native:string[]=[];page.on('dialog',async d=>{native.push(d.type());await d.dismiss();});
  await page.route('**/api/ai-schedule/history?*',async route=>{
    const response=await route.fetch(),data=await response.json();
    data.messages=[{id:'synthetic-validation',role:'assistant',type:'plan',text:'合成计划验证',timestamp:new Date().toISOString(),plan:{id:'synthetic-validation',expiresAt:new Date(Date.now()+60000).toISOString(),revision:1,state:'pending',warnings:[],operations:[{key:'0',type:'create',title:'合成验证待办',isUnscheduled:true}]}}];
    await route.fulfill({response,json:data});
  });
  let saves=0;await page.route('**/api/ai-chat/plans/synthetic-validation/operations/0',route=>{saves++;return route.fulfill({status:503,json:{error:'合成保存失败，请重试'}});});
  await page.goto(base+'/assistant');await page.getByRole('button',{name:'编辑计划项 合成验证待办',exact:true}).click();const editor=page.locator('.ai-plan-operation-editor'),title=editor.locator('[data-plan-field="title"] input');
  await title.fill('');await editor.getByRole('button',{name:'保存这项',exact:true}).click();await expect(editor.getByRole('alert')).toHaveText('标题不能为空');await expect(title).toBeFocused();expect(saves).toBe(0);
  await title.fill('失败后保留的修改');await editor.getByRole('button',{name:'保存这项',exact:true}).click();await expect(editor.getByRole('alert')).toHaveText('合成保存失败，请重试');await expect(title).toHaveValue('失败后保留的修改');expect(saves).toBe(1);expect(native).toEqual([]);
});
test('calendar detail icons keep their keyboard focus and the editor preserves an existing reminder', async ({ page, context }) => {
  const token = await fixtureToken(context, 'preview-guards@example.invalid');
  const headers = { Authorization: 'Bearer ' + token };
  await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  const today = new Date().toLocaleDateString('sv-SE');
  const response = await context.request.post(base + '/api/schedules', { headers, data: {
    title: '合成详情确认', type: 'event', start_time: today + 'T10:00:00', calendar_id: 'personal',
    priority: 'medium', category: 'other', reminders: ['17', '30'],
  } });
  expect(response.ok()).toBe(true);
  const id = (await response.json()).schedule.id;
  const api = base + '/api/schedules/' + id;
  try {
    await page.setViewportSize({ width: 664, height: 871 });
    await page.goto(base + '/schedule');
    await page.getByRole('radio', { name: '切换到日程视图', exact: true }).click();
    const row = page.locator(`.agenda-view [data-schedule-id="${id}"]`);
    await row.press('Enter');
    const detail = page.getByRole('dialog', { name: '合成详情确认', exact: true });
    const close = detail.getByRole('button', { name: '关闭事项详情', exact: true });
    await expect(close).toBeFocused();
    await expect(close).toHaveCSS('outline-style', 'solid');
    await expect(detail.locator('.schedule-detail-header')).toHaveCSS('overflow', 'visible');
    const actions = detail.getByRole('group', { name: '事项操作', exact: true });
    const trigger = actions.getByRole('button', { name: '删除', exact: true });
    const edit = actions.getByRole('button', { name: '编辑', exact: true });
    await expect(actions.getByRole('button')).toHaveCount(3);
    await expect(edit).toHaveText('');
    await edit.hover();
    await expect(detail.getByRole('tooltip')).toHaveText('编辑');

    await trigger.click();
    const popup = page.getByRole('dialog', { name: '删除日程？', exact: true });
    await expect(popup).toBeVisible();
    expect(await popup.evaluate(element => !!element.closest('dialog[open]'))).toBe(true);
    await page.keyboard.press('Escape');
    await expect(popup).toHaveCount(0);
    await expect(detail).toBeVisible();
    await expect(trigger).toBeFocused();
    expect((await context.request.get(api, { headers })).ok()).toBe(true);

    await edit.click();
    const editor = page.locator('.schedule-form-modal');
    await expect(editor).toHaveAttribute('data-schedule-kind', 'event');
    const save = editor.getByRole('button', { name: '保存修改', exact: true });
    const eventColor = await save.evaluate(button => getComputedStyle(button).backgroundColor);
    await editor.getByRole('button', { name: '待办', exact: true }).click();
    await expect(editor).toHaveAttribute('data-schedule-kind', 'todo');
    await expect(save).not.toHaveCSS('background-color', eventColor);
    await editor.getByRole('button', { name: '日程', exact: true }).click();
    await expect(editor.getByRole('button', { name: '自定义', exact: true })).toHaveCount(0);
    await expect(editor.getByText('当前提醒：提前 17 分钟', { exact: true })).toBeVisible();
    await editor.getByLabel('日程标题', { exact: true }).fill('合成详情已编辑');
    await save.click();
    await expect(editor).toHaveCount(0);
    const saved = (await (await context.request.get(api, { headers })).json()).schedule;
    expect(saved.title).toBe('合成详情已编辑');
    expect(saved.reminders).toEqual(['17', '30']);
  } finally {
    await context.request.delete(api, { headers });
  }
});
for (const [width,height] of [[390,844],[430,932],[768,1024],[1440,900]]) for (const theme of ['light','dark']) test(`confirmation ${width} ${theme}: nested cancel, busy, failure and one delete`, async ({page,context}) => {
  const token = await fixtureToken(context,'preview-guards@example.invalid'), headers = {Authorization:'Bearer '+token};
  await context.addInitScript(({token,theme})=>{localStorage.setItem('aicalendar_token',token);localStorage.setItem('theme',theme);},{token,theme});await page.setViewportSize({width,height});await page.emulateMedia({reducedMotion:'reduce'});
  const native:string[]=[];page.on('dialog',async d=>{native.push(d.type());await d.dismiss();});
  await page.goto(base+'/schedule');const add=page.getByRole('button',{name:'添加日程',exact:true});await add.click();const form=page.getByRole('dialog',{name:'新增日程',exact:true});
  await form.getByLabel('日程标题',{exact:true}).fill('不会丢失的合成草稿');await form.getByRole('button',{name:'关闭日程编辑',exact:true}).click();
  const discard=page.getByRole('dialog',{name:'放弃未保存的修改？',exact:true});await expect(discard).toBeVisible();await expect(discard.getByRole('button',{name:'取消',exact:true})).toBeFocused();
  await checkVisual(page,`confirmation-discard-${width}-${theme}.png`,false,false);await page.keyboard.press('Escape');await expect(discard).toHaveCount(0);await expect(form.getByLabel('日程标题',{exact:true})).toHaveValue('不会丢失的合成草稿');
  await form.getByRole('button',{name:'关闭日程编辑',exact:true}).click();await discard.getByRole('button',{name:'放弃修改',exact:true}).click();await expect(form).toHaveCount(0);await expect(add).toBeFocused();
  const title=`确认删除合成待办 ${width} ${theme}`;
  const created=await context.request.post(base+'/api/schedules',{headers,data:{title,type:'todo',is_unscheduled:true,start_time:'2020-01-01T09:00:00',calendar_id:'personal',priority:'medium',category:'other'}});expect(created.ok()).toBe(true);const id=(await created.json()).schedule.id;
  await page.goto(base+'/today');await page.getByRole('button',{name:'查看全部挂起待办',exact:true}).click();const drawer=page.getByRole('dialog',{name:'无固定期限待办',exact:true});
  const trigger=drawer.getByRole('button',{name:'更多操作：'+title,exact:true});const ask=async()=>{await trigger.click();await page.getByRole('menuitem',{name:'删除',exact:true}).click();};
  let calls=0, release!:()=>void;const hold=new Promise<void>(resolve=>release=resolve);
  await page.route(`**/api/schedules/${id}`,async route=>{if(route.request().method()!=='DELETE')return route.continue();calls++;if(calls===1)return route.fulfill({status:503,json:{error:'合成删除失败'}});await hold;return route.continue();});
  await ask();const popup=page.getByRole('dialog',{name:'删除待办？',exact:true});await expect(popup).toBeVisible();await popup.getByRole('button',{name:'取消',exact:true}).click();expect(calls).toBe(0);await expect(trigger).toBeFocused();
  await ask();await popup.getByRole('button',{name:'删除待办',exact:true}).click();await expect(popup.getByRole('alert')).toContainText('操作未完成');expect((await context.request.get(base+'/api/schedules/'+id,{headers})).ok()).toBe(true);await expect(page.locator(`[data-confirm-anchor="todo-${id}"]`)).toHaveCount(1);
  await checkVisual(page,`confirmation-delete-error-${width}-${theme}.png`,false,false);
  await popup.getByRole('button',{name:'删除待办',exact:true}).click();await expect(popup.getByRole('button',{name:'取消',exact:true})).toBeDisabled();await page.keyboard.press('Escape');await expect(popup).toBeVisible();expect(calls).toBe(2);
  release();await expect(popup).toHaveCount(0);await expect(trigger).toHaveCount(0);expect(calls).toBe(2);expect((await context.request.get(base+'/api/schedules/'+id,{headers})).status()).toBe(404);expect(native).toEqual([]);
});
for(const width of [390,1440])test(`tools dialogs ${width}: names, cancel, import and clipboard fallback`,async({page,context})=>{
  const token=await fixtureToken(context,'preview-guards@example.invalid');await context.addInitScript(token=>localStorage.setItem('aicalendar_token',token),token);await page.setViewportSize({width,height:width===390?844:900});
  const native:string[]=[];page.on('dialog',async d=>{native.push(d.type());await d.dismiss();});await page.goto(base+'/tools/poker-tracker/');const add=page.getByTitle('新建档案',{exact:true});await add.click();let dialog=page.getByRole('dialog',{name:'新建档案',exact:true});await dialog.getByRole('button',{name:'取消',exact:true}).click();await expect(add).toBeFocused();
  await add.click();await dialog.getByRole('textbox',{name:'新建档案',exact:true}).fill('合成档案');await dialog.getByRole('button',{name:'创建档案',exact:true}).click();await expect(page.getByRole('button',{name:'删除档案：合成档案',exact:true})).toBeVisible();
  const beforeRename=await page.evaluate(()=>localStorage.getItem('poker-tracker-v2'));await page.getByTitle('重命名当前档案',{exact:true}).click();dialog=page.getByRole('dialog',{name:'重命名档案',exact:true});await dialog.getByRole('textbox').fill('   ');await dialog.getByRole('button',{name:'保存名称',exact:true}).click();await expect(dialog.getByRole('alert')).toHaveText('请输入内容');expect(await page.evaluate(()=>localStorage.getItem('poker-tracker-v2'))).toBe(beforeRename);await dialog.getByRole('button',{name:'取消',exact:true}).click();
  await page.getByTitle('重命名当前档案',{exact:true}).click();await dialog.getByRole('textbox').fill('合成改名');await dialog.getByRole('button',{name:'保存名称',exact:true}).click();await expect(page.getByRole('button',{name:'删除档案：合成改名',exact:true})).toBeVisible();
  const state=await page.evaluate(()=>localStorage.getItem('poker-tracker-v2'));await page.getByRole('button',{name:'删除档案：合成改名',exact:true}).click();dialog=page.getByRole('dialog',{name:'删除档案？',exact:true});await checkVisual(page,`tool-delete-${width}.png`,false,false);await page.keyboard.press('Escape');expect(await page.evaluate(()=>localStorage.getItem('poker-tracker-v2'))).toBe(state);
  await page.locator('#importInput').setInputFiles({name:'synthetic.json',mimeType:'application/json',buffer:Buffer.from(state!)});await page.getByRole('dialog',{name:'覆盖全部档案？',exact:true}).getByRole('button',{name:'取消',exact:true}).click();expect(await page.evaluate(()=>localStorage.getItem('poker-tracker-v2'))).toBe(state);
  await page.goto(base+'/tools/codex-usage-dashboard-v3-1/');await page.evaluate(()=>{Object.defineProperty(navigator,'clipboard',{configurable:true,value:{readText:async()=>{throw new Error('synthetic permission denied');},writeText:async()=>{throw new Error('synthetic permission denied');}}});});
  await page.locator('#pasteBtn').click();dialog=page.getByRole('dialog',{name:'粘贴 ccusage JSON',exact:true});await expect(dialog.getByRole('textbox')).toBeFocused();await checkVisual(page,`tool-paste-${width}.png`,false,false);await page.keyboard.press('Escape');await expect(page.locator('#pasteBtn')).toBeFocused();
  await page.locator('#updateCcusageBtn').click();dialog=page.getByRole('dialog',{name:'复制更新命令',exact:true});await expect(dialog.getByRole('textbox')).toHaveAttribute('readonly','');await expect(dialog.getByRole('textbox')).not.toBeEmpty();await dialog.getByRole('button',{name:'完成',exact:true}).click();
  await page.locator('#copyDailyCmd').click();dialog=page.getByRole('dialog',{name:'手动复制',exact:true});await expect(dialog.getByRole('textbox')).toHaveAttribute('readonly','');expect(await dialog.getByRole('textbox').evaluate((e:HTMLTextAreaElement)=>e.selectionEnd-e.selectionStart)).toBeGreaterThan(0);await dialog.getByRole('button',{name:'完成',exact:true}).click();
  await page.locator('#pasteBtn').click();dialog=page.getByRole('dialog',{name:'粘贴 ccusage JSON',exact:true});await dialog.getByRole('textbox').fill(JSON.stringify({daily:[{date:'2026-10-20',inputTokens:1,outputTokens:2,totalTokens:3,totalCost:0}]}));await dialog.getByRole('button',{name:'导入 JSON',exact:true}).click();await expect(page.locator('#sumEntries')).toHaveText('1');await expect(page.locator('#statusDetail')).toContainText('已更新 daily 数据');expect(native).toEqual([]);
});

test('day cards, import drafts, comments and cycles keep destructive actions named and cancellable', async ({ page, context }) => {
  const token = await fixtureToken(context, 'preview-guards@example.invalid');
  await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  await page.setViewportSize({ width: 390, height: 844 });
  const today = new Date().toLocaleDateString('sv-SE');
  const now = new Date().toISOString();
  const deletes: string[] = [];
  await page.route('**/api/**', async route => {
    const req = route.request();
    if (req.method() === 'DELETE') {
      deletes.push(new URL(req.url()).pathname);
      return route.fulfill({ status: 503, json: { error: '未删除合成记录' } });
    }
    const path = new URL(req.url()).pathname;
    if (path === '/api/schedules') return route.fulfill({ json: { schedules: [{
      id: 'demo', title: '合成事件', type: 'event', start_time: today+'T10:00:00', end_time: today+'T11:00:00',
      calendar_id: 'personal', priority: 'medium', category: 'other', reminders: [],
    }] } });
    if (path === '/api/library/demo') return route.fulfill({ json: {
      entry: { id: 'demo', title: '合成知识', tags: [], html: '<p>说明</p>', contentHash: 'demo', updatedAt: now, createdAt: now },
      versions: [], comments: [{ id: 'demo', content: '合成评论', createdAt: now }],
    } });
    if (path === '/api/cycle-reminders') return route.fulfill({ json: { tasks: [{
      id: 'demo', name: '合成周期', type: 'generic', enabled: true, config: { reminderOffsets: [1] },
    }] } });
    if (path === '/api/ai/imports') return route.fulfill({ json: { imports: [{
      id: 'demo', expiresAt: now, draft: { title: '合成草稿', kind: 'schedule', dueDate: today, reminderOffsets: [], warnings: [] },
    }] } });
    return route.continue();
  });
  for (const [path, name] of [['/schedule',`删除日程 ${today} 10:00 合成事件`], ['/library/demo','删除评论'], ['/import','丢弃草稿'], ['/reminders','删除周期提醒']]) {
    await page.goto(base + path);
    if (path === '/schedule') await page.getByLabel('切换到日视图', { exact: true }).click();
    if (path === '/import') await page.getByText('合成草稿', { exact: true }).click();
    const trigger = page.getByRole('button', { name, exact: true });
    await expect(trigger).toBeVisible();
    expect((await trigger.boundingBox())!.width).toBeGreaterThanOrEqual(44);
    await expect(trigger.locator('svg').first()).toHaveCSS('color', await trigger.evaluate(el => getComputedStyle(el).getPropertyValue('--orbit-destructive').trim()).then(hex => {
      const value = parseInt(hex.slice(1),16);
      return 'rgb(' + [value >> 16, (value >> 8) & 255, value & 255].join(', ') + ')';
    }));
    await trigger.press('Enter');
    const cancel = page.getByRole('button', { name: '取消', exact: true }).last();
    await cancel.click();
    await expect(trigger).toBeVisible();
    expect(deletes).toEqual([]);
    if (path === '/import') {
      await trigger.click();
      const confirm = page.getByText('丢弃草稿？', { exact: true });
      await expect(confirm).toBeVisible();
      await page.getByRole('button', { name, exact: true }).last().click();
      await expect(page.getByRole('alert').filter({ hasText: '丢弃草稿失败' })).toBeVisible();
      await expect(confirm).toBeVisible();
      await cancel.click();
      await expect(trigger).toBeVisible();
      expect(deletes.splice(0)).toEqual(['/api/ai/imports/demo']);
    }
  }
});

test('overlapping day entries keep titles and keyboard access instead of clipping quick actions', async ({ page, context }) => {
  const token = await fixtureToken(context, 'preview-guards@example.invalid');
  await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  await page.setViewportSize({ width: 390, height: 844 });
  const today = new Date().toLocaleDateString('sv-SE');
  // Exercise expired conflicts independently of local time and CI timezone.
  await page.clock.setFixedTime(new Date(today + 'T18:00:00'));
  const schedules = ['event','event','todo'].map((type, index) => ({
    id: 'day-' + index, type, title: '冲突事项' + index, calendar_id: 'personal',
    start_time: today+'T10:00:00', end_time: today+'T11:00:00', category: 'other', priority: 'medium', reminders: [],
  }));
  schedules.push({ ...schedules[0], id: 'earlier', title: '上一小时末尾', start_time: today+'T09:55:00' });
  await page.route('**/api/schedules*', route => route.fulfill({ json: { schedules } }));
  await page.goto(base + '/schedule');
  await page.getByLabel('切换到日视图', { exact: true }).click();
  for (const index of [0, 1]) {
    const card = page.locator(`.calendar-day-entry[data-schedule-id="day-${index}"]`);
    await expect(card).toBeVisible();
    await expect(card.locator('.calendar-entry-actions')).toBeHidden();
    const previous = page.locator('.calendar-day-entry[data-schedule-id="earlier"]');
    const previousBox = (await previous.boundingBox())!;
    expect(previousBox.y + previousBox.height).toBeLessThanOrEqual((await card.boundingBox())!.y);
    const title = card.locator('.schedule-title-primary');
    await title.scrollIntoViewIfNeeded();
    expect((await title.boundingBox())!.width).toBeGreaterThan(24);
    expect(await title.evaluate(el => {
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    })).toBe(true);
    await card.press('Enter');
    const detail = page.getByRole('dialog', { name: '冲突事项' + index, exact: true });
    await expect(detail.locator('.schedule-detail-header')).toBeVisible();
    const close = detail.getByRole('button', { name: '关闭事项详情' });
    await expect(close).toBeFocused();
    if (index === 0) await close.press('Enter');
    else await page.keyboard.press('Escape');
    await expect(detail).toBeHidden();
    await expect(card).toBeFocused();
  }
});

test('conflicting todo supports pointer cancellation and independent keyboard actions', async ({ page, context }) => {
  const token = await fixtureToken(context, 'preview-guards@example.invalid');
  await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  await page.setViewportSize({ width: 390, height: 844 });
  const today = new Date().toLocaleDateString('sv-SE');
  await page.clock.setFixedTime(new Date(today + 'T08:00:00'));
  const schedules = ['event','event','todo'].map((type, index) => ({
    id: 'day-' + index, type, title: '冲突事项' + index, calendar_id: 'personal',
    start_time: today+'T10:00:00', end_time: today+'T11:00:00', category: 'other', is_completed: false, priority: 'medium', reminders: [],
  }));
  schedules.push({ ...schedules[0], id: 'earlier', title: '上一小时末尾', start_time: today+'T09:55:00' });
  await page.route('**/api/schedules*', route => route.fulfill({ json: { schedules } }));
  let writes = 0;
  await page.route('**/api/schedules/day-2/toggle', route => {
    writes++;
    schedules[2].is_completed = !schedules[2].is_completed;
    return route.fulfill({ json: { schedule: schedules[2] } });
  });
  await page.goto(base + '/schedule');
  await page.getByLabel('切换到日视图', { exact: true }).click();
  const todo = page.locator('[data-schedule-id="day-2"]');
  const button = todo.getByRole('button', { name: '标记待办已完成' });
  const undo = todo.getByRole('button', { name: '标记待办未完成' });
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    const banner = page.locator('.calendar-conflict-banner');
    const heading = banner.getByText('4 个事项存在时间冲突', { exact: true });
    await expect(heading).toBeVisible();
    expect(await heading.evaluate(el => el.clientHeight <= parseFloat(getComputedStyle(el).lineHeight) + 1)).toBe(true);
    expect(await banner.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await button.scrollIntoViewIfNeeded();
    const box = (await button.boundingBox())!;
    const badge = (await todo.getByRole('img', { name: '时间冲突' }).boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(badge.x);
    const prev = (await page.locator('.calendar-day-entry[data-schedule-id="earlier"]').boundingBox())!;
    expect(prev.y + prev.height).toBeLessThanOrEqual(box.y);
    const before = writes;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(2, 2);
    await page.mouse.up();
    await expect(button).toBeVisible();
    expect(writes).toBe(before);
    await button.click();
    await expect(undo).toBeVisible();
    await undo.press('Space');
    await expect(button).toBeVisible();
    await button.press('Enter');
    await expect(undo).toBeVisible();
    await undo.click();
    await expect(button).toBeVisible();
    expect(writes).toBe(before + 4);
    const detail = page.getByRole('dialog', { name: '冲突事项2', exact: true });
    await expect(detail).toBeHidden();
    await todo.press('Enter');
    await expect(detail).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(todo).toBeFocused();
  }
  await page.getByRole('button', { name: '关闭冲突提醒' }).press('Enter');
  await expect(page.locator('.calendar-conflict-banner')).toBeHidden();
  await expect(button).toBeVisible();
});

test.describe('calendar date boundaries', () => {
  test.use({ timezoneId: 'America/Los_Angeles' });
  for (const width of [390, 1440]) test(`an imported instant keeps the observed day and survives a title edit at ${width}`, async ({ context, page }) => {
    const token = await fixtureToken(context, 'preview-guards@example.invalid');
    await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.clock.setFixedTime(new Date('2030-12-31T16:00:00Z'));
    const event = {
      id: 'calendar-offset', title: '跨年日程', calendar_id: 'personal', type: 'event', priority: 'medium', category: 'work',
      start_time: '2031-01-01T00:35:10.042+08:00', end_time: '2031-01-01T01:15:02+08:00',
      all_day: false, is_completed: false, is_repeated: false, reminders: [],
    };
    const allDay = { ...event, id: 'calendar-day', title: '全天日期', all_day: true, start_time: '2030-12-31', end_time: undefined };
    const hidden = { ...event, id: 'calendar-hidden', type: 'todo', title: '无固定日期', is_unscheduled: true };
    const writes: Record<string, unknown>[] = [];
    await page.route(base + '/api/schedules', route => route.fulfill({
      json: { schedules: [event, allDay, hidden], timezone: 'Asia/Shanghai' },
    }));
    await page.route(base + '/api/schedules/' + event.id, route => {
      if (route.request().method() === 'PUT') {
        const body = route.request().postDataJSON();
        writes.push(body);
        return route.fulfill({ json: { schedule: { ...event, ...body } } });
      }
      return route.fulfill({ json: { schedule: event } });
    });
    await page.goto(base + '/schedule');
    await page.getByRole('radio', { name: '切换到日程视图', exact: true }).click();
    const day = page.locator('.agenda-view [data-agenda-date="2030-12-31"]');
    const row = day.locator('[data-schedule-id="calendar-offset"]');
    await expect(day.locator('[data-schedule-id="calendar-day"]')).toContainText('全天日期');
    await expect(page.locator('.agenda-view [data-schedule-id="calendar-hidden"]')).toHaveCount(0);
    await expect(row).toContainText('08:35');
    await expect(row).toContainText('09:15');
    await row.press('Enter');
    const detail = page.getByRole('dialog', { name: event.title, exact: true });
    await detail.getByRole('button', { name: '编辑', exact: true }).click();
    const editor = page.locator('.schedule-form-modal');
    await expect(editor.locator('#schedule-date-input')).toHaveValue('2030-12-31');
    await expect(editor.getByLabel('结束日期', { exact: true })).toHaveValue('2030-12-31');
    await editor.getByLabel('日程标题', { exact: true }).fill('跨年日程已核对');
    await page.screenshot({ path: test.info().outputPath(`calendar-offset-${width}.png`), animations: 'disabled' });
    await editor.getByRole('button', { name: '保存修改', exact: true }).click();
    await expect(editor).toHaveCount(0);
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({
      title: '跨年日程已核对', start_time: event.start_time, end_time: event.end_time, all_day: false,
    });
  });
});

test.describe('calendar edit transitions', () => {
  test.use({ timezoneId: 'America/New_York' });

  test('the previous and next month from the 31st never skip a short month', async ({ context, page }) => {
    const token = await fixtureToken(context, 'preview-guards@example.invalid');
    await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.clock.setFixedTime(new Date('2026-03-31T16:00:00Z'));
    await page.route(base + '/api/schedules', route => route.fulfill({ json: { schedules: [], timezone: 'UTC' } }));
    await page.goto(base + '/schedule');
    await page.getByRole('radio', { name: '切换到月视图', exact: true }).click();
    await expect(page.getByText('2026年3月', { exact: true }).filter({ visible: true }).first()).toBeVisible();
    await page.getByRole('button', { name: '上一月', exact: true }).click();
    await expect(page.getByText('2026年2月', { exact: true }).filter({ visible: true }).first()).toBeVisible();
    await page.getByRole('button', { name: '回到今天', exact: true }).click();
    await expect(page.getByText('2026年3月', { exact: true }).filter({ visible: true }).first()).toBeVisible();
    await page.getByRole('button', { name: '下一月', exact: true }).click();
    await expect(page.getByText('2026年4月', { exact: true }).filter({ visible: true }).first()).toBeVisible();
  });

  test('editing the earlier side of a repeated hour keeps the end and the imported precision', async ({ context, page }) => {
    const token = await fixtureToken(context, 'preview-guards@example.invalid');
    await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.clock.setFixedTime(new Date('2026-11-01T04:15:00Z'));
    const event = {
      id: 'clock-fold', title: '回拨时段', calendar_id: 'personal', type: 'event', priority: 'medium', category: 'work',
      start_time: '2026-11-01T01:45:20-04:00', end_time: '2026-11-01T01:15:00.123456-05:00',
      all_day: false, is_completed: false, is_repeated: false, reminders: [],
    };
    const legacy = { ...event, id: 'distant', title: '历史日期', all_day: true, start_time: '0099-01-02', end_time: undefined };
    const writes: Record<string, unknown>[] = [];
    await page.route(base + '/api/schedules', route => route.fulfill({
      json: { schedules: [legacy, event], timezone: 'Asia/Shanghai' },
    }));
    await page.route(base + '/api/schedules/' + event.id, route => {
      if (route.request().method() === 'PUT') writes.push(route.request().postDataJSON());
      return route.fulfill({ json: { schedule: { ...event, ...writes[0] } } });
    });
    await page.goto(base + '/schedule');
    await page.getByRole('radio', { name: '切换到日程视图', exact: true }).click();
    await expect(page.locator('.agenda-view [data-agenda-date="0099-01-02"]')).toContainText('历史日期');
    const row = page.locator('.agenda-view [data-schedule-id="clock-fold"]');
    await expect(row).toContainText('01:45 (UTC-04:00)');
    await expect(row).toContainText('01:15 (UTC-05:00)');
    await row.press('Enter');
    const detail = page.getByRole('dialog', { name: event.title, exact: true });
    await detail.getByRole('button', { name: '编辑', exact: true }).click();
    const editor = page.locator('.schedule-form-modal');
    await editor.getByLabel('开始', { exact: true }).fill('01:40');
    await expect(editor.getByLabel('结束', { exact: true })).toHaveValue('01:15');
    await editor.getByRole('button', { name: '保存修改', exact: true }).click();
    await expect(editor).toHaveCount(0);
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ start_time: '2026-11-01T05:40:00.000Z', end_time: event.end_time });
  });
});

test.describe('calendar automatic end transitions', () => {
  test.use({ timezoneId: 'America/New_York' });
  for (const edit of ['automatic', 'manual', 'reconfirm']) test('the repeated end hour has an exact instant, ' + edit, async ({ context, page }) => {
    const token = await fixtureToken(context, 'preview-guards@example.invalid');
    await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.clock.setFixedTime(new Date('2026-11-01T04:15:00Z'));
    const event = {
      id: 'linked-fold', title: '自动联动回拨', calendar_id: 'personal', type: 'event', priority: 'medium', category: 'work',
      start_time: '2026-11-01T00:50:00-04:00', end_time: '2026-11-01T01:10:00-04:00',
      all_day: false, is_completed: false, is_repeated: false, reminders: [],
    };
    const writes: Record<string, unknown>[] = [];
    await page.route(base + '/api/schedules', route => route.fulfill({ json: { schedules: [event], timezone: 'UTC' } }));
    await page.route(base + '/api/schedules/' + event.id, route => {
      if (route.request().method() === 'PUT') writes.push(route.request().postDataJSON());
      return route.fulfill({ json: { schedule: { ...event, ...writes[0] } } });
    });
    await page.goto(base + '/schedule');
    await page.getByRole('radio', { name: '切换到日程视图', exact: true }).click();
    await page.locator('.agenda-view [data-schedule-id="linked-fold"]').press('Enter');
    await page.getByRole('dialog', { name: event.title, exact: true }).getByRole('button', { name: '编辑', exact: true }).click();
    const editor = page.locator('.schedule-form-modal');
    await editor.getByLabel('开始', { exact: true }).fill('01:40');
    const end = editor.getByLabel('结束', { exact: true });
    await expect(end).toHaveValue('01:40');
    if (edit === 'manual') await end.fill('01:55');
    if (edit === 'reconfirm') {
      await editor.getByRole('button', { name: '日程', exact: true }).click();
      await editor.getByText('指定时间', { exact: true }).click();
      for (const name of ['选择日期', '选择结束日期']) {
        await editor.getByRole('button', { name, exact: true }).click();
        await page.getByRole('button', { name: '2026-11-01', exact: true }).click();
      }
      await editor.getByRole('button', { name: '选择结束', exact: true }).click();
      await page.getByRole('button', { name: '确定', exact: true }).click();
      await expect(end).toHaveValue('01:40');
    }
    await editor.getByRole('button', { name: '保存修改', exact: true }).click();
    await expect(editor).toHaveCount(0);
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({
      start_time: '2026-11-01T05:40:00.000Z', end_time: edit === 'manual' ? '2026-11-01T05:55:00.000Z' : '2026-11-01T06:40:00.000Z',
    });
  });
});

test.describe('calendar midnight transitions', () => {
  test.use({ timezoneId: 'Africa/Cairo' });
  test('April includes its final Monday after the local midnight gap', async ({ context, page }) => {
    const token = await fixtureToken(context, 'preview-guards@example.invalid');
    await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.clock.setFixedTime(new Date('2029-04-15T12:00:00Z'));
    const event = {
      id: 'last-monday', title: '本月最后一天', calendar_id: 'personal', type: 'event', priority: 'medium', category: 'work',
      start_time: '2029-04-30', all_day: true, is_completed: false, is_repeated: false, reminders: [],
    };
    await page.route(base + '/api/schedules', route => route.fulfill({ json: { schedules: [event], timezone: 'Africa/Cairo' } }));
    await page.goto(base + '/schedule');
    await page.getByRole('radio', { name: '切换到月视图', exact: true }).click();
    await expect(page.locator('[data-schedule-id="last-monday"]')).toBeVisible();
  });
});

test('calendar detail verification reads before allowing another submission', async ({ page, context }) => {
  const token = await fixtureToken(context, 'preview-guards@example.invalid');
  await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  await page.goto(base + '/schedule');
  await page.locator('.calendar-add-button').first().click();
  const form = page.locator('.schedule-editor-dialog');
  await form.getByLabel('日程标题').fill('项目复盘');
  let posts = 0, reads = 0;
  await page.route('**/api/schedules', route => {
    if (route.request().method() === 'POST') { posts++; return route.abort(); }
    if (++reads === 1) return route.abort();
    const schedules = reads === 2 ? [{ id: 'similar', title: '项目复盘', start_time: '2026-12-27T09:00:00' }] : [];
    return route.fulfill({ json: { schedules } });
  });
  const submit = form.getByRole('button', { name: '添加日程' });
  const check = form.getByRole('button', { name: '核对日程' });
  await submit.click();
  await check.click();
  await expect(form.getByRole('alert')).toContainText('暂时无法核对');
  await check.click();
  await expect(form.getByRole('button', { name: '已保存，关闭' })).toBeVisible();
  await expect(submit).toHaveCount(0);
  await check.click();
  await expect(submit).toBeEnabled();
  await expect(form.getByLabel('日程标题')).toHaveValue('项目复盘');
  expect(posts).toBe(1);
});
