import { test,expect } from '@playwright/test';
import { fixtureToken } from './auth-fixture';
import { checkVisual } from './visual-check';
const base='http://127.0.0.1:4187';
test.describe.configure({retries:0});
for(const [width,height] of [[390,844],[430,932],[768,1024],[1440,900]])for(const theme of ['light','dark'])test(`round4 ${width} ${theme}: nested navigation, account menu, statistics range and growing architecture`,async({page,context})=>{
  test.setTimeout(60_000);
  const token=await fixtureToken(context,'preview@example.invalid');await context.addInitScript(({token,theme})=>{localStorage.setItem('aicalendar_token',token);localStorage.setItem('theme',theme);},{token,theme});
  await page.setViewportSize({width,height});const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(base+'/settings/account');await page.getByRole('tab',{name:'个人资料',exact:true}).click();await expect(page).toHaveURL(base+'/settings/account/profile');await page.getByRole('button', { name: /^个人背景/ }).click(); await expect(page.getByLabel('职业背景',{exact:true})).toBeVisible();await page.reload();await expect(page.getByRole('tab',{name:'个人资料',exact:true})).toHaveAttribute('aria-selected','true');
  if(width>=768){const nav=page.getByRole('navigation',{name:'设置分类',exact:true});await expect(nav.getByRole('link',{name:'个人资料',exact:true})).toHaveAttribute('aria-current','page');await nav.getByRole('button',{name:'收起账户与安全',exact:true}).click();await expect(nav.getByRole('link',{name:'个人资料',exact:true})).toBeHidden();await nav.getByRole('button',{name:'展开账户与安全',exact:true}).click();}
  await checkVisual(page,`round4-settings-profile-${width}-${theme}.png`,false,false);
  // Navigation must remain available even when the independent mail read is limited.
  await page.route('**/api/user-mail-account', route => route.request().method() === 'GET'
    ? route.fulfill({status:429,json:{error:'合成请求限流'}}) : route.continue());
  await page.goto(base+'/settings/reports/delivery');
  await expect(page.locator('#settings-mail').getByRole('alert')).toContainText('请求频繁');
  await expect(page.getByRole('tab',{name:'接收与邮件',exact:true})).toHaveAttribute('aria-selected','true');await page.goBack();await expect(page.getByRole('tab',{name:'个人资料',exact:true})).toHaveAttribute('aria-selected','true');
  await expect(page.getByRole('button',{name:'个人菜单',exact:true})).toHaveCount(0);await page.getByRole('link',{name:'返回设置',exact:true}).click();await page.getByRole('link',{name:'返回主应用',exact:true}).click();await expect(page.getByRole('button',{name:'个人菜单',exact:true})).toBeFocused();
  await page.getByRole('button',{name:'个人菜单',exact:true}).click();await expect(page.getByRole('menuitem',{name:'切换主题',exact:true}).or(page.getByRole('dialog',{name:'个人菜单',exact:true}).getByRole('button',{name:'切换主题',exact:true}))).toBeVisible();await page.keyboard.press('Escape');
  await page.goto(base+'/project?view=statistics');await expect(page.getByRole('heading',{name:'执行趋势',exact:true})).toBeVisible();await expect(page.locator('.activity-date,.activity-filter-controls')).toHaveCount(0);await checkVisual(page,`round4-statistics-${width}-${theme}.png`,false,false);
  await page.getByRole('button',{name:'月',exact:true}).click();await expect(page.getByRole('button',{name:'月',exact:true})).toHaveAttribute('aria-pressed','true');await expect(page).toHaveURL(/period=month/);await page.goBack();await expect(page).toHaveURL(base+'/project?view=statistics');await expect(page.getByRole('button',{name:'周',exact:true})).toHaveAttribute('aria-pressed','true');await page.goForward();await expect(page.getByRole('button',{name:'月',exact:true})).toHaveAttribute('aria-pressed','true');await page.getByRole('button',{name:'年',exact:true}).click();await expect(page.getByRole('button',{name:'年',exact:true})).toHaveAttribute('aria-pressed','true');await expect(page).toHaveURL(/period=year/);await page.goBack();await expect(page.getByRole('button',{name:'月',exact:true})).toHaveAttribute('aria-pressed','true');await page.goBack();await expect(page.getByRole('button',{name:'周',exact:true})).toHaveAttribute('aria-pressed','true');
  await page.getByRole('button',{name:'自定义',exact:true}).click();await expect(page.locator('.activity-range-popover')).toBeInViewport({ratio:1});await checkVisual(page,`round4-statistics-range-${width}-${theme}.png`,false,false);await page.keyboard.press('Escape');await expect(page.locator('.activity-range-popover')).toHaveCount(0);
  await page.goto(base+'/project?view=architecture');await expect(page.getByRole('button',{name:'暂停架构播放',exact:true})).toBeVisible();await expect(page.locator('.evolution-node-list')).toBeHidden();await page.getByText('全部模块与连接说明',{exact:true}).click();await expect(page.locator('.evolution-node-list')).toBeVisible();
  expect(await page.locator('#evolution-architecture').evaluate(el=>el.getBoundingClientRect().top<document.getElementById('evolution-growth')!.getBoundingClientRect().top)).toBe(true);
  if(width===1440&&theme==='light'){await page.screenshot({path:test.info().outputPath('architecture-growth-start.png'),animations:'allow'});await page.waitForTimeout(800);await page.screenshot({path:test.info().outputPath('architecture-growth-nodes.png'),animations:'allow'});}
  await page.locator('.evolution-node-list button').first().click();await expect(page.getByRole('button',{name:'继续播放',exact:true})).toBeVisible();await checkVisual(page,`round4-architecture-${width}-${theme}.png`,false,false);
  await page.getByText('趋势、测试与工程证据', {exact:true}).click(); await page.locator('.evolution-metrics').scrollIntoViewIfNeeded();await expect(page.locator('.evolution-metrics')).toHaveClass(/is-drawing/);await checkVisual(page,`round4-growth-${width}-${theme}.png`,false,false);
  await page.getByRole('link',{name:'返回今日行动中心',exact:true}).click();await expect(page).toHaveURL(base+'/today');expect(errors).toEqual([]);
});

