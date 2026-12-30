import { checkAlert } from './contrast';
import { diagnosticScreenshot } from './visual-check';
import { test, expect } from '@playwright/test';
import { fixtureToken } from './auth-fixture';
import { settingAction } from '../../src/utils/navigation-actions';
const base = 'http://127.0.0.1:4187';
const frozenItem = { id:'schedule:connected-fixture-1', sourceType:'schedule', sourceId:'connected-fixture-1', instanceId:null, scheduleId:'connected-fixture-1', type:'event', title:'推送时保存的事项标题', startTime:'2026-11-09T09:30:00', endTime:null, dueDate:null, allDay:false, completed:false, current:{available:true, completed:false, editable:true, scheduleId:'connected-fixture-1', href:'/schedule?schedule=connected-fixture-1'} };
const recurring = { ...frozenItem, id:'reminder:synthetic', type:'reminder', title:'提前三天提醒的周期报表', startTime:'2026-11-09T02:00:00Z', dueDate:'2026-11-12', current:{...frozenItem.current, editable:false, scheduleId:null, href:'/reminders'} };
const weekly = {reportId:'synthetic-weekly', start:'2026-11-02', end:'2026-11-08', timezone:'Asia/Shanghai', completed:9,created:4,notes:7,overdue:0,backlog:2, completedItems:Array.from({length:9},(_,i)=>({id:'done-'+i,title:i===0?'一个用于检验长标题完整换行且不遮挡日期的合成工作事项'.repeat(3):'合成完成事项 '+i,date:'2026-11-07T03:59:31Z',href:null})),pendingItems:[],upcoming:[],insights:[]};
test('daily completion writes the selected schedule or cycle and preserves the frozen snapshot', async ({page,context}) => {
  const token=await fixtureToken(context,'preview-guards@example.invalid'),headers={Authorization:'Bearer '+token};
  await context.addInitScript(token=>localStorage.setItem('aicalendar_token',token),token);
  const date=new Date().toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'});
  const created=await context.request.post(base+'/api/schedules',{headers,data:{title:'勾选验证日程',type:'event',start_time:date+'T10:00:00',calendar_id:'personal',priority:'medium',category:'other'}});
  expect(created.ok()).toBe(true);const schedule=(await created.json()).schedule;
  const reminder=await context.request.post(base+'/api/cycle-reminders',{headers,data:{type:'generic',name:'勾选验证周期',config:{templateKey:'custom',rule:{frequency:'monthly',anchorDate:date,advancePolicy:'calendar'},reminderOffsets:[0],reminderTime:'10:00',actionGuide:'',priority:'medium'}}});
  expect(reminder.ok()).toBe(true);const task=(await reminder.json()).task,cycle=task.currentCycle;
  const items=[{...frozenItem,id:'schedule:'+schedule.id,sourceId:schedule.id,scheduleId:schedule.id,title:schedule.title,current:{...frozenItem.current,scheduleId:schedule.id}},
    {...recurring,id:'reminder:'+cycle.id,sourceType:'reminder',sourceId:task.id,instanceId:cycle.id,title:task.name,current:{...recurring.current,editable:true}}];
  const timestamp = new Date().toISOString();
  let fail = true, calls = 0, scheduleDone = false, cycleDone = false;
  // Project only confirmed browser writes. A history poll must never start a second
  // API request that can outlive the page or race fixture deletion.
  page.on('response', response => {
    if (!response.ok() || response.request().method() !== 'POST') return;
    if (response.url() === base+'/api/schedules/'+schedule.id+'/toggle') scheduleDone = response.request().postDataJSON().completed;
    if (response.url() === base+'/api/cycle-reminders/'+task.id+'/complete') cycleDone = true;
  });
  // Hold the last completed projection until a newer refresh observes the external undo.
  let held = false, release!: () => void;
  const newer = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/ai-schedule/history?*', async route => {
    const currentItems = items.map(item => ({ ...item, current: { ...item.current,
      completed: item.sourceType === 'schedule' ? scheduleDone : cycleDone,
      editable: item.sourceType === 'schedule' || !cycleDone,
    }}));
    const stale = calls === 4 && scheduleDone;
    if (stale) { held = true; await newer; }
    await route.fulfill({json:{messages:[{id:'completion-card',role:'assistant',type:'text',text:'',timestamp,orbitMeta:{origin:'notification',dailyAction:{date,schemaVersion:1,timezone:'Asia/Shanghai',weather:{state:'unconfigured'},items:currentItems}}}],requests:[],nextBefore:null}});
    if (!stale && cycleDone) release();
  });
  await page.route('**/api/action-center/daily-action?*',route=>route.fulfill({json:{date,timezone:'Asia/Shanghai',capturedAt:new Date().toISOString(),items:[]}}));
  try {
    await page.goto(base+'/assistant');const card=page.getByRole('region',{name:'今日行动提醒',exact:true});
    await card.getByRole('button',{name:'查看今日最新',exact:true}).click();
    await card.getByRole('button',{name:'返回今日快照',exact:true}).click();
    await page.route(`**/api/schedules/${schedule.id}/toggle`,route=>{calls++;return fail?route.fulfill({status:503,json:{error:'合成写入失败'}}):route.continue();});
    await card.getByRole('button',{name:'完成日程：勾选验证日程',exact:true}).click();
    await expect(card.getByRole('alert')).toHaveText('合成写入失败');
    expect((await (await context.request.get(base+'/api/schedules/'+schedule.id,{headers})).json()).schedule.is_completed).toBe(false);
    fail=false;await card.getByRole('button',{name:'完成日程：勾选验证日程',exact:true}).click();
    await expect(card.getByRole('button',{name:'恢复日程：勾选验证日程',exact:true})).toHaveAttribute('aria-pressed','true');
    expect((await (await context.request.get(base+'/api/schedules/'+schedule.id,{headers})).json()).schedule.is_completed).toBe(true);
    await card.getByRole('button',{name:'恢复日程：勾选验证日程',exact:true}).click();
    await expect(card.getByRole('button',{name:'完成日程：勾选验证日程',exact:true})).toHaveAttribute('aria-pressed','false');expect(calls).toBe(3);
    await card.getByRole('button',{name:'完成日程：勾选验证日程',exact:true}).click();
    await expect(card.getByRole('button',{name:'恢复日程：勾选验证日程',exact:true})).toHaveAttribute('aria-pressed','true');
    await expect.poll(() => held, { message: 'hold the last completed history response' }).toBe(true);
    expect((await (await context.request.get(base+'/api/schedules/'+schedule.id,{headers})).json()).schedule.is_completed).toBe(true);
    const undo = await context.request.post(base+'/api/schedules/'+schedule.id+'/toggle',{headers,data:{completed:false}});
    expect(undo.ok()).toBe(true);
    scheduleDone = (await undo.json()).schedule.is_completed;
    expect(scheduleDone).toBe(false);
    await card.getByRole('button',{name:'完成周期事务：勾选验证周期',exact:true}).click();
    await expect(card.getByRole('button',{name:'已完成周期事务：勾选验证周期',exact:true})).toBeDisabled();
    const tasks=(await (await context.request.get(base+'/api/cycle-reminders',{headers})).json()).tasks;
    const updated=tasks.find((item:any)=>item.id===task.id);expect(updated.currentCycle.id).not.toBe(cycle.id);expect(updated.currentCycle.status).toBe('pending');
    await expect(card.getByRole('button',{name:'完成日程：勾选验证日程',exact:true})).toHaveAttribute('aria-pressed','false');
    await expect(card).toContainText('2 项待处理'); // 推送时事实不随当前完成状态改写。
  } finally {
    release();
    await page.unrouteAll({ behavior: 'wait' });
    await page.close();
    await context.request.delete(base+'/api/schedules/'+schedule.id,{headers});
    await context.request.delete(base+'/api/cycle-reminders/'+task.id,{headers});
  }
});
for (const [width,height] of [[390,844],[430,932],[768,1024],[1440,900]]) for (const theme of ['light','dark']) {
  test(`notification cards ${width} ${theme}: frozen/latest, original editor, weekly report`, async ({page,context}, testInfo) => {
    const token=await fixtureToken(context,'preview@example.invalid');
    await context.addInitScript(({token,theme})=>{localStorage.setItem('aicalendar_token',token);localStorage.setItem('theme',theme);},{token,theme});
    await page.setViewportSize({width,height});
    let failLatest=false;
    const meta={origin:'notification', dailyAction:{date:'2026-11-09',schemaVersion:1,capturedAt:'2026-11-08T23:00:00Z',timezone:'Asia/Shanghai',weather:{state:'available',place:'合成城市',description:'晴',code:1,low:2,high:13,rain:0,cached:false},items:[frozenItem,recurring]}};
    const history=[{id:'daily-card',role:'assistant',type:'text',text:'RAW_DAILY',timestamp:'2026-11-09T07:00:00',orbitMeta:meta},{id:'weekly-card',role:'assistant',type:'text',text:'RAW_WEEKLY',timestamp:'2026-11-08T20:00:00',orbitMeta:{origin:'notification',weeklyReport:weekly}}];
    history.push({id:'shortcut-card',role:'assistant',type:'text',text:'设置快捷入口',timestamp:'2026-11-09T07:00:00',orbitMeta:{actions:['settings-daily-report','settings-library','library-personal-preferences','setting-notifications-1q1t6v5'].map(id=>settingAction(id)!)} } as any);
    await page.route('**/api/ai-schedule/history?*',route=>route.fulfill({json:{messages:history,requests:[],nextBefore:null}}));
    await page.route('**/api/action-center/daily-action?*',route=>route.fulfill(failLatest?{status:503,json:{error:'今日事项读取失败'}}:{json:{date:'2026-11-09',timezone:'Asia/Shanghai',capturedAt:'2026-11-09T08:00:00Z',items:[{...frozenItem,title:'稍后新增的事项'}]}}));
    const errors:string[]=[]; page.on('pageerror',e=>errors.push(e.message));
    await page.goto(base+'/assistant');
    const card=page.getByRole('region',{name:'今日行动提醒',exact:true});
    await expect(card).toContainText('推送时快照');
    await expect(card.locator('.orbit-daily-completion-ring').first()).toBeVisible();
    await expect(card.locator('.orbit-daily-completion-ring svg')).toHaveCount(2);
    await expect(card).toContainText('2026-11-12 到期');
    await expect(card.getByRole('group',{name:'提醒内容版本'})).toHaveCount(0);
    await expect(page.getByText('RAW_WEEKLY',{exact:true})).toHaveCount(0);
    await card.getByRole('button',{name:'推送时保存的事项标题',exact:true}).click();
    const dialog=page.getByRole('dialog');await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('textbox',{name:'日程标题',exact:true})).toHaveValue('合成事项 1');
    await expect(dialog).toContainText('编辑');
    await page.keyboard.press('Escape'); await expect(dialog).toHaveCount(0);
    failLatest=true; await card.getByRole('button',{name:'查看今日最新',exact:true}).click();
    await expect(card.getByRole('alert')).toHaveText('今日事项读取失败');
    await card.getByRole('alert').scrollIntoViewIfNeeded();
    await diagnosticScreenshot(page, { path: test.info().outputPath('inline-card-' + width + '-' + theme + '.png'), animations: 'disabled' });
    await checkAlert(card.getByRole('alert'), 'notification-cards ' + width + ' ' + theme);
    await expect(card).toContainText('推送时保存的事项标题');
    failLatest=false; await card.getByRole('button',{name:'查看今日最新',exact:true}).click();
    await expect(card).toContainText('稍后新增的事项');
    await expect(card).not.toContainText('推送时保存的事项标题');
    await card.getByRole('button',{name:'返回今日快照',exact:true}).click();
    await expect(card).toContainText('推送时保存的事项标题');
    await expect(card).not.toContainText('稍后新增的事项');
    await card.screenshot({path:testInfo.outputPath(`daily-${width}-${theme}.png`)});
    const report=page.getByRole('region',{name:'每周个人活动报告',exact:true});
    await expect(report).toContainText('11月2日 — 11月8日');
    await expect(report.locator('.orbit-weekly-day li')).toHaveCount(4);
    await report.screenshot({path:testInfo.outputPath(`weekly-${width}-${theme}.png`)});
    await report.getByRole('button',{name:'展开全部 9 项',exact:true}).click();
    await expect(report.locator('.orbit-weekly-day li')).toHaveCount(9);
    await expect(report).not.toContainText('2026-11-07T');
    await expect(report.getByRole('link',{name:'查看完整报告'})).toHaveAttribute('href','/project?view=statistics&report=synthetic-weekly');
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    const shortcuts=page.locator('.orbit-setting-shortcuts');
    await expect(shortcuts.getByRole('link')).toHaveCount(4);await expect(shortcuts.locator('svg')).toHaveCount(4);
    await expect(shortcuts.getByRole('link',{name:'打开日报设置',exact:true})).toHaveAttribute('href',/settings\/reports/);
    const colors=await shortcuts.getByRole('link').evaluateAll(links=>links.map(link=>getComputedStyle(link).color));expect(new Set(colors).size).toBe(4);
    await shortcuts.screenshot({path:testInfo.outputPath(`shortcuts-${width}-${theme}.png`)});
    await page.goto(base+'/settings/advanced');
    for(const label of ['打开邮箱导入','打开记录经历','打开研究与观点']) {
      const link=page.getByRole('link',{name:label,exact:true});await expect(link).toBeVisible();await expect(link).toHaveText('');await expect(link.locator('svg')).toHaveCount(1);
      expect(await link.evaluate(e=>getComputedStyle(e.closest('.oui-setting-row')!).borderTopWidth)).toBe('0px');
    }
    await expect(page.getByRole('button',{name:'打开 Tools',exact:true})).toHaveText('');
    await page.screenshot({path:testInfo.outputPath(`advanced-${width}-${theme}.png`),fullPage:true});
    await page.getByRole('link',{name:'打开邮箱导入',exact:true}).click();await expect(page).toHaveURL(/\/import$/);
    await page.goto(base+'/reminders');await expect(page.getByRole('heading',{name:'周期提醒',exact:true})).toBeVisible();
    await expect(page.getByRole('button',{name:'测试邮件',exact:true})).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}

test('daily cards distinguish legacy, empty, removed and pending requests without fabricating history', async ({page,context}) => {
  const token=await fixtureToken(context,'preview@example.invalid');
  await context.addInitScript(token=>localStorage.setItem('aicalendar_token',token),token);
  await page.setViewportSize({width:390,height:844});
  const make=(id:string,action:object)=>({id,role:'assistant',type:'text',text:'',timestamp:'2026-11-09T07:00:00',orbitMeta:{origin:'notification',notification:{title:'原提醒',body:'当时保留的原始内容',triggerAt:'2026-11-08T23:00:00Z'},dailyAction:{date:'2026-11-09',timezone:'America/Los_Angeles',weather:{state:'unconfigured'},...action}}});
  const history=[make('legacy',{legacy:true}),make('empty',{schemaVersion:1,items:[]}),make('removed',{schemaVersion:1,items:[{...frozenItem,current:{available:false,completed:false,editable:false,scheduleId:null,href:null}}]})];
  await page.route('**/api/ai-schedule/history?*',route=>route.fulfill({json:{messages:history,requests:[],nextBefore:null}}));
  let release!:()=>void, latestTitle='最新的事项';
  await page.route('**/api/action-center/daily-action?*',async route=>{
    expect(new URL(route.request().url()).searchParams.get('date')).toBe('today');
    if(!release)await new Promise<void>(resolve=>release=resolve);
    await route.fulfill({json:{date:'2026-11-09',timezone:'America/Los_Angeles',capturedAt:'2026-11-09T16:00:00Z',items:[{...frozenItem,title:latestTitle}]}});
  });
  await page.goto(base+'/assistant');
  const legacy=page.locator('#orbit-message-legacy');
  await expect(legacy).toContainText('未保存完整快照');
  await legacy.getByText('原提醒文本',{exact:true}).click();
  await expect(legacy.getByText('当时保留的原始内容',{exact:true})).toBeVisible();
  await expect(page.locator('#orbit-message-empty')).toContainText('推送时没有待处理事项');
  await expect(page.locator('#orbit-message-removed').getByRole('button',{name:/^推送时保存的事项标题/})).toBeDisabled();
  await legacy.getByRole('button',{name:'查看今日最新'}).click();
  await expect(legacy.getByRole('button',{name:'查看今日最新'})).toBeDisabled();
  await expect(legacy).toContainText('未保存完整快照');
  await expect.poll(()=>!!release).toBe(true);release();
  await expect(legacy).toContainText('最新的事项');
  latestTitle='编辑后更新的事项';
  await page.evaluate(()=>window.dispatchEvent(new Event('orbit:data-change')));
  await expect(legacy).toContainText('编辑后更新的事项');
  let releaseRefresh!:()=>void, refreshSettled=false;
  await page.route('**/api/action-center/daily-action?*',async route=>{
    await new Promise<void>(resolve=>releaseRefresh=resolve);
    await route.fulfill({json:{date:'2026-11-09',timezone:'America/Los_Angeles',capturedAt:'2026-11-09T17:00:00Z',items:[{...frozenItem,title:'不应覆盖快照的晚到结果'}]}}).catch(()=>undefined);
    refreshSettled=true;
  });
  await page.evaluate(()=>window.dispatchEvent(new Event('orbit:data-change')));
  await expect.poll(()=>!!releaseRefresh).toBe(true);
  await legacy.getByRole('button',{name:'返回今日快照'}).click();
  releaseRefresh();await expect.poll(()=>refreshSettled).toBe(true);
  await expect(legacy).toContainText('未保存完整快照');
  await expect(legacy).not.toContainText('不应覆盖快照的晚到结果');
  await expect(legacy).not.toContainText('编辑后更新的事项');
});

test('in-app card acknowledgement uses the article area, foreground return and an explicit action', async ({ page, context }) => {
  const token = await fixtureToken(context, 'preview@example.invalid');
  await context.addInitScript(token => localStorage.setItem('aicalendar_token', token), token);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    const Original = window.IntersectionObserver;
    let visible = false;
    let ratio = 0.49;
    let emit: (() => void) | undefined;
    Object.defineProperty(document, 'visibilityState', { get: () => visible ? 'visible' : 'hidden' });
    window.IntersectionObserver = class extends Original {
      constructor(private callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        super(callback, options);
      }
      observe(target: Element) {
        if (!target.closest('#orbit-message-measured')) return super.observe(target);
        document.documentElement.dataset.observed = target.tagName;
        emit = () => this.callback([{
          isIntersecting: true, intersectionRatio: ratio, target, boundingClientRect: target.getBoundingClientRect(),
          intersectionRect: target.getBoundingClientRect(),
        } as IntersectionObserverEntry], this);
        emit();
      }
    };
    Object.assign(window, {
      foreground() {
        visible = true;
        document.dispatchEvent(new Event('visibilitychange'));
      },
      showHalf() { ratio = 0.5; emit?.(); },
    });
  });
  const receipts: string[] = [];
  const legacy: string[] = [];
  const id = 'in-app-example', messageId = 'measured';
  const meta = { origin: 'notification', notificationId: id, state: 'sent', href: '/today',
    inAppReceipt: { messageId, received: false, displayed: false, viewed: false } };
  const messages = [{ id: messageId, role: 'assistant', type: 'text', text: '合成站内通知',
    timestamp: '2026-11-09T07:00:00', orbitMeta: meta }];
  await page.route('**/api/ai-schedule/history?*', route => route.fulfill({ json: { messages, requests: [], nextBefore: null } }));
  await page.route('**/api/notifications/*/read', route => {
    legacy.push('read');
    return route.fulfill({ json: {} });
  });
  await page.route('**/api/notifications/in-app', route => {
    const { observations } = route.request().postDataJSON();
    expect(observations).toHaveLength(1);
    expect(observations[0]).toMatchObject({ id, messageId });
    receipts.push(...observations[0].events);
    return route.fulfill({ json: { recorded: 1 } });
  });
  await page.goto(base + '/assistant');
  const card = page.locator('#orbit-message-measured');
  await expect(card).toBeVisible();
  await expect.poll(() => receipts).toEqual(['received']);
  await page.evaluate(() => (window as any).foreground());
  await expect(page.locator('html')).toHaveAttribute('data-observed', 'ARTICLE');
  await card.getByText('合成站内通知', { exact: true }).click();
  expect(receipts).toEqual(['received']);
  await page.evaluate(() => (window as any).showHalf());
  await expect.poll(() => receipts).toEqual(['received', 'displayed']);
  const action = card.getByRole('button', { name: '就此继续聊' });
  await action.focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => receipts).toEqual(['received', 'displayed', 'viewed']);
  expect(legacy).toEqual([]);
  await page.unrouteAll({ behavior: 'wait' });
});

