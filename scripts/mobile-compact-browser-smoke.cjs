// Synthetic loopback UI only. Run baseline before rebuilding; compare against the same saved directory.
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const base=process.env.ORBIT_PREVIEW_URL||'http://127.0.0.1:4183';
assert.equal(new URL(base).hostname,'127.0.0.1','only the isolated loopback preview is allowed');
const output=process.env.ORBIT_UI_QA_DIR||fs.mkdtempSync(path.join(os.tmpdir(),'orbit-mobile-compact-'));
const baseline=process.argv.includes('--baseline');fs.mkdirSync(output,{recursive:true});
(async()=>{const browser=await chromium.launch({channel:process.env.ORBIT_BROWSER_CHANNEL||'msedge',headless:true});const errors=[],checks=[],metrics=[];let activePage;
  try {const context=await browser.newContext({permissions:['clipboard-read','clipboard-write']});const login=await context.request.post(base+'/api/auth/login',{data:{email:'preview@example.invalid',password:'OrbitPreview123!'}});assert.equal(login.status(),200);const {token}=await login.json();const auth={Authorization:'Bearer '+token};assert.equal((await context.request.put(base+'/api/library/preferences',{headers:auth,data:{sort:'created_desc'}})).status(),200);
    await context.addInitScript(t=>localStorage.setItem('aicalendar_token',t),token);
    await context.route('**/*',route=>new URL(route.request().url()).origin===base?route.continue():route.abort());
    await context.route('**/api/orbit/providers',route=>route.fulfill({json:{providers:[{id:'workbuddy',connected:true},{id:'chatgpt',connected:true}]}}));
    await context.route('**/api/models',route=>route.fulfill({json:{models:[{id:'Luna',name:'Luna'}]}}));
    await context.route('**/api/orbit/chatgpt/models',route=>route.fulfill({json:{models:[{id:'Luna',name:'Luna'}]}}));
    await context.route('**/api/schedule-model',route=>route.fulfill({json:{model:'Luna'}}));
    const page=await context.newPage();activePage=page;page.on('pageerror',error=>errors.push(error.message));const aiWrites=[];page.on('request',request=>{if(request.method()==='POST'&&/\/api\/(?:ai-chat|orbit\/conversations\/[^/]+\/requests)/.test(request.url()))aiWrites.push(request.url());});
    const openProduct = async (name, route) => {
      const dock = page.getByRole('navigation', { name: '产品导航' });
      const item = dock.getByRole('button', { name, exact: true });
      // On mobile the keyboard occupies the dock while the composer has focus.
      if (await page.locator('.ai-assistant-page .schedule-ai-composer textarea:focus').count()) {
        await page.keyboard.press('Tab');
        await dock.waitFor({ state: 'visible' });
      }
      if (name === '首页' || name === '日程' || await item.isVisible()) await item.click();
      else {
        await page.getByRole('button', { name: '个人菜单', exact: true }).click();
        await page.getByRole('dialog', { name: '个人菜单', exact: true }).getByRole('button', { name, exact: true }).click();
      }
      await page.waitForURL(base + route);
    };
    const returnFromSettings = async () => {
      const parent = page.getByRole('link', { name: '返回设置', exact: true });
      if (await parent.isVisible()) await parent.click();
      await page.getByRole('link', { name: '返回主应用', exact: true }).click();
    };
    const overflow=async label=>{assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),label);checks.push(label);};
    for(const [width,height] of [[390,844],[430,932],[768,1024],[1440,900]])for(const theme of ['light','dark']) {
      await page.setViewportSize({width,height});await page.addInitScript(t=>localStorage.setItem('theme',t),theme);
      for(const route of ['assistant','today','schedule','reminders','reports','library']) {
        await page.goto(base+'/'+route);await page.locator('.orbit-app-header').waitFor();await page.waitForTimeout(300);await overflow(route+' '+width+' '+theme);
        if(route==='assistant') await page.getByLabel('AI 助手输入框',{exact:true}).waitFor();
        metrics.push(await page.evaluate(({route,width,theme})=>{const height=selector=>document.querySelector(selector)?.getBoundingClientRect().height;return {route,width,theme,shell:height('.orbit-app-header'),composer:height('.schedule-ai-composer-wrap'),header:height('.library-header')||height('.daily-reports-header')};},{route,width,theme}));
        await page.screenshot({path:path.join(output,(baseline?'before-':'after-')+route+'-'+width+'-'+theme+'.png')});
      }
      const searchField=page.getByRole('searchbox',{name:'搜索日程、记事、日报、知识库、设置…',exact:true});
      if(baseline) await page.getByLabel('打开全局搜索',{exact:true}).click();
      else if(width<768) {
        await page.getByLabel('打开全局搜索',{exact:true}).click();await searchField.waitFor();
        assert.equal(await searchField.evaluate(element=>element===document.activeElement),false);
        await searchField.click();
      } else {
        await page.keyboard.press('Control+k');await searchField.waitFor();
      }
      await page.getByLabel('搜索日程、记事、日报、知识库、设置…',{exact:true}).waitFor();
      if(!baseline) await page.waitForFunction(()=>document.activeElement?.getAttribute('type')==='search');
      const searchMetrics = await searchField.evaluate(element => ({
        input: element.closest('.oui-search-field, .global-search-input-wrap').getBoundingClientRect().height,
        header: element.closest('.global-search-head').getBoundingClientRect().height,
      }));
      metrics.push({route:'search',width,theme,...searchMetrics});
      await overflow('search '+width+' '+theme);await page.screenshot({path:path.join(output,(baseline?'before-':'after-')+'search-'+width+'-'+theme+'.png')});await page.getByLabel('关闭统一搜索',{exact:true}).click();
    }
    if(!baseline) {
      fs.writeFileSync(path.join(output,'matrix.json'),JSON.stringify({checks,metrics,errors},null,2));
      await page.setViewportSize({width:390,height:844});await page.goto(base+'/assistant');const input=page.getByLabel('AI 助手输入框',{exact:true});await input.waitFor();await page.waitForURL('**/assistant?conversation=*');
      await page.getByRole('group',{name:'发送方式',exact:true}).getByRole('button',{name:'记事',exact:true}).click();const noteInput=page.getByLabel('记事输入框',{exact:true});assert.equal(await page.getByRole('button',{name:/^切换模型/}).count(),0);
      const composerHeight=await page.locator('.schedule-ai-composer-wrap').evaluate(element=>element.getBoundingClientRect().height);assert.ok(composerHeight<=112,'blank note composer '+composerHeight);checks.push('blank composer '+composerHeight+'px');
      await noteInput.fill('已保存的草稿应彻底清空');let saved=page.waitForResponse(response=>response.url().endsWith('/api/note-items')&&response.request().method()==='POST');await page.getByRole('button',{name:'保存记事',exact:true}).click();assert.equal((await saved).status(),201);await page.waitForFunction(()=>document.querySelector('.schedule-ai-composer-field')?.value==='');
      for(const [name,route] of [['首页','/'],['日程','/schedule'],['周期提醒','/reminders'],['日报','/reports'],['知识库','/library']]) {await openProduct(name,route);await page.getByRole('button',{name:'AI 对话',exact:true}).click();await page.getByLabel('AI 助手输入框',{exact:true}).waitFor();assert.equal(await page.getByLabel('AI 助手输入框',{exact:true}).inputValue(),'');}checks.push('saved draft cleared across five navigation routes');
      await page.getByLabel('AI 助手输入框',{exact:true}).fill('未发送草稿');await page.locator('[data-account-menu-trigger]').click();await page.getByRole('menuitem',{name:'设置',exact:true}).or(page.getByRole('dialog',{name:'个人菜单',exact:true}).getByRole('button',{name:'设置',exact:true})).click();await page.locator('a[href="/settings/advanced"]:visible').first().click();await page.getByRole('link',{name:'打开邮箱导入',exact:true}).click();await page.getByRole('link',{name:'返回今日行动中心',exact:true}).click();await page.waitForURL(base+'/today');await page.getByRole('button',{name:'AI 对话',exact:true}).click();await page.waitForFunction(()=>document.querySelector('.schedule-ai-composer-field')?.value==='未发送草稿');checks.push('unsent draft survives email entry and return');
      await page.getByRole('group',{name:'发送方式',exact:true}).getByRole('button',{name:'记事',exact:true}).click();await noteInput.fill('慢保存原文');
      let release;let started;const reached=new Promise(resolve=>started=resolve);const gate=new Promise(resolve=>release=resolve);
      await page.route('**/api/note-items',async route=>{if(route.request().method()!=='POST')return route.continue();const response=await route.fetch();started();await gate;await route.fulfill({response});});
      await page.getByRole('button',{name:'保存记事',exact:true}).click();await reached;await noteInput.fill('保存期间的新草稿');await openProduct('知识库','/library');release();await page.getByRole('button',{name:'AI 对话',exact:true}).click();await page.waitForFunction(()=>document.querySelector('.schedule-ai-composer-field')?.value==='保存期间的新草稿');await page.unroute('**/api/note-items');checks.push('late success after unmount preserves newer text');
      // The 503 message and the original draft must survive until a manual check.
      const acknowledgeNote = async () => {
        const save=page.getByRole('button',{name:'保存记事',exact:true});
        const check=page.getByRole('alert').filter({hasText:'记事保存结果待核对'});
        await check.waitFor();
        assert.equal(await save.isDisabled(),true);
        await check.getByRole('button',{name:'我已核对',exact:true}).click();
        assert.equal(await save.isEnabled(),true);
      };
      await page.getByRole('group',{name:'发送方式',exact:true}).getByRole('button',{name:'记事',exact:true}).click();await noteInput.fill('失败后保留文字');await page.route('**/api/note-items',route=>route.request().method()==='POST'?route.fulfill({status:503,json:{error:'合成保存失败'}}):route.continue());await page.getByRole('button',{name:'保存记事',exact:true}).click();await page.getByRole('alert').filter({hasText:'合成保存失败'}).waitFor();assert.equal(await noteInput.inputValue(),'失败后保留文字');
      await acknowledgeNote();
      assert.equal(await noteInput.inputValue(),'失败后保留文字');await page.unroute('**/api/note-items');checks.push('save failure retains draft');
      const image=await require('sharp')({create:{width:80,height:50,channels:3,background:'#b35d74'}}).png().toBuffer();
      await noteInput.fill('图文第一段\n\n图文第二段');await page.getByLabel('更多功能',{exact:true}).click();assert.equal(await page.getByRole('button',{name:/切换模型/}).count(),0);await page.getByRole('button',{name:/插入图片/}).click();
      await page.locator('input[type=file][accept="image/jpeg,image/png,image/webp"]').setInputFiles([{name:'first.png',mimeType:'image/png',buffer:image},{name:'second.png',mimeType:'image/png',buffer:image}]);await page.locator('.schedule-ai-composer-wrap .note-images img').nth(1).waitFor();await page.getByRole('button',{name:'查看图片 2：second.png',exact:true}).focus();
      await page.getByLabel('图片 2 前移',{exact:true}).click();
      saved=page.waitForResponse(response=>response.url().endsWith('/api/note-items')&&response.request().method()==='POST');await page.getByRole('button',{name:'保存记事',exact:true}).click();const created=(await (await saved).json()).items;assert.equal(created.length,1);assert.equal(created[0].images.length,2);assert.equal(created[0].content,'图文第一段\n\n图文第二段');await page.getByLabel('打开 AI 记事板',{exact:true}).click();const card=page.locator('#orbit-note-'+created[0].id);await card.waitFor();await card.locator('.note-images img').nth(1).waitFor();await card.getByRole('button',{name:'查看图片 1：second.png',exact:true}).click();await page.getByLabel('关闭图片',{exact:true}).click();
      await card.getByRole('button',{name:/复制记事/}).click();await page.waitForTimeout(300);const clipboard=await page.evaluate(async()=>{const items=await navigator.clipboard.read();return {types:items[0].types,html:await(await items[0].getType('text/html')).text(),text:await(await items[0].getType('text/plain')).text()};});assert.ok(clipboard.types.includes('text/html'));assert.equal(clipboard.text.replace(/\r\n/g,'\n'),created[0].content);assert.equal((clipboard.html.match(/data:image\/png;base64,/g)||[]).length,2);fs.writeFileSync(path.join(output,'clipboard.html'),clipboard.html);checks.push('single clipboard item contains HTML embedded bytes and plain text');
      await page.evaluate(()=>{const target=document.createElement('div');target.id='clipboard-target';target.contentEditable='true';target.style='position:fixed;inset:50px 12px;z-index:999999;background:white;color:black;overflow:auto';document.querySelector('dialog[open]').append(target);target.focus();});await page.keyboard.press('ControlOrMeta+v');await page.waitForFunction(()=>document.querySelectorAll('#clipboard-target img').length===2);assert.ok(await page.locator('#clipboard-target').innerText().then(text=>text.includes('图文第一段')));assert.ok(await page.locator('#clipboard-target img').first().evaluate(image=>image.naturalWidth>0));await page.evaluate(()=>document.getElementById('clipboard-target').remove());checks.push('native paste into browser rich editor retains text and two images');
      await page.evaluate(()=>{window.__clipboardWrite=navigator.clipboard.write;Object.defineProperty(navigator.clipboard,'write',{value:()=>Promise.reject(new Error('合成权限拒绝')),configurable:true});});
      await card.getByRole('button',{name:/复制记事/}).click();let copyDialog=page.getByRole('dialog',{name:'复制图文记事',exact:true});await copyDialog.locator('.note-copy-preview img').nth(1).waitFor();await copyDialog.screenshot({path:path.join(output,'note-copy-fallback-390-dark.png')});await copyDialog.getByRole('button',{name:'选择图文',exact:true}).click();assert.ok(await page.evaluate(()=>getSelection().toString().includes('图文第一段')));await copyDialog.getByRole('button',{name:'仅复制文字',exact:true}).click();await copyDialog.getByText('已复制文字',{exact:true}).waitFor();await page.getByLabel('关闭复制预览',{exact:true}).click();await page.evaluate(()=>Object.defineProperty(navigator.clipboard,'write',{value:window.__clipboardWrite,configurable:true}));checks.push('clipboard rejection opens selectable rich preview and text fallback');
      await card.getByRole('button',{name:/编辑记事/}).click();await card.getByLabel('编辑记事正文').fill('图文编辑保留两张图片');await card.getByRole('button',{name:/保存记事/}).click();await card.locator('.note-board-content-button').getByText('图文编辑保留两张图片',{exact:true}).waitFor();await page.getByLabel('关闭记事板',{exact:true}).click();await page.getByRole('dialog',{name:'AI 记事板',exact:true}).waitFor({state:'detached'});checks.push('image note edit and gallery');
      await page.getByLabel('记事输入框',{exact:true}).fill('');await page.evaluate(async id=>{const response=await fetch('/api/note-items/images/'+id,{headers:{Authorization:'Bearer '+localStorage.getItem('aicalendar_token')}});await navigator.clipboard.write([new ClipboardItem({'image/png':await response.blob()})]);},created[0].images[0].id);await page.getByLabel('记事输入框',{exact:true}).click();await page.waitForFunction(()=>document.activeElement?.getAttribute('aria-label')==='记事输入框');await page.keyboard.press('ControlOrMeta+v');await page.locator('.schedule-ai-composer-wrap .note-images img').waitFor();
      saved=page.waitForResponse(response=>response.url().endsWith('/api/note-items')&&response.request().method()==='POST');await page.getByRole('button',{name:'保存记事',exact:true}).click();const pasted=(await(await saved).json()).items;assert.equal(pasted.length,1);assert.equal(pasted[0].content,'');assert.equal(pasted[0].images.length,1);await page.waitForFunction(()=>!document.querySelector('.schedule-ai-composer-wrap .note-images'));checks.push('native image paste and image-only save');
      await page.locator('input[type=file][accept="image/jpeg,image/png,image/webp"]').setInputFiles([1,2,3,4].map(index=>({name:index+'.png',mimeType:'image/png',buffer:image})));await page.getByRole('alert').filter({hasText:'最多 3 张'}).waitFor();assert.equal(await page.locator('.schedule-ai-composer-wrap .note-images').count(),0);checks.push('four-image upload rejected without draft changes');
      await noteInput.fill('上传失败保留文字');await page.route('**/api/note-items/images',route=>route.fulfill({status:503,json:{error:'合成上传失败'}}));await page.locator('input[type=file][accept="image/jpeg,image/png,image/webp"]').setInputFiles({name:'retry.png',mimeType:'image/png',buffer:image});await page.getByRole('alert').filter({hasText:'合成上传失败'}).waitFor();assert.equal(await noteInput.inputValue(),'上传失败保留文字');await page.unroute('**/api/note-items/images');await page.locator('input[type=file][accept="image/jpeg,image/png,image/webp"]').setInputFiles({name:'retry.png',mimeType:'image/png',buffer:image});await page.locator('.schedule-ai-composer-wrap .note-images img').waitFor();
      await page.route('**/api/note-items',route=>route.request().method()==='POST'?route.fulfill({status:503,json:{error:'合成图文保存失败'}}):route.continue());await page.getByRole('button',{name:'保存记事',exact:true}).click();await page.getByRole('alert').filter({hasText:'合成图文保存失败'}).waitFor();assert.equal(await page.locator('.schedule-ai-composer-wrap .note-images img').count(),1);assert.equal(await noteInput.inputValue(),'上传失败保留文字');
      await acknowledgeNote();
      const retainedImage=page.locator('.schedule-ai-composer-wrap .note-images img');
      assert.equal(await retainedImage.count(),1);
      assert.equal(await retainedImage.getAttribute('alt'),'retry.png');
      assert.equal(await noteInput.inputValue(),'上传失败保留文字');await page.unroute('**/api/note-items');await page.getByRole('button',{name:'保存记事',exact:true}).click();await page.waitForFunction(()=>document.querySelector('.schedule-ai-composer-field')?.value==='');checks.push('upload retry and image save failure retain complete draft');
      await openProduct('知识库','/library');const filter=page.getByRole('button',{name:'筛选与排序',exact:true});await filter.click();let sheet=page.getByRole('dialog',{name:'筛选与排序',exact:true});await sheet.getByRole('combobox',{name:'筛选内容形态',exact:true}).click();const filtered=page.waitForResponse(response=>response.url().includes('/api/library?')&&response.url().includes('kind=fragment'));await page.getByRole('option',{name:'知识碎片',exact:true}).click();await filtered;await page.waitForFunction(()=>document.querySelector('.library-page').getAttribute('aria-busy')==='false');assert.equal(await page.locator('.library-card.article').count(),0);await sheet.getByRole('combobox',{name:'知识库排序',exact:true}).click();const sorted=page.waitForResponse(response=>response.url().endsWith('/api/library/preferences')&&response.request().method()==='PUT');await page.getByRole('option',{name:'名称正序',exact:true}).click();assert.equal((await sorted).status(),200);await page.keyboard.press('Escape');await sheet.waitFor({state:'detached'});assert.ok(await filter.evaluate(el=>el===document.activeElement));checks.push('immediate filter, persisted cloud sorting and Escape focus');
      const list=page.locator('.library-page');await list.evaluate(element=>element.scrollTop=150);const first=page.locator('.library-card-open').first();await first.click();await page.locator('.library-document').waitFor();await page.getByRole('button',{name:'返回知识库',exact:true}).or(page.getByRole('link',{name:'返回知识库',exact:true})).click();await page.locator('.library-card.fragment').first().waitFor();assert.equal(await page.locator('.library-card.article').count(),0);checks.push('reader return retains filter');
      await page.route('**/api/library/preferences',route=>route.request().method()==='PUT'?route.fulfill({status:503,json:{error:'合成排序失败'}}):route.continue());await filter.click();sheet=page.getByRole('dialog',{name:'筛选与排序',exact:true});await sheet.getByRole('combobox',{name:'知识库排序',exact:true}).click();await page.getByRole('option',{name:'修改时间倒序',exact:true}).click();await sheet.getByRole('alert').filter({hasText:'合成排序失败'}).waitFor();assert.equal(await sheet.getByRole('combobox',{name:'知识库排序',exact:true}).innerText(),'名称正序');assert.equal(await page.locator('.library-card.article').count(),0);await page.keyboard.press('Escape');await sheet.waitFor({state:'detached'});await page.unroute('**/api/library/preferences');checks.push('sorting failure preserves last saved sort, active filter and close focus');
      await openProduct('日报','/reports');
      const reportRequest = page.waitForRequest(r => new URL(r.url()).pathname === '/api/daily-reports');
      await page.goto(base + '/reports?view=candidates&shadow=1');
      await page.waitForURL(base + '/reports');
      const params = new URL((await reportRequest).url()).searchParams;
      assert.equal(params.get('view'), 'received');
      assert.equal(params.has('shadow'), false);
      await page.locator('.daily-report-featured-open').waitFor();
      assert.equal(await page.getByRole('button', { name: /筛选日报/ }).count(), 0);
      assert.equal(await page.getByText(/候选对照|新版预览|非正式/).count(), 0);
      checks.push('daily archive redirects obsolete filters to received editions only');
      const settingsReturnUrl = page.url();
      await page.getByLabel('打开全局搜索', { exact: true }).click();
      await page.getByLabel('搜索日程、记事、日报、知识库、设置…').fill('导出全库');
      await page.getByRole('button', { name: /导出全库.*知识库/ }).first().click();
      const exportRow = page.locator('#library-full-export');
      await exportRow.waitFor({ state: 'visible' });
      await page.waitForFunction(() => document.activeElement?.id === 'library-full-export');
      const [download] = await Promise.all([page.waitForEvent('download'), exportRow.click()]);
      assert.ok(download.suggestedFilename().endsWith('.json'));
      await returnFromSettings();
      await page.waitForURL(settingsReturnUrl);
      checks.push('global search locates settings export, downloads and returns to its source');
      await page.route('**/api/library?*',route=>route.fulfill({status:503,json:{error:'合成读取失败'}}));await page.goto(base+'/library');await page.getByRole('alert').filter({hasText:'合成读取失败'}).waitFor();await page.unroute('**/api/library?*');await page.getByRole('button',{name:'重试',exact:true}).click();await page.locator('.library-card').first().waitFor();checks.push('failed library load exposes working retry');
      await page.route('**/api/library?*',async route=>{await new Promise(resolve=>setTimeout(resolve,250));await route.fulfill({json:{items:[],total:0}});});await page.goto(base+'/library');await page.getByText('正在加载知识库…',{exact:true}).waitFor();await page.getByText('还没有符合条件的内容',{exact:true}).waitFor();await overflow('library empty mobile');await page.unroute('**/api/library?*');checks.push('library loading and empty states');
      await page.goto(base+'/assistant');await page.getByRole('group',{name:'发送方式',exact:true}).getByRole('button',{name:'记事',exact:true}).focus();await page.keyboard.press('ArrowLeft');assert.ok(await page.getByRole('button',{name:/^切换模型/}).isVisible());await page.keyboard.press('ArrowRight');assert.equal(await page.getByRole('button',{name:/^切换模型/}).count(),0);checks.push('segmented keyboard and conditional provider');
      await page.setViewportSize({width:390,height:480});await page.getByLabel('记事输入框',{exact:true}).fill(Array(24).fill('长输入仍可滚动').join('\n'));assert.ok(await page.getByLabel('记事输入框',{exact:true}).evaluate(element=>element.getBoundingClientRect().height<=145));await overflow('reduced viewport long composer');assert.ok(await page.getByRole('button',{name:'保存记事',exact:true}).evaluate(element=>element.getBoundingClientRect().bottom<=innerHeight));await page.getByLabel('记事输入框',{exact:true}).fill('');await page.setViewportSize({width:390,height:844});checks.push('long composer bounded in reduced viewport');
      const mode = page.getByRole('group', { name: '发送方式', exact: true });
      const noteMode = mode.getByRole('button', { name: '记事', exact: true });
      const commandMode = mode.getByRole('button', { name: '指令', exact: true });
      const pressNoteMode = async () => {
        // Resizing and toggling the keyboard can move the toolbar between frames.
        await noteMode.click({ trial: true });
        const bounds = await mode.boundingBox();
        const point = { x: bounds.x + bounds.width * 0.75, y: bounds.y + bounds.height / 2 };
        await page.mouse.move(point.x, point.y);
        assert.ok(await noteMode.evaluate((button, { x, y }) => button.contains(document.elementFromPoint(x, y)), point));
        await page.mouse.down();
        return bounds;
      };
      await page.waitForFunction(() => document.documentElement.style.getPropertyValue('--orbit-vv-height') === '844px');
      const horizontal = await pressNoteMode();
      await page.mouse.move(horizontal.x + horizontal.width * 0.25, horizontal.y + horizontal.height / 2, { steps: 6 });
      await page.mouse.up();
      assert.equal(await commandMode.getAttribute('aria-pressed'), 'true');
      await noteMode.click();
      assert.equal(await noteMode.getAttribute('aria-pressed'), 'true');
      const vertical = await pressNoteMode();
      await page.mouse.move(vertical.x + vertical.width * 0.72, vertical.y + vertical.height / 2 - 60, { steps: 6 });
      await page.mouse.up();
      assert.equal(await noteMode.getAttribute('aria-pressed'), 'true');
      checks.push('horizontal segmented pointer drag and vertical gesture guard');
      await page.emulateMedia({reducedMotion:'reduce'});assert.ok(parseFloat(await page.locator('.orbit-segmented-indicator').first().evaluate(element=>getComputedStyle(element).transitionDuration))<=0.001);checks.push('reduced motion');
      await page.locator('[data-account-menu-trigger]').focus();await page.keyboard.press('Enter');await page.getByRole('dialog',{name:'个人菜单',exact:true}).getByText('preview@example.invalid',{exact:true}).click();assert.equal(await page.getByRole('menuitem', {name:'研究与观点',exact:true}).or(page.getByRole('dialog', {name:'个人菜单',exact:true}).getByRole('button', {name:'研究与观点',exact:true})).count(),0);assert.ok(await page.getByRole('dialog',{name:'个人菜单',exact:true}).getByRole('button',{name:'设置',exact:true}).isVisible());await page.screenshot({path:path.join(output,'shell-account-menu-390-dark.png'),fullPage:true});await page.keyboard.press('Escape');await page.getByRole('dialog',{name:'个人菜单',exact:true}).waitFor({state:'detached'});assert.equal(await page.getByRole('dialog',{name:'个人菜单',exact:true}).count(),0);assert.ok(await page.locator('[data-account-menu-trigger]').evaluate(element=>element===document.activeElement));checks.push('grouped avatar menu and keyboard close');
      await page.route('**/api/daily-reports?*',async route=>{const response=await route.fetch();const data=await response.json();data.reports=data.reports.map((report,index)=>({...report,heroImageUrl:index<3?'data:image/png;base64,'+image.toString('base64'):null,heroImageVisualKind:'photo',heroImageCredit:'合成色块，仅用于布局验收'}));await route.fulfill({response,json:data});});
      for(const [width,height] of [[390,844],[430,932],[768,1024],[1440,900]])for(const theme of ['light','dark']){await page.setViewportSize({width,height});await page.addInitScript(t=>localStorage.setItem('theme',t),theme);await page.goto(base+'/reports');await page.locator('.daily-report-card-hero').first().waitFor();await page.waitForFunction(()=>document.querySelector('.daily-report-card-hero')?.naturalWidth>0);if(width<768)assert.ok(await page.locator('.daily-report-card-open.with-image').first().evaluate(card=>{const image=card.querySelector('img').getBoundingClientRect(),body=card.querySelector('.daily-report-card-body'),text=body.getBoundingClientRect().left+parseFloat(getComputedStyle(body).paddingLeft);return image.width===88&&image.right<=text-8;}));await overflow('report image cards '+width+' '+theme);await page.screenshot({path:path.join(output,'after-reports-images-'+width+'-'+theme+'.png')});}await page.unroute('**/api/daily-reports?*');
      assert.deepEqual(aiWrites,[]);checks.push('note workflows issue no AI requests');
      await page.goto(base+'/assistant');await page.getByLabel('AI 助手输入框',{exact:true}).fill('退出时清理活动草稿');assert.ok(await page.evaluate(()=>Object.keys(sessionStorage).some(key=>key.startsWith('orbit-draft:preview-owner:'))));await page.locator('[data-account-menu-trigger]').click();await page.getByRole('dialog',{name:'个人菜单',exact:true}).getByRole('button',{name:'退出登录',exact:true}).click();await page.getByRole('dialog',{name:'退出当前登录？',exact:true}).getByRole('button',{name:'退出登录',exact:true}).click();await page.waitForURL('**/login');assert.equal(await page.evaluate(()=>Object.keys(sessionStorage).some(key=>key.startsWith('orbit-draft:preview-owner:'))),false);checks.push('logout with active composer clears account draft and navigates');
    }
    assert.deepEqual(errors,[]);fs.writeFileSync(path.join(output,baseline?'baseline.json':'result.json'),JSON.stringify({checks,metrics,errors},null,2));console.log(JSON.stringify({output,checks:checks.length,errors}));
  } finally {if(!baseline&&activePage)await activePage.screenshot({path:path.join(output,'last-state.png')}).catch(()=>{});await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