test('round4 defaults save failure retains draft, historical snapshots stay frozen and custom range applies atomically',async({page,context})=>{
  test.setTimeout(60_000);const token=await fixtureToken(context,'preview-statistics@example.invalid'),headers={Authorization:'Bearer '+token};await context.addInitScript(token=>localStorage.setItem('aicalendar_token',token),token);
  await page.goto(base+'/settings/statistics');await page.route('**/api/orbit/preferences',route=>route.request().method()==='PATCH'?route.fulfill({status:503,json:{error:'合成保存失败'}}):route.continue());
  await page.getByRole('button',{name:/事项类型/}).click();await page.getByRole('button',{name:'待办',exact:true}).click();await expect(page.getByRole('alert')).toContainText('合成保存失败');await expect(page.getByRole('button',{name:/事项类型/})).toContainText('待办');
  await page.getByRole('link',{name:'返回设置',exact:true}).click();await page.getByRole('link',{name:'返回主应用',exact:true}).click(); await expect(page.getByRole('button',{name:'继续编辑'})).toBeFocused(); await page.getByRole('button',{name:'继续编辑'}).click();await expect(page).toHaveURL(base+'/settings');await page.goBack();await expect(page).toHaveURL(base+'/settings/statistics');await page.unroute('**/api/orbit/preferences');await page.getByRole('button',{name:'保存默认筛选',exact:true}).click();await expect(page.getByText('默认筛选已保存',{exact:true})).toBeVisible();
  const frozen=await(await context.request.post(base+'/api/orbit/activity-reports',{headers,data:{period:'week',taskType:'event',reportSource:'cloud'}})).json();expect(frozen.snapshot.filters).toEqual({taskType:'event',reportSource:'cloud'});
  await page.getByRole('tab',{name:'已保存报告',exact:true}).click();await page.locator('.statistics-saved-list a').first().click();await expect(page).toHaveURL(new RegExp('report='+frozen.id));await expect(page.getByText(/已保存快照/)).toBeVisible();
  expect((await(await context.request.get(base+'/api/orbit/activity-reports/'+frozen.id,{headers})).json()).snapshot.filters).toEqual({taskType:'event',reportSource:'cloud'});
  const response=page.waitForResponse(r=>r.url().includes('/api/orbit/statistics?')&&r.url().includes('taskType=todo'));await page.getByRole('button',{name:'返回当前周',exact:true}).click();await response;
  await expect(page.getByRole('heading', { name: '执行趋势', exact: true })).toBeVisible();
  const custom = page.getByRole('button', { name: '自定义', exact: true });
  const range = page.locator('.activity-range-popover');
  const startDate = range.getByLabel('范围开始日期', { exact: true });
  const apply = range.getByRole('button', { name: '应用', exact: true });
  const enterRange = async () => {
    await startDate.fill('2026-10-01');
    await range.getByLabel('范围开始时间', { exact: true }).fill('09:37');
    await range.getByLabel('范围结束日期', { exact: true }).fill('2026-10-02');
    await range.getByLabel('范围结束时间', { exact: true }).fill('18:43');
    await expect(startDate).toHaveValue('2026-10-01');
    await expect(apply).toBeEnabled();
  };
  await custom.click();
  const initialStart = await startDate.inputValue();
  await enterRange();
  const before = page.url();
  await page.keyboard.press('Escape');
  await expect(range).toHaveCount(0);
  await expect(page).toHaveURL(before);
  await custom.click();
  await expect(startDate).toHaveValue(initialStart);
  await enterRange();
  await apply.click();
  await expect(page).toHaveURL(/period=custom/);
  await expect(range).toHaveCount(0);
  await expect(page.locator('.activity-window')).toContainText('2026-10-01');
  await page.reload();
  await expect(page.locator('.activity-window')).toContainText('2026-10-01');
});