test('in-app cards group receipts without treating offscreen messages as views', async ({ page, context }) => {
  const token = await fixtureToken(context, 'preview@example.invalid');
  await context.addInitScript(token => localStorage.setItem('aicalendar_token', token), token);
  await page.setViewportSize({ width: 390, height: 844 });
  const messages = Array.from({ length: 12 }, (_, i) => ({
    id: 'card-' + i, role: 'assistant', type: 'text',
    text: '合成卡片 ' + i + '。' + '记录'.repeat(90), timestamp: new Date(1786000000000 + i * 1000).toISOString(),
    orbitMeta: { origin: 'notification', notificationId: 'demo-' + i, state: 'sent',
      inAppReceipt: { messageId: 'card-' + i, received: false, displayed: false, viewed: false } },
  }));
  const batches: { id: string; messageId: string; events: string[] }[][] = [];
  await page.route('**/api/ai-schedule/history?*', route => route.fulfill({ json: { messages, requests: [], nextBefore: null } }));
  await page.route('**/api/notifications/in-app', route => {
    const { observations } = route.request().postDataJSON();
    batches.push(observations);
    return route.fulfill({ json: { recorded: observations.length } });
  });
  await page.goto(base + '/assistant');
  const list = page.locator('article.orbit-message.is-notification');
  await expect(list).toHaveCount(12);
  const reported = (event: string) => [...new Set(batches.flat().filter(r => r.events.includes(event)).map(r => r.id))];
  await expect.poll(() => reported('received').length).toBe(12);
  expect(batches.some(batch => batch.length > 1)).toBe(true);
  await expect.poll(() => reported('displayed').length).toBeGreaterThan(0);
  expect(reported('displayed').length).toBeLessThan(12);
  const remaining = messages.find(m => !reported('displayed').includes(m.orbitMeta.notificationId))!;
  await page.locator('#orbit-message-' + remaining.id).scrollIntoViewIfNeeded();
  await expect.poll(() => reported('displayed')).toContain(remaining.orbitMeta.notificationId);
  expect(reported('viewed')).toEqual([]);
  await page.unrouteAll({ behavior: 'wait' });
});

