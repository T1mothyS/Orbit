import { test, expect } from '@playwright/test';
import { fixtureToken } from './auth-fixture';
import { checkVisual } from './visual-check';
import { ORBIT_QUIPS } from '../../src/utils/orbit-quips';
const base='http://127.0.0.1:4187';
for(const [width,height] of [[390,844],[430,932],[768,1024],[1440,900]])for(const theme of ['light','dark'])test(`mobile refinement ${width} ${theme}: icons, categories, inline search, tutorial and waiting quote`,async({page,context})=>{
  const token=await fixtureToken(context,'preview-guards@example.invalid');await context.addInitScript(({token,theme})=>{localStorage.setItem('aicalendar_token',token);localStorage.setItem('theme',theme);},{token,theme});await page.setViewportSize({width,height});await page.emulateMedia({reducedMotion:'reduce'});
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));let deletes=0;page.on('request',r=>{if(r.method()==='DELETE')deletes++;});
  await page.goto(base+'/settings');
  if(width<768){const nav=page.getByRole('navigation',{name:'设置入口',exact:true});await expect(nav.getByRole('link')).toHaveCount(9);await expect(nav.getByRole('button')).toHaveCount(0);await expect(nav.locator('.settings-category-copy > span')).toHaveCount(9);await expect(nav.locator('.settings-category-icon svg')).toHaveCount(9);await expect(page.locator('.settings-index-children')).toHaveCount(0);
    await checkVisual(page,`refinement-settings-home-${width}-${theme}.png`,false);
    await nav.getByRole('link',{name:/^账户与安全/}).click();await expect(page.getByRole('tab',{name:'个人资料',exact:true})).toBeVisible();await expect(page.getByRole('link',{name:'管理用户头像',exact:true})).toBeVisible();
  }else{await expect(page.getByRole('navigation',{name:'设置分类',exact:true})).toBeVisible();await expect(page.getByRole('button',{name:'展开账户与安全',exact:true})).toBeVisible();}
  const header=page.locator('.secondary-page-header'),initial=(await header.boundingBox())!;
  if(width<768)await header.getByRole('button',{name:'搜索设置',exact:true}).click();const search=header.getByRole('combobox',{name:'搜索设置',exact:true});await expect(search).toBeVisible();await search.fill('通知');await expect(header.getByRole('listbox',{name:'设置搜索结果',exact:true})).toBeVisible();
  const searchBox=(await search.boundingBox())!;expect(searchBox.y).toBeGreaterThanOrEqual(initial.y);expect(searchBox.y+searchBox.height).toBeLessThanOrEqual(initial.y+initial.height+1);expect((await header.boundingBox())!.height).toBe(initial.height);
  if(width<768){await expect(header.getByRole('heading',{level:1})).toBeHidden();await expect(header.getByRole('link',{name:'返回设置',exact:true})).toBeVisible();await expect(page.locator('.settings-workspace-brand,[data-account-menu-trigger]')).toHaveCount(0);}
  await checkVisual(page,`refinement-search-${width}-${theme}.png`,false,false);await page.keyboard.press('Escape');if(width<768){await expect(header.getByRole('button',{name:'搜索设置',exact:true})).toBeFocused();await header.getByRole('button',{name:'搜索设置',exact:true}).click();}
  await search.fill('通知');await search.press('ArrowDown');const selected=await header.locator('[role=option][aria-selected=true]').getAttribute('id');await search.press('Enter');await expect(page).toHaveURL(new RegExp('settings='+selected!.replace('setting-result-','')));
  await page.goto(base+'/help');const topics=page.locator('.orbit-help-topics > section');await expect(topics).toHaveCount(7);await expect(page.getByRole('navigation',{name:'指南目录'})).toHaveCount(0);await expect(page.getByText('“询问 AI”会把固定问题补到对话草稿末尾，保留已有文字和图片；由你检查后发送。',{exact:true})).toHaveCount(0);
  for(const topic of await topics.all()){await expect(topic.locator('ol > li')).toHaveCount(3);const heading=topic.locator('.orbit-help-topic-heading'),link=heading.getByRole('link'),ask=heading.getByRole('button');await expect(link).toHaveAttribute('href',/^\/(schedule|reminders|assistant|library|settings)/);await expect(link).not.toHaveAttribute('target','_blank');await expect(link).toHaveText('');await expect(ask).toHaveText('询问 AI');const box=(await heading.boundingBox())!,action=(await ask.boundingBox())!;expect(action.x+action.width).toBeLessThanOrEqual(box.x+box.width+1);}
  await checkVisual(page,`refinement-help-${width}-${theme}.png`,false);
  await page.route('**/api/ai-schedule/history?*',route=>route.fulfill({json:{messages:[{id:'refinement-text',role:'assistant',type:'text',text:'合成可清理历史',timestamp:new Date().toISOString()}],requests:[]}}));
  await page.route('**/api/note-items',route=>route.fulfill({json:{items:[0,1].map(n=>({id:'refinement-note-'+n,content:'合成记事',completed:false,completedAt:null,color:'slate',linkedScheduleIds:[],images:[],createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()}))}}));
  await page.goto(base+'/assistant');const clear=page.getByRole('button',{name:'清空当前对话',exact:true}),note=page.getByRole('button',{name:'打开 AI 记事板',exact:true});await expect(clear).toBeEnabled();await expect(clear).toHaveText('');await expect(note).toHaveText('2');await expect(note.locator('em')).toHaveAttribute('aria-label','2 条未完成记事');expect(await clear.evaluate(e=>getComputedStyle(e).borderTopColor)).toBe('rgba(0, 0, 0, 0)');
  await checkVisual(page,`refinement-assistant-${width}-${theme}.png`,false,false);await clear.focus();await expect(page.getByRole('tooltip',{name:'清空当前对话',exact:true})).toBeVisible();await clear.click();await page.getByRole('dialog',{name:'清空当前对话？',exact:true}).getByRole('button',{name:'取消',exact:true}).click();expect(deletes).toBe(0);
  const reportRequest=page.waitForRequest(r=>r.url().includes('/api/daily-reports?'));
  await page.goto(base+'/reports?view=candidates&shadow=1');
  await expect(page).toHaveURL(base+'/reports');
  const query=new URL((await reportRequest).url()).searchParams;
  expect(query.get('view')).toBe('received');
  expect(query.has('shadow')).toBe(false);
  await expect(page.getByRole('button',{name:'筛选日报'})).toHaveCount(0);
  await expect(page.getByText(/候选对照|新版预览|已收日报/)).toHaveCount(0);
  if(width<768){await checkVisual(page,`refinement-report-filter-${width}-${theme}.png`,false,false);}
  const request={id:'refinement-wait',state:'running',text:'合成等待场景',createdAt:new Date().toISOString(),steps:[{id:'actual-step',state:'running',label:'核对已保存的资料'}]};
  await page.route('**/api/orbit/requests?*',route=>route.fulfill({json:{requests:[request]}}));await page.route('**/api/ai-schedule/history?*',route=>route.fulfill({json:{messages:[],requests:[request]}}));await page.route('**/api/orbit/requests/refinement-wait/events',route=>route.fulfill({contentType:'text/event-stream',body:''}));
  await page.goto(base+'/assistant');const card=page.locator('[data-request-id="refinement-wait"]'),quip=card.locator('.orbit-quip-text');await expect(quip).toHaveText(/^“.+”$/);await expect(card.locator('.orbit-quip-loading')).toHaveCount(1);await expect(card.locator('strong')).toContainText('核对已保存的资料');expect(await card.locator('.orbit-quip-loading').evaluate(e=>getComputedStyle(e).animationName)).toBe('none');
  const busyClear=page.getByRole('button',{name:'清空当前对话',exact:true});await expect(busyClear).toBeDisabled();expect(await busyClear.evaluate(e=>getComputedStyle(e).borderTopColor)).toBe('rgba(0, 0, 0, 0)');
  const heights=await card.locator('.orbit-quip-copy').evaluate((e,quotes)=>{const visible=e.querySelector('.orbit-quip-text')!;return quotes.map(q=>{visible.textContent='“'+q+'”';return e.getBoundingClientRect().height;});},ORBIT_QUIPS);expect(Math.max(...heights)-Math.min(...heights)).toBeLessThanOrEqual(1);
  await checkVisual(page,`refinement-quip-${width}-${theme}.png`,false,false);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);expect(errors).toEqual([]);
});