test('round4 quips rotate without changing the request and stop at failure',async({page,context})=>{
  const token=await fixtureToken(context,'preview-guards@example.invalid');await context.addInitScript(token=>localStorage.setItem('aicalendar_token',token),token);let state='running';
  await context.addInitScript(()=>{Math.random=()=>0.5;});
  const request={id:'quip-test',text:'合成慢请求',createdAt:new Date().toISOString()};
  await page.route('**/api/orbit/requests?*',route=>route.fulfill({json:{requests:[{...request,state}]}}));await page.route('**/api/ai-schedule/history?*',route=>route.fulfill({json:{messages:[],requests:[{...request,state}],start:'start',nextBefore:null}}));await page.clock.install({time:new Date('2026-10-19T10:00:00Z')});await page.clock.pauseAt(new Date('2026-10-19T10:00:01Z'));await page.goto(base+'/assistant');
  const card=page.locator('[data-request-id="quip-test"]'),quip=card.locator('.orbit-quip-text');await expect(quip).not.toBeEmpty();const initial=await quip.innerText();await page.clock.runFor(3499);expect(await quip.innerText()).toBe(initial);await page.clock.runFor(1);expect(await quip.innerText()).not.toBe(initial);await expect(card).not.toContainText('合成慢请求');await expect(card.getByRole('button',{name:'停止生成',exact:true})).toBeVisible();
  const stable=await quip.innerText();await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,get:()=>true});document.dispatchEvent(new Event('visibilitychange'));});await page.clock.runFor(9000);expect(await quip.innerText()).toBe(stable);await page.evaluate(()=>{delete (document as any).hidden;document.dispatchEvent(new Event('visibilitychange'));});await page.clock.runFor(3500);expect(await quip.innerText()).not.toBe(stable);
  await page.waitForLoadState('networkidle');state='failed';await page.clock.runFor(2100);await expect(card).toContainText('处理失败');await expect(quip).toHaveCount(0);await page.clock.runFor(6000);const retry=card.getByRole('button',{name:'重试',exact:true});await expect(retry).toBeVisible();await expect(retry).toHaveText('');
});