test('in-app card skips an unavailable binding and keeps old server read acknowledgements', async ({ page, context }) => {
  const token = await fixtureToken(context, 'preview@example.invalid');
  await context.addInitScript(token => localStorage.setItem('aicalendar_token', token), token);
  const messages = ['old', 'unavailable', 'mismatched'].map(id => ({
    id, role: 'assistant', type: 'text', text: '合成消息 ' + id, timestamp: '2026-11-09T07:00:00',
    orbitMeta: { origin: 'notification', notificationId: id, state: 'sent',
      inAppReceipt: id === 'old' ? undefined : id === 'unavailable' ? null
        : { messageId: 'other', received: false, displayed: false, viewed: false } },
  }));
  const events: string[] = [];
  await page.route('**/api/ai-schedule/history?*', route => route.fulfill({ json: { messages, requests: [], nextBefore: null } }));
  await page.route(/\/api\/notifications\/(in-app|[^/]+\/read)$/, route => {
    events.push(new URL(route.request().url()).pathname);
    return route.fulfill({ json: { recorded: 1 } });
  });
  await page.goto(base + '/assistant');
  for (const message of messages) await page.locator('#orbit-message-' + message.id).scrollIntoViewIfNeeded();
  await expect.poll(() => events).toEqual(['/api/notifications/old/read']);
  await page.unrouteAll({ behavior: 'wait' });
  expect(events).toEqual(['/api/notifications/old/read']);
});