test('help preserves image and text drafts in the same conversation without sending',async({page,context})=>{
  const token=await fixtureToken(context,'preview-guards@example.invalid');await context.addInitScript(token=>localStorage.setItem('aicalendar_token',token),token);await page.goto(base+'/assistant');await expect(page).toHaveURL(/conversation=/);const conversation=new URL(page.url()).searchParams.get('conversation')!;
  const key='orbit-draft:preview-guards:'+conversation,image={id:'synthetic-only-image',name:'合成图片.png',mime:'image/png',size:68};await page.route('**/api/note-items/images/synthetic-only-image',route=>route.fulfill({contentType:'image/png',body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aZ5kAAAAASUVORK5CYII=','base64')}));await page.evaluate(({key,image})=>sessionStorage.setItem(key,JSON.stringify({format:2,text:'已有文字草稿',images:[image],revision:'synthetic'})),{key,image});await page.reload();const input=page.getByLabel('AI 助手输入框',{exact:true});await expect(input).toHaveValue('已有文字草稿');
  let sends=0;page.on('request',r=>{if(r.method()==='POST'&&/\/api\/(?:ai-chat|orbit\/requests|orbit\/conversations\/[^/]+\/requests)$/.test(r.url()))sends++;});await page.getByRole('button',{name:'个人菜单',exact:true}).click();await page.getByRole('menuitem',{name:'使用指南',exact:true}).or(page.getByRole('dialog',{name:'个人菜单',exact:true}).getByRole('button',{name:'使用指南',exact:true})).click();await page.getByRole('button',{name:'询问 AI：提醒与通知',exact:true}).click();await expect(input).toHaveValue(/^已有文字草稿\n\nOrbit 的邮件/);expect(new URL(page.url()).searchParams.get('conversation')).toBe(conversation);expect(await page.evaluate(key=>JSON.parse(sessionStorage.getItem(key)!).images.map((i:{id:string})=>i.id),key)).toEqual([image.id]);expect(sends).toBe(0);
  await page.getByRole('button',{name:'记事',exact:true}).click();await expect(page.getByAltText('合成图片.png',{exact:true})).toBeVisible();expect(await page.getByAltText('合成图片.png',{exact:true}).evaluate((e:HTMLImageElement)=>e.complete&&e.naturalWidth>0)).toBe(true);
});

test('waiting quotes complete a shuffled cycle, fade, reduce motion and stop in every terminal state',async({page,context})=>{
  const token=await fixtureToken(context,'preview-guards@example.invalid');await context.addInitScript(token=>localStorage.setItem('aicalendar_token',token),token);let state='running';const request={id:'quote-cycle',text:'合成真实任务文本',createdAt:new Date().toISOString()};
  await context.addInitScript(()=>{Math.random=()=>0;});
  await page.route('**/api/orbit/requests?*',route=>route.fulfill({json:{requests:[{...request,state}]}}));await page.route('**/api/ai-schedule/history?*',route=>route.fulfill({json:{messages:[],requests:[{...request,state}]}}));await page.route('**/api/orbit/requests/quote-cycle/events',route=>route.fulfill({contentType:'text/event-stream',body:''}));
  await page.clock.install();await page.clock.pauseAt(new Date());await page.goto(base+'/assistant');const card=page.locator('[data-request-id="quote-cycle"]'),text=card.locator('.orbit-quip-text');await expect(text).not.toBeEmpty();const quotes=[await text.innerText()];await page.evaluate(()=>{Math.random=()=>0.999999;});await page.clock.runFor(1800);await expect(text).toHaveAttribute('data-fading','true');await page.clock.runFor(200);quotes.push(await text.innerText());
  await page.evaluate(()=>{Math.random=()=>0.5;});await page.clock.runFor(4999);expect(await text.innerText()).toBe(quotes.at(-1));await page.clock.runFor(1);quotes.push(await text.innerText());
  for(let i=3;i<ORBIT_QUIPS.length+1;i++){await page.clock.runFor(3500);quotes.push(await text.innerText());}expect(new Set(quotes.slice(0,ORBIT_QUIPS.length)).size).toBe(ORBIT_QUIPS.length);expect(quotes.at(-1)).not.toBe(quotes.at(-2));
  expect(await card.locator('.orbit-quip-loading').evaluate(e=>getComputedStyle(e).animationName)).toBe('orbit-quip-spin');await page.emulateMedia({reducedMotion:'reduce'});expect(await card.locator('.orbit-quip-loading').evaluate(e=>getComputedStyle(e).animationName)).toBe('none');await page.clock.runFor(3300);expect(await text.evaluate(e=>getComputedStyle(e).opacity)).toBe('1');
  for(const terminal of ['completed','failed','cancelled','interrupted']){state=terminal;await page.waitForLoadState('networkidle');await page.clock.runFor(2100);await expect(card.locator('.orbit-request-quip')).toHaveCount(0);await page.clock.runFor(10000);await expect(card.locator('.orbit-quip-loading')).toHaveCount(0);if(terminal!=='interrupted'){state='running';await page.reload();await expect(text).not.toBeEmpty();}}
});

test('mobile search keeps cross-category drafts and declining Settings exit preserves them',async({page,context})=>{
  const token=await fixtureToken(context,'preview-guards@example.invalid');await context.addInitScript(token=>localStorage.setItem('aicalendar_token',token),token);await page.setViewportSize({width:390,height:844});await page.goto(base+'/settings/account/profile');await page.getByRole('button', { name: /^个人背景/ }).click();
    const draft=page.getByLabel('职业背景',{exact:true});await page.getByRole('button',{name:'编辑职业背景'}).click();
    await page.getByRole('dialog').getByRole('textbox',{name:'职业背景'}).fill('通过搜索跳转仍需保护的合成草稿');
    await page.getByRole('button',{name:'保存到草稿'}).click();
    const header=page.locator('.secondary-page-header');await header.getByRole('button',{name:'搜索设置',exact:true}).click();await header.getByRole('button',{name:'关闭设置搜索',exact:true}).click();await expect(header.getByRole('button',{name:'搜索设置',exact:true})).toBeFocused();await expect(header.getByRole('heading',{name:'个人资料',level:1})).toBeVisible();
  await header.getByRole('button',{name:'搜索设置',exact:true}).click();await header.getByRole('combobox',{name:'搜索设置',exact:true}).fill('通知');await header.getByRole('option').first().click();await expect(page).toHaveURL(/\/settings\/notifications\?settings=/);
  // Ordinary drafts belong to the Settings workspace and survive category changes.
  await page.goBack();await expect(page).toHaveURL(base+'/settings/account/profile');await expect(draft).toHaveText('通过搜索跳转仍需保护的合成草稿');
  await page.getByRole('link',{name:'返回设置',exact:true}).click();
  await page.getByRole('link',{name:'返回主应用',exact:true}).click();
  const guard = page.getByRole('dialog',{name:'放弃未保存的修改？',exact:true});
  await expect(guard).toHaveCount(1);
  await expect(guard).toContainText('返回主应用会丢弃以下未保存的修改：个人资料');
  await guard.getByRole('button',{name:'继续编辑',exact:true}).click();
  await expect(guard).toBeHidden();
  await expect(page).toHaveURL(base+'/settings');await page.goBack();await expect(page).toHaveURL(base+'/settings/account/profile');await expect(draft).toHaveText('通过搜索跳转仍需保护的合成草稿');
});

test('periodic reminder card actions follow the metadata on phones', async ({ page, context }) => {
  const token = await fixtureToken(context, 'preview-guards@example.invalid');
  await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  const card = {
    type: 'credit_card', name: '用于验证换行的合成信用卡周期提醒'.repeat(4), enabled: true,
    nextReminderDate: '2030-01-12', lastReminderDate: '2030-01-01',
    currentCycle: { dueDate: '2030-01-13', status: 'pending' },
    config: { statementDay: 8, paymentDay: 13, paymentMonthOffset: 0, reminderOffsets: [1, 0] },
  };
  await page.route('**/api/cycle-reminders', route => route.fulfill({
    json: { tasks: [{ ...card, id: 'compact-active' }, { ...card, id: 'compact-paused', enabled: false }] },
  }));
  await page.goto(base + '/reminders');
  const cards = page.locator('.task-card');
  await expect(cards).toHaveCount(2);
  for (const width of [390, 430]) {
    await page.setViewportSize({ width, height: 844 });
    for (const item of await cards.all()) {
      const lastReminder = (await item.locator('.last-reminder').boundingBox())!;
      const actions = (await item.locator('.card-actions').boundingBox())!;
      const gap = actions.y - lastReminder.y - lastReminder.height;
      expect(gap).toBeGreaterThanOrEqual(9);
      expect(gap).toBeLessThanOrEqual(11);
      const edit = item.getByRole('button', { name: '编辑周期提醒' });
      expect((await edit.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(cards.first().locator('.task-card-foot')).toHaveCSS('flex-direction', 'row');
});