test('round4 architecture pauses offscreen, advances without history entries and honors reduced motion deep links',async({page,context})=>{
  const token=await fixtureToken(context,'preview-guards@example.invalid');await context.addInitScript(token=>localStorage.setItem('aicalendar_token',token),token);await page.setViewportSize({width:1440,height:900});await page.clock.install({time:new Date('2026-10-19T10:00:00Z')});await page.clock.pauseAt(new Date('2026-10-19T10:00:01Z'));await page.goto(base+'/project?view=architecture');await expect(page.locator('.evolution-timeline')).toBeVisible();const initial=await page.locator('.evolution-page').getAttribute('data-current-milestone'),url=page.url();await page.clock.runFor(8000);await expect(page.locator('.evolution-page')).not.toHaveAttribute('data-current-milestone', initial);expect(page.url()).toBe(url);
  await page.getByRole('button',{name:'暂停架构播放',exact:true}).click();const manual=await page.locator('.evolution-page').getAttribute('data-current-milestone');await page.clock.runFor(10000);await expect(page.locator('.evolution-page')).toHaveAttribute('data-current-milestone', manual);await page.getByRole('button',{name:'继续播放',exact:true}).click();await page.clock.runFor(1000);await expect(page.locator('.evolution-page')).toHaveAttribute('data-current-milestone', manual);await page.clock.runFor(6000);await expect(page.locator('.evolution-page')).not.toHaveAttribute('data-current-milestone', manual);
  await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,get:()=>true});document.dispatchEvent(new Event('visibilitychange'));});await expect(page.locator('#evolution-architecture')).toHaveAttribute('data-playback-active','false');const hidden=await page.locator('.evolution-page').getAttribute('data-current-milestone');await page.clock.runFor(9000);await expect(page.locator('.evolution-page')).toHaveAttribute('data-current-milestone', hidden);await page.evaluate(()=>{delete (document as any).hidden;document.dispatchEvent(new Event('visibilitychange'));});await expect(page.locator('#evolution-architecture')).toHaveAttribute('data-playback-active','true');
  await page.getByText('趋势、测试与工程证据', {exact:true}).click(); await page.locator('.evolution-metrics').scrollIntoViewIfNeeded();await expect(page.locator('#evolution-architecture')).toHaveAttribute('data-playback-active','false');const paused=await page.locator('.evolution-page').getAttribute('data-current-milestone');await page.clock.runFor(20000);await expect(page.locator('.evolution-page')).toHaveAttribute('data-current-milestone', paused);
  await page.emulateMedia({reducedMotion:'reduce'});await page.goto(base+'/project?view=architecture&milestone=retrieval');await expect(page.locator('.evolution-page')).toHaveAttribute('data-current-milestone', 'retrieval');await expect(page.getByRole('button',{name:'播放历史',exact:true})).toBeVisible();await page.clock.runFor(20000);await expect(page.locator('.evolution-page')).toHaveAttribute('data-current-milestone', 'retrieval');
});