for (const kind of ['notice', 'daily']) test('in-app card taller than two chat windows counts only distinct visible sections, ' + kind, async ({ page, context }) => {
  const token = await fixtureToken(context, 'preview@example.invalid');
  await context.addInitScript(token => localStorage.setItem('aicalendar_token', token), token);
  await page.setViewportSize({ width: 390, height: 700 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const receipt = { messageId: 'long', received: false, displayed: false, viewed: false };
  const dailyAction = kind === 'daily' ? {
    date: '2026-11-09', schemaVersion: 1, capturedAt: '2026-11-08T23:00:00Z', timezone: 'Asia/Shanghai',
    weather: { state: 'unconfigured' },
    items: Array.from({ length: 22 }, (_, i) => ({ ...frozenItem, id: 'schedule:long-' + i, sourceId: 'long-' + i,
      scheduleId: 'long-' + i, title: '合成日程 ' + (i + 1) })),
  } : undefined;
  const messages = [{ id: receipt.messageId, role: 'assistant', type: 'text',
    text: Array.from({ length: 50 }, (_, i) => '第 ' + (i + 1) + ' 行，合成的日程说明和时间安排。').join('\n\n'),
    timestamp: '2026-11-09T07:00:00', orbitMeta: { origin: 'notification', notificationId: 'long-demo',
      state: 'sent', inAppReceipt: receipt, dailyAction } }];
  const events: string[] = [];
  await page.route('**/api/ai-schedule/history?*', route => route.fulfill({ json: { messages, requests: [], nextBefore: null } }));
  await page.route('**/api/notifications/in-app', route => {
    const { observations } = route.request().postDataJSON();
    events.push(...observations.flatMap((o: { events: string[] }) => o.events));
    return route.fulfill({ json: { recorded: observations.length } });
  });
  await page.goto(base + '/assistant');
  const article = page.locator('#orbit-message-long');
  await expect(article).toBeVisible();
  if (kind === 'daily') await expect(article.locator('.orbit-daily-task')).toHaveCount(22);
  const scan = (full: boolean) => article.evaluate(async (element, full) => {
    const viewport = element.closest<HTMLElement>('.overflow-y-auto')!;
    const capacity = viewport.clientHeight;
    const height = element.getBoundingClientRect().height;
    if (capacity < 100) throw new Error('Chat viewport too small');
    const last = viewport.scrollHeight - capacity;
    const pause = () => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    viewport.scrollTop = last;
    await pause();
    if (full) {
      for (let top = last; top >= 0; top -= capacity / 3) {
        viewport.scrollTop = top;
        await pause();
      }
    } else {
      for (let i = 0; i < 8; i++) {
        viewport.scrollTop = last - i % 2;
        await pause();
      }
    }
    return { height, capacity };
  }, full);
  await expect.poll(() => events).toContain('received');
  const { height, capacity } = await scan(false);
  expect(capacity).toBeGreaterThan(100);
  expect(height).toBeGreaterThan(2 * capacity + 2);
  expect(events).toEqual(['received']);
  await scan(true);
  await expect.poll(() => events).toEqual(['received', 'displayed']);
  await page.unrouteAll({ behavior: 'wait' });
});

test('in-app card from a personal archive only acknowledges its bound message', async ({ page, context }) => {
  const token = await fixtureToken(context, 'preview@example.invalid');
  await context.addInitScript(token => localStorage.setItem('aicalendar_token', token), token);
  const messages = ['archived', 'other'].map(id => ({
    id, role: 'assistant', type: 'text', text: '来自个人存档的消息 ' + id, timestamp: '2026-11-09T07:00:00',
    orbitMeta: { origin: 'notification', notificationId: id, state: 'sent',
      inAppReceipt: null, inAppReadOnlyMessageId: 'archived' },
  }));
  const events: unknown[] = [];
  await page.route('**/api/ai-schedule/history?*', route => route.fulfill({ json: { messages, requests: [], nextBefore: null } }));
  await page.route(/\/api\/notifications\/(in-app|[^/]+\/read)$/, route => {
    events.push([new URL(route.request().url()).pathname, route.request().postDataJSON()]);
    return route.fulfill({ json: {} });
  });
  await page.goto(base + '/assistant');
  for (const message of messages) await page.locator('#orbit-message-' + message.id).scrollIntoViewIfNeeded();
  await expect.poll(() => events).toEqual([['/api/notifications/archived/read', { inAppReadOnlyMessageId: 'archived' }]]);
  await page.unrouteAll({ behavior: 'wait' });
  expect(events).toHaveLength(1);
});