test('round4 independent entrances return to Today and range controls stay usable at low height',async({page,context})=>{
  test.setTimeout(60_000);const token=await fixtureToken(context,'preview-guards@example.invalid');await context.addInitScript(token=>localStorage.setItem('aicalendar_token',token),token);await page.setViewportSize({width:430,height:520});
  for(const path of ['/import','/library/experience','/research','/tools','/project','/help','/project?view=statistics']){
    await page.goto(base+path);const back=page.getByRole('link',{name:'返回今日行动中心',exact:true});await expect(back).toHaveCount(1);await expect(back).toHaveText('');await back.click();await expect(page).toHaveURL(base+'/today');
  }
  await page.goto(base+'/project?view=statistics');await expect(page.getByRole('heading',{name:'执行趋势',exact:true})).toBeVisible();await page.getByRole('button',{name:'自定义',exact:true}).click();await expect(page.locator('.activity-range-popover')).toBeInViewport({ratio:1});
  await page.getByRole('button',{name:'选择范围开始时间',exact:true}).click();
  const range=page.locator('.activity-range-popover'), clock=page.getByRole('dialog',{name:'范围开始时间选择',exact:true});
  await expect(clock).toBeInViewport({ratio:1});
  await checkVisual(page,'round4-range-time-430-low-height.png',false,false);
  const title=clock.getByRole('heading',{name:'范围开始时间选择',exact:true});
  expect(await title.evaluate(heading => {
    const rect=heading.getBoundingClientRect(), sheet=heading.closest('.oui-overlay')!;
    const parent=document.querySelector('.activity-range-popover')!.closest('.oui-positioner')!;
    const backdrop=sheet.parentElement!.querySelector('.oui-backdrop')!;
    const hit=document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2);
    const layer=(element: Element) => Number(getComputedStyle(element).zIndex);
    return { titleHit: heading.contains(hit), sheetAbove: layer(sheet)>layer(parent), backdropAbove: layer(backdrop)>layer(parent) };
  })).toEqual({titleHit:true,sheetAbove:true,backdropAbove:true});
  await page.keyboard.press('Escape');await expect(clock).toBeHidden();await expect(range).toBeVisible();
  await range.getByLabel('范围结束时间',{exact:true}).fill('29:79');await expect(range.getByRole('button',{name:'应用',exact:true})).toBeDisabled();
  await range.getByRole('button',{name:'取消',exact:true}).click();await expect(range).toHaveCount(0);
});

test('round4 compact activity range and four metrics fit a 320px screen', async ({page,context}) => {
  const token = await fixtureToken(context,'preview@example.invalid');
  await context.addInitScript(token => localStorage.setItem('aicalendar_token',token),token);
  await page.setViewportSize({width:320,height:730});
  const nav = page.getByRole('group',{name:'切换周期'});
  for (const date of ['2026-12-21','2026-12-28','2026-11-30']) {
    await page.goto(base+'/project?view=statistics&period=week&date='+date);
    await expect(nav.locator('.activity-current-period')).toHaveAccessibleName(new RegExp(date));
    const controls = await nav.getByRole('button').evaluateAll(nodes => nodes.map(node => {
      const {top,right,height,width} = node.getBoundingClientRect();
      return {top,right,height,width};
    }));
    expect(controls).toHaveLength(4);
    expect(controls.every(c => c.top === controls[0].top && c.right <= 320 && c.width >= 44 && c.height === 44)).toBe(true);
  }
  const labels = page.locator('.activity-overview-metrics button > span > span');
  await expect(labels).toHaveCount(4);
  expect(await labels.evaluateAll(nodes => nodes.every(node => {
    const range = document.createRange();
    const label = Array.from(node.childNodes).find(child => child.nodeType === Node.TEXT_NODE);
    if (!label) return false;
    range.selectNodeContents(label);
    return range.getClientRects().length === 1;
  }))).toBe(true);
  await nav.locator('.activity-current-period').click();
  await expect(page.locator('.activity-info-popover')).toContainText('Asia/Shanghai');
  await page.keyboard.press('Escape');
  await expect(page.locator('.activity-info-popover')).toBeHidden();
});

test('fifth batch keeps one series visible and reconciles six hours against the full table', async ({ page, context }) => {
  const token = await fixtureToken(context, 'preview-chat-experience@example.invalid');
  await context.addInitScript(t => localStorage.setItem('aicalendar_token', t), token);
  await page.setViewportSize({ width:320, height:730 });
  await page.goto(base+'/project?view=statistics');
  const buttons = page.locator('.activity-chart-legend button');
  await buttons.first().click();
  await expect(buttons.last()).toHaveAttribute('aria-disabled','true');
  await buttons.first().click();
  await expect(page.locator('.activity-chart-legend [aria-pressed=true]')).toHaveCount(2);
  const details = page.locator('.activity-heat-details');
  await details.locator('summary').click();
  await expect(details.locator('tbody td')).toHaveCount(42);
  await details.getByText('12–17').click();
  const cells = await details.locator('tbody td').allTextContents();
  await details.getByText('全天').click();
  await expect(details.locator('tbody td')).toHaveCount(168);
  const all = await details.locator('tbody td').allTextContents();
  expect(all.filter((_,i) => i%24 >= 12 && i%24 < 18)).toEqual(cells);
});

test('fifth batch restores the library after one read retry and returns to the same card', async ({ page, context }) => {
  const token = await fixtureToken(context, 'preview@example.invalid');
  await context.addInitScript(t => localStorage.setItem('aicalendar_token', t), token);
  await page.setViewportSize({ width:390, height:844 });
  let reads = 0;
  await page.route(/\/api\/library\?/, route => ++reads === 1 ? route.abort() : route.continue());
  await page.goto(base+'/library');
  await expect(page.locator('.oui-read-failure')).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  const card = page.locator('.library-card-open').nth(6);
  await expect(card).toBeVisible();
  expect(reads).toBe(2);
  await card.evaluate(el => el.scrollIntoView({block:'center'}));
  await card.click();
  await expect(page.locator('.library-document')).toBeVisible();
  await page.getByRole('button', { name:/返回知识库/ }).filter({ visible:true }).first().click();
  await expect(card).toBeInViewport();
});

test('fifth batch reconciles uncertain proof and uploads only the missing file', async ({ page, context }) => {
  const token = await fixtureToken(context, 'preview@example.invalid');
  await context.addInitScript(t => localStorage.setItem('aicalendar_token', t), token);
  await page.setViewportSize({ width:320, height:730 });
  let registrations = 0, sourceId = '', instanceId = '';
  const uploads: string[][] = [];
  await page.route('**/api/cycle-reminders', route => route.fulfill({ json: { tasks: [{
    id:'proof-task', type:'credit_card', name:'合成账单', enabled:true, reminderTime:'12:00',
    config:{statementDay:1,paymentDay:15,paymentMonthOffset:0},
    currentCycle:{id:'proof-cycle', status:'pending', dueDate:'2026-12-27'},
  }] }}));
  await page.route('**/api/cycle-reminders/*/complete', async route => {
    registrations++;
    sourceId = route.request().url().split('/').at(-2)!;
    instanceId = route.request().postDataJSON().cycleId;
    await route.fulfill({ json: { completion: { id:'demo' } } });
  });
  await page.route('**/api/completions/demo/attachments', async route => {
    uploads.push(route.request().postDataJSON().files.map((file: { name:string }) => file.name));
    await route.fulfill(uploads.length===1 ? {status:503, json:{error:'连接中断'}} : {json:{attachments:[{id:'second'}]}});
  });
  const { createHash } = await import('node:crypto');
  const sha256 = createHash('sha256').update('first').digest('hex');
  await page.route('**/api/history?sourceId=*', route => route.fulfill({ json: {
    completions:[{ id:'demo', sourceId, instanceId, attachments:[{sha256}] }],
  }}));
  await page.goto(base+'/reminders');
  await page.getByRole('button',{name:/完成/}).first().click();
  await page.locator('.completion-file-picker input').setInputFiles(['first','second'].map(name => ({
    name:name+'.pdf', mimeType:'application/pdf', buffer:Buffer.from(name),
  })));
  await page.getByRole('button',{name:'确认完成'}).click();
  await page.getByRole('button',{name:'核对完成记录'}).click();
  const picker = page.locator('.completion-file-picker');
  await expect(picker).toContainText('second.pdf');
  await expect(picker).not.toContainText('first.pdf');
  await page.getByRole('button',{name:'重试保存附件'}).click();
  await expect(picker).toHaveCount(0);
  expect(registrations).toBe(1);
  expect(uploads).toEqual([['first.pdf','second.pdf'],['second.pdf']]);
});
