import { checkAlert } from './contrast';
import { test, expect } from '@playwright/test';
import { fixtureToken } from './auth-fixture';
import { checkVisual, diagnosticScreenshot } from './visual-check';

// These cases share synthetic accounts. Note saves and image uploads share one in-flight slot per owner.
test.describe.configure({ mode: 'default' });

const base='http://127.0.0.1:4187';
for(const [width,height] of [[390,844],[430,932],[768,1024],[1440,900]])for(const theme of ['light','dark'])test(`AI connection guidance ${width} ${theme}: provider-specific underlined settings link preserves input`,async({context,page})=>{
  const token=await fixtureToken(context,'preview-guards@example.invalid');
  await context.addInitScript(({token,theme})=>{localStorage.setItem('aicalendar_token',token);localStorage.setItem('theme',theme);},{token,theme});
  await page.setViewportSize({width,height});
  let connected=false, providerReads=0;
  await page.route('**/api/orbit/ai-connections', route => route.fulfill({status:404,json:{error:'旧版服务'}}));
  await page.route('**/api/orbit/providers',route=>{providerReads++;return route.fulfill({json:{providers:[{id:'workbuddy',connected},{id:'chatgpt',connected}]}});});
  await page.route('**/api/models',route=>route.fulfill({json:{models:[{modelId:'synthetic-model',displayName:'合成模型'}]}}));
  await page.route('**/api/orbit/chatgpt/models',route=>route.fulfill({json:{models:[{id:'Luna',name:'Luna'}]}}));
  await page.route('**/api/orbit/preferences',route=>route.request().method()==='GET'?route.fulfill({json:{autoKnowledge:false,aiSelection:{provider:'workbuddy',models:{workbuddy:'synthetic-model',chatgpt:'Luna'}}}}):route.fulfill({json:{success:true}}));
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  await page.goto(base+'/assistant');
  const composer=page.getByRole('textbox',{name:'AI 助手输入框'});
  const hint=page.locator('#orbit-ai-connection-hint');
  await expect(hint).toContainText('未连接可用模型');
  await expect(page.getByRole('button',{name:'切换模型 · 未配置模型'})).toHaveCount(1);
  await expect(page.getByRole('link',{name:'模型设置',exact:true})).toHaveCount(0);
  const workbuddy=page.getByRole('link',{name:'去配置 WorkBuddy',exact:true});
  await expect(workbuddy).toHaveAttribute('href','/settings/ai?settings=setting-ai-8qd2c6');
  expect(await workbuddy.evaluate(el=>getComputedStyle(el).textDecorationLine)).toContain('underline');
  await composer.fill('下周一的输入草稿，请保留。');
  await expect(page.getByRole('button',{name:'发送',exact:true})).toBeDisabled();
  await checkVisual(page,`ai-connection-missing-${width}-${theme}.png`,false,false);
  await workbuddy.click();await expect(page).toHaveURL(/\/settings\/ai\?settings=setting-ai-8qd2c6/);
  await expect(page.locator('#setting-ai-8qd2c6')).toBeVisible();
  await page.goBack();await expect(composer).toHaveValue('下周一的输入草稿，请保留。');
  await page.getByRole('button',{name:'更多功能',exact:true}).click();
  await page.getByRole('dialog').getByRole('button',{name:/^切换模型/}).click();
  const picker=page.getByRole('dialog',{name:'切换模型',exact:true});
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  const group=picker.getByRole('region',{name:'ChatGPT',exact:true});
  await expect(group).toContainText('未连接');
  await expect(group.getByText('ChatGPT',{exact:true})).toHaveCount(1);
  const chatgpt=group.getByRole('link',{name:'去配置 ChatGPT',exact:true});
  await expect(chatgpt).toHaveAttribute('href','/settings/ai?settings=setting-ai-1xetp3u');
  await chatgpt.click();await expect(page.locator('#setting-ai-1xetp3u')).toBeVisible();
  await page.goBack();await expect(composer).toHaveValue('下周一的输入草稿，请保留。');
  await page.getByRole('button',{name:'记事',exact:true}).click();
  await expect(hint).toHaveCount(0);await expect(page.getByRole('button',{name:/^切换模型/})).toHaveCount(0);await expect(page.getByRole('button',{name:'保存记事',exact:true})).toBeEnabled();
  await page.getByRole('button',{name:'指令',exact:true}).click();
  const reads=providerReads;connected=true;
  await page.evaluate(()=>window.dispatchEvent(new Event('orbit:provider-update')));
  await expect.poll(()=>providerReads).toBeGreaterThan(reads);
  await expect(hint).toHaveCount(0);await expect(page.getByRole('button',{name:'发送',exact:true})).toBeEnabled();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
  expect(errors).toEqual([]);
});

for (const first of ['connections', 'routing'] as const) {
  test('a missing model endpoint cannot hide a read error when ' + first + ' replies first', async ({context, page}) => {
    const token = await fixtureToken(context, 'preview-guards@example.invalid');
    await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
    const connections = base + '/api/orbit/ai-connections', routing = base + '/api/orbit/ai-routing';
    const oldPath = first === 'connections' ? connections : routing;
    const failedPath = first === 'connections' ? routing : connections;
    const firstReply = page.waitForResponse(oldPath);
    let recovered = false, legacyReads = 0;
    const writes: string[] = [];
    page.on('request', request => {
      const path = new URL(request.url()).pathname;
      if (['/api/orbit/ai-routing', '/api/orbit/preferences'].includes(path) && request.method() !== 'GET') writes.push(path);
    });
    await page.route(base + '/api/orbit/providers', route => {
      legacyReads++;
      return route.fulfill({ json: { providers: [{ id: 'workbuddy', connected: false }] } });
    });
    await page.route(oldPath, route => route.fulfill({ status: 404, json: { error: '旧版服务' } }));
    await page.route(failedPath, async route => {
      // Force the missing-endpoint response to arrive before the genuine error.
      await (await firstReply).finished();
      if (recovered) return route.fulfill({json: failedPath === routing
        ? { configured: false, default: null, overrides: {} } : { connections: [] }});
      return route.fulfill({status: first === 'connections' ? 503 : 403, json: {error: '当前模型信息读取失败。'}});
    });
    await page.goto(base + '/assistant');
    const composer = page.getByRole('textbox', { name: 'AI 助手输入框' });
    await composer.fill('保留正在编辑的内容');
    const button = page.getByRole('button', { name: /^切换模型 · (选择模型|未配置模型)$/ });
    await expect(button).toBeEnabled();
    expect(legacyReads).toBe(0);
    await expect(page.locator('#orbit-ai-connection-hint')).toHaveCount(0);
    await button.click();
    const picker = page.getByRole('dialog', { name: '切换模型' });
    await expect(picker.getByRole('alert')).toHaveText('当前模型信息读取失败。');
    recovered = true;
    await picker.getByRole('button', { name: '刷新模型目录' }).click();
    await expect(picker.getByRole('region', { name: 'WorkBuddy' })).toContainText('未连接');
    expect(legacyReads).toBe(1);
    await expect(composer).toHaveValue('保留正在编辑的内容');
    expect(writes).toEqual([]);
    expect(await page.evaluate(() => !!localStorage.getItem('aicalendar_token'))).toBe(true);
  });
}

test('a stale model response cannot start legacy requests after a session change', async ({ context, page }) => {
  const token = await fixtureToken(context, 'preview-guards@example.invalid');
  await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  const path = base + '/api/orbit/ai-connections';
  let release!: () => void;
  const ready = new Promise<void>(done => { release = done; });
  const started = page.waitForRequest(path);
  let legacyReads = 0;
  await page.route(base + '/api/orbit/providers', route => {
    legacyReads++;
    return route.fulfill({ json: { providers: [] } });
  });
  await page.route(base + '/api/orbit/ai-routing', route =>
    route.fulfill({ json: { configured: false, default: null, overrides: {} } }));
  await page.route(path, async route => {
    await ready;
    await route.fulfill({ status: 404, json: { error: '旧版服务' } });
  });
  try {
    await page.goto(base + '/assistant');
    await started;
    // Same-document changes do not deliver a storage event to this page.
    await page.evaluate(() => localStorage.removeItem('aicalendar_token'));
  } finally { release(); }
  const button = page.getByRole('button', { name: /^切换模型 · (选择模型|未配置模型)$/ });
  await expect(button).toBeEnabled();
  expect(legacyReads).toBe(0);
  await button.click();
  await expect(page.getByRole('dialog', { name: '切换模型' }).getByRole('alert')).toHaveText('登录状态已变化。');
});

for (const step of ['reading file', 'queued upload', 'wrong receipt', 'remove', 'retry'] as const) {
  test('chat attachment ownership during ' + step, async ({ page, context }) => {
    const owner = await fixtureToken(context, 'preview-guards@example.invalid');
    const next = await fixtureToken(context, 'preview-settings@example.invalid');
    await context.addInitScript(token => localStorage.setItem('aicalendar_token', token), owner);
    const switchAccount = () => page.evaluate(token => localStorage.setItem('aicalendar_token', token), next);
    const writes: string[] = [];
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    const existing = { id: 'before', name: '原件.txt', size: 6, mime: 'text/plain', sent: false,
      state: step === 'retry' ? 'failed' : 'ready' };
    const observe = (request: import('@playwright/test').Request) => {
      const account = request.headers().authorization === 'Bearer ' + owner ? 'original' : 'other';
      writes.push(request.method() + ' ' + account);
    };
    await page.route('**/api/orbit/conversations/*/attachments', async route => {
      const req = route.request();
      const conversationId = new URL(req.url()).pathname.split('/').at(-2);
      if (req.method() === 'GET') {
        const attachments = ['remove', 'retry'].includes(step) ? [{ ...existing, conversationId }] : [];
        return route.fulfill({ json: { attachments } });
      }
      observe(req);
      const { requestId, name } = req.postDataJSON();
      if (step === 'queued upload' && writes.length === 1) await switchAccount();
      return route.fulfill({ json: { attachment: {
        ...existing, id: step === 'wrong receipt' ? 'different' : requestId, conversationId, name,
      } } });
    });
    await page.route('**/api/orbit/attachments/**', route => {
      observe(route.request());
      return route.fulfill({ status: 403, json: { error: '拦截合成请求' } });
    });
    const loaded = page.waitForResponse('**/api/orbit/conversations/*/attachments');
    await page.goto(base + '/assistant');
    await loaded;
    const input = page.locator('.orbit-composer-content input[type=file][accept*=".docx"]');
    await expect(input).toHaveCount(1);
    const files = page.locator('.orbit-draft-file');
    await expect(input).toBeEnabled();

    if (step === 'remove' || step === 'retry') {
      const button = page.getByRole('button', { name: step === 'remove' ? '移除附件 原件.txt' : '重试', exact: true });
      await expect(button).toBeVisible();
      await switchAccount();
      await button.click();
    } else {
      if (step === 'reading file') await page.evaluate(token => {
        const read = FileReader.prototype.readAsDataURL;
        FileReader.prototype.readAsDataURL = function (blob) {
          read.call(this, blob);
          localStorage.setItem('aicalendar_token', token);
        };
      }, next);
      const names = step === 'queued upload' ? ['一.txt', '二.txt'] : ['一.txt'];
      await input.setInputFiles(names.map(name => ({ name, mimeType: 'text/plain', buffer: Buffer.from('sample') })));
    }
    const area = page.locator('.orbit-attachments-composer');
    await expect(area).toBeVisible();
    await expect(area).not.toContainText(/上传 \d+%|处理中…|移除中…/);
    expect(writes).toEqual(step === 'queued upload' || step === 'wrong receipt' ? ['POST original'] : []);
    if (step === 'wrong receipt') {
      await expect(files.getByRole('alert')).toHaveText('附件响应格式不正确');
      await expect(files.getByRole('button', { name: '重试' })).toBeEnabled();
    } else {
      await expect(area.getByRole('alert')).toHaveText('登录状态已变化。');
      await expect(files).toHaveCount(0);
    }
    await expect(page.getByRole('button', { name: '发送', exact: true })).toBeDisabled();
    expect(errors).toEqual([]);
  });
}

test('removing a queued chat attachment does not contact the server for the unsent file', async ({ context, page }) => {
  const token = await fixtureToken(context, 'preview-guards@example.invalid');
  await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  const calls: string[] = [];
  let release!: () => void;
  const paused = new Promise<void>(done => { release = done; });
  const path = '**/api/orbit/conversations/*/attachments';
  await page.route(path, async route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { attachments: [] } });
    const { requestId, name } = route.request().postDataJSON();
    const conversationId = new URL(route.request().url()).pathname.split('/').at(-2);
    calls.push(name);
    await paused;
    return route.fulfill({ json: { attachment: {
      id: requestId, conversationId, name, mime: 'text/plain', size: 6, state: 'ready', sent: false,
    } } });
  });
  await page.route('**/api/orbit/attachments/*', route => {
    calls.push(route.request().method());
    return route.fulfill({ status: 400, json: { error: '附件不存在' } });
  });
  const loaded = page.waitForResponse(path);
  await page.goto(base + '/assistant');
  await loaded;
  const input = page.locator('.orbit-composer-content input[type=file][accept*=".docx"]');
  await expect(input).toHaveCount(1);
  await expect(input).toBeEnabled();
  try {
    await input.setInputFiles(['先发.txt', '未发.txt'].map(name => ({ name, mimeType: 'text/plain', buffer: Buffer.from('sample') })));
    await expect.poll(() => calls).toEqual(['先发.txt']);
    const remove = page.getByRole('button', { name: '移除附件 未发.txt' });
    await remove.click();
    await expect(remove).toHaveCount(0);
  } finally { release(); }
  await expect(page.locator('.orbit-draft-file')).toHaveText(/先发.txt待发送/);
  await expect(page.locator('.orbit-attachments-composer [role=alert]')).toHaveCount(0);
  expect(calls).toEqual(['先发.txt']);
});

test('removing a chat attachment stays pending across a retry and keeps its result if removal fails', async ({ page, context }) => {
  const token = await fixtureToken(context, 'preview-guards@example.invalid');
  await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  const file = { id: 'pending', conversationId: '', name: '原件.txt', size: 6, mime: 'text/plain', sent: false };
  const api = base + '/api/orbit/attachments/' + file.id;
  await page.route('**/api/orbit/conversations/*/attachments', route => {
    file.conversationId = new URL(route.request().url()).pathname.split('/').at(-2)!;
    return route.fulfill({ json: { attachments: [{ ...file, state: 'failed' }] } });
  });
  let retry!: () => void, remove!: () => void;
  const parseGate = new Promise<void>(done => { retry = done; });
  const deleteGate = new Promise<void>(done => { remove = done; });
  await page.route(api + '/retry', async route => {
    await parseGate;
    return route.fulfill({ json: { attachment: { ...file, state: 'ready' } } });
  });
  let attempts = 0;
  await page.route(api, async route => {
    expect(route.request().method()).toBe('DELETE');
    if (++attempts > 1) return route.fulfill({ json: { success: true } });
    await deleteGate;
    return route.fulfill({ status: 503, json: { error: '合成删除失败' } });
  });
  await page.goto(base + '/assistant');
  const row = page.locator('.orbit-draft-file');
  const button = row.getByRole('button', { name: '移除附件 原件.txt' });
  const result = page.waitForResponse(api + '/retry');
  try {
    await row.getByRole('button', { name: '重试' }).click();
    await expect(row).toContainText('处理中…');
    await button.click();
    await expect(row).toContainText('移除中…');
    retry();
    await (await result).finished();
    await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    await expect.soft(row).toContainText('移除中…');
    await expect.soft(button).toBeDisabled();
  } finally { retry(); remove(); }
  await expect(page.getByRole('alert').filter({ hasText: '合成删除失败' })).toBeVisible();
  await expect(row).toContainText('待发送');
  await button.click();
  await expect(row).toHaveCount(0);
  expect(attempts).toBe(2);
});

test('chat attachment download drops a late response when the active account changes', async ({ context, page }) => {
  const first = await fixtureToken(context, 'preview-guards@example.invalid');
  const next = await fixtureToken(context, 'preview-settings@example.invalid');
  await context.addInitScript(token => localStorage.setItem('aicalendar_token', token), first);
  const file = { id: 'sent-file', name: '已发送.txt', size: 6, mime: 'text/plain', state: 'ready', sent: true };
  const message = { id: 'file-message', role: 'user', type: 'text', text: '曾发送的文件',
    timestamp: new Date().toISOString(), attachments: [file] };
  await page.route('**/api/ai-schedule/history?*', route =>
    route.fulfill({ json: { messages: [message], requests: [], nextBefore: null } }));
  const sessions: boolean[] = [];
  const downloads: string[] = [];
  page.on('download', download => downloads.push(download.suggestedFilename()));
  await page.route(base + '/api/orbit/attachments/' + file.id, async route => {
    sessions.push(route.request().headers().authorization === 'Bearer ' + first);
    if (sessions.length === 2) await page.evaluate(value => localStorage.setItem('aicalendar_token', value), next);
    await route.fulfill({ contentType: file.mime, body: 'sample' });
  });
  await page.goto(base + '/assistant');
  const button = page.getByRole('button', { name: '下载附件 已发送.txt' });
  const received = page.waitForEvent('download');
  await button.click();
  expect(await (await received).failure()).toBeNull();
  await button.click();
  await expect(page.locator('.orbit-file-card [role=alert]')).toHaveText('登录状态已变化。');
  expect(sessions).toEqual([true, true]);
  expect(downloads).toEqual([file.name]);
});

for (const again of [false, true]) {
  test('cancelled chat attachment retry stays cancelled after DELETE fails, explicit retry ' + again, async ({ context, page }) => {
    const token = await fixtureToken(context, 'preview-guards@example.invalid');
    await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
    const uploads: string[] = [], identities = new Set<string>();
    let release!: () => void;
    const paused = new Promise<void>(done => { release = done; });
    const path = '**/api/orbit/conversations/*/attachments';
    await page.route(path, async route => {
      const request = route.request();
      if (request.method() === 'GET') return route.fulfill({ json: { attachments: [] } });
      const { name, requestId } = request.postDataJSON();
      uploads.push(name);
      if (name === 'a.txt') identities.add(requestId);
      if (uploads.length === 1) return route.fulfill({ status: 503, json: { error: '合成上传失败' } });
      if (name === 'b.txt') await paused;
      const conversationId = new URL(request.url()).pathname.split('/').at(-2);
      return route.fulfill({ json: { attachment: {
        id: requestId, name, conversationId, mime: 'text/plain', size: 6, state: 'ready', sent: false,
      } } });
    });
    await page.route('**/api/orbit/attachments/*', route => {
      expect(route.request().method()).toBe('DELETE');
      expect(identities.has(new URL(route.request().url()).pathname.split('/').pop()!)).toBe(true);
      return route.fulfill({ status: 503, json: { error: '合成清理失败' } });
    });
    const loaded = page.waitForResponse(path);
    await page.goto(base + '/assistant');
    await loaded;
    const input = page.locator('.orbit-composer-content input[type=file][accept*=".docx"]');
    await expect(input).toHaveCount(1);
    await expect(input).toBeEnabled();
    const add = (...names: string[]) => input.setInputFiles(names.map(name =>
      ({ name, mimeType: 'text/plain', buffer: Buffer.from('sample') })));
    const row = page.locator('.orbit-draft-file').filter({ hasText: 'a.txt' });
    const retry = row.getByRole('button', { name: '重试' });
    try {
      await add('a.txt', 'b.txt');
      await expect.poll(() => uploads).toEqual(['a.txt', 'b.txt']);
      await retry.click();
      await row.getByRole('button', { name: '移除附件 a.txt' }).click();
      await expect(page.getByText('合成清理失败')).toBeVisible();
      if (again) await retry.click();
      // Completion of the next queued file establishes that all previous tasks settled.
      await add('c.txt');
    } finally { release(); }
    await expect(page.locator('.orbit-draft-file').filter({ hasText: 'c.txt' })).toContainText('待发送');
    expect(uploads).toEqual(again ? ['a.txt', 'b.txt', 'a.txt', 'c.txt'] : ['a.txt', 'b.txt', 'c.txt']);
    expect(identities.size).toBe(1);
    if (again) await expect(row).toContainText('待发送');
    else await expect(retry).toBeEnabled();
  });
}

for (const scenario of ['switch during save', 'switch before send', 'invalid receipt', 'temporary error'] as const) {
  test('model preference and draft ownership: ' + scenario, async ({ context, page }) => {
    const first = await fixtureToken(context, 'preview-guards@example.invalid');
    const second = await fixtureToken(context, 'preview-settings@example.invalid');
    await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), first);
    const changeAccount = () => page.evaluate(value => localStorage.setItem('aicalendar_token', value), second);
    const target = { connectionId: 'workbuddy', modelId: 'one' };
    let saving = false, writes = 0, submissions = 0;
    await page.route(base + '/api/orbit/ai-connections', route => route.fulfill({ json: { connections: [{
      id: 'workbuddy', providerType: 'workbuddy', name: 'WorkBuddy', baseUrl: '', builtin: true,
      enabled: true, connected: true, configuredModels: [], defaultModel: '', modelCount: 2,
    }] } }));
    await page.route(base + '/api/models', route => route.fulfill({ json: { models: [
      { id: 'one', name: '模型一' }, { id: 'two', name: '模型二' },
    ] } }));
    await page.route(base + '/api/orbit/ai-routing', async route => {
      if (route.request().method() === 'GET') {
        if (saving && scenario === 'switch during save') await changeAccount();
        return route.fulfill({ json: { default: target, overrides: {}, configured: true, revision: 'before' } });
      }
      writes++;
      return scenario === 'temporary error' ? route.fulfill({ status: 503, json: { error: '保存服务不可用' } })
        : route.fulfill({ json: {} });
    });
    await page.route(base + '/api/orbit/requests', route => {
      if (route.request().method() !== 'POST') return route.continue();
      submissions++;
      return route.fulfill({ status: 403, json: { error: '合成发送拦截' } });
    });
    await page.goto(base + '/assistant');
    const composer = page.getByRole('textbox', { name: 'AI 助手输入框' });
    const send = page.getByRole('button', { name: '发送', exact: true });
    await composer.fill('尚未发送的草稿');
    await expect(send).toBeEnabled();
    if (scenario === 'switch before send') {
      await changeAccount();
      await send.click();
      const alert = page.getByRole('alert').filter({ has: page.getByRole('button', { name: '关闭提示' }) });
      await expect(alert).toBeVisible();
      await expect(alert).toHaveText('登录状态已变化。×');
      expect(writes).toBe(0);
    } else {
      await page.getByRole('button', { name: /^切换模型 · 模型一/ }).click();
      const picker = page.getByRole('dialog', { name: '切换模型' });
      saving = true;
      await picker.getByRole('button', { name: '模型二', exact: true }).click();
      if (scenario === 'switch during save') {
        await expect(picker.getByRole('alert')).toHaveText('登录状态已变化。');
        await expect(picker.getByRole('button', { name: '重试保存偏好' })).toHaveCount(0);
        await expect(send).toBeDisabled();
        expect(writes).toBe(0);
      } else {
        await expect(picker.getByRole('alert')).toContainText('本次选择仍可使用');
        await expect(picker.getByRole('button', { name: '重试保存偏好' })).toBeEnabled();
        await expect(send).toBeEnabled();
        expect(writes).toBe(1);
      }
    }
    await expect(composer).toHaveValue('尚未发送的草稿');
    expect(submissions).toBe(0);
    expect(await page.evaluate(() => !!localStorage.getItem('aicalendar_token'))).toBe(true);
  });
}

test('provider lookup failure stays distinct from an unconfigured account',async({context,page})=>{
  const token=await fixtureToken(context,'preview-guards@example.invalid');await context.addInitScript(token=>localStorage.setItem('aicalendar_token',token),token);
  await page.route('**/api/orbit/ai-connections',route=>route.fulfill({status:503,json:{error:'连接状态读取失败，请重试。'}}));
  await page.goto(base+'/assistant');
  await expect(page.getByText('连接状态读取失败，请重试。')).toHaveCount(0);
  await page.getByRole('button',{name:'切换模型 · 选择模型'}).click();
  await expect(page.getByRole('dialog',{name:'切换模型'}).getByRole('alert')).toHaveText('连接状态读取失败，请重试。');
  await expect(page.getByRole('button',{name:'刷新模型目录'})).toBeEnabled();
  await expect(page.locator('#orbit-ai-connection-hint')).toHaveCount(0);
});

for (const theme of ['light', 'dark']) test(`model popover stays anchored in a narrow composer ${theme}`, async ({ context, page }) => {
  const token = await fixtureToken(context, 'preview-guards@example.invalid');
  await context.addInitScript(({ token, theme }) => {
    localStorage.setItem('aicalendar_token', token);
    localStorage.setItem('theme', theme);
  }, { token, theme });
  await page.setViewportSize({ width: 360, height: 800 });
  await page.emulateMedia({ reducedMotion: theme === 'dark' ? 'reduce' : 'no-preference' });
  await page.goto(base + '/assistant');
  const composer = page.getByRole('textbox', { name: 'AI 助手输入框' });
  const trigger = page.getByRole('button', { name: /^切换模型 ·/ });
  const picker = page.getByRole('dialog', { name: '切换模型', exact: true });
  const footer = picker.getByRole('link', { name: '管理 API 连接与费用' });
  await composer.fill('打开模型列表后保留草稿。');
  await trigger.focus();
  await page.keyboard.press('Enter');
  await expect(picker).toBeVisible();
  await expect(picker).not.toHaveAttribute('aria-modal', 'true');
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');

  // Shrink the viewport while the picker is open, as the Android WebView does for the IME.
  await page.setViewportSize({ width: 360, height: 420 });
  await expect.poll(async () => {
    const [menu, anchor, link] = await Promise.all([picker.boundingBox(), trigger.boundingBox(), footer.boundingBox()]);
    return !!(menu && anchor && link && menu.x >= 0 && menu.x + menu.width <= 360 &&
      menu.y >= 0 && menu.y + menu.height <= anchor.y && link.y + link.height <= 420);
  }).toBe(true);
  await checkVisual(page, `ai-model-popover-360-short-${theme}.png`, false, false);

  await page.keyboard.press('Escape');
  await expect(picker).toBeHidden();
  await expect(trigger).toBeFocused();
  await trigger.click();
  expect(await page.evaluate(() => window.__orbitHandleBack?.('system'))).toBe('handled');
  await expect(picker).toBeHidden();
  await trigger.click();
  await composer.click();
  await expect(picker).toBeHidden();
  await expect(composer).toBeFocused();
  await expect(composer).toHaveValue('打开模型列表后保留草稿。');
});

for(const [width,height] of [[390,844],[430,932],[768,1024],[1440,900]])for(const theme of ['light','dark'])test(`AI chat recovery ${width} ${theme}: compact states, selection, one error and idempotent continuation`,async({context,page})=>{
  test.setTimeout(60000);
  const token=await fixtureToken(context,'preview-guards@example.invalid');
  await context.addInitScript(({token,theme})=>{localStorage.setItem('aicalendar_token',token);localStorage.setItem('theme',theme);},{token,theme});
  await page.setViewportSize({width,height});
  const now=new Date('2026-10-22T15:10:00Z');
  await page.clock.install({time:now});await page.clock.pauseAt(now);
  let state='running',continued=false,cancelCalls=0,continueCalls=0,release!:()=>void;
  let history:any[]=[{id:'user-synthetic',role:'user',type:'text',text:'合成问题可以选择复制',timestamp:now.toISOString()}];
  const errorInfo={code:'MODEL_OUTPUT',message:'模型未返回完整有效的回答，请重试。',stage:'validation',retryable:true,requestId:'request-synthetic'};
  const row=()=>({id:'request-synthetic',userMessageId:'user-synthetic',state,text:'合成问题可以选择复制',createdAt:new Date(now.getTime()-3600000).toISOString(),startedAt:new Date(now.getTime()-12000).toISOString(),attempt:1,...(state==='failed'?{error:'RAW_ERROR_MUST_NOT_RENDER',errorInfo}:{}),...(state==='partial'?{errorInfo:{...errorInfo,code:'BUDGET'},canContinue:!continued,partialReply:'已确认部分资料，下一步仍需查询。',evidence:[{tool:'read_url',args:{url:'https://example.org/'},data:'合成资料，仅作为引用。'}]}:{})});
  const rows=()=>[row(),...(continued?[{id:'continuation-synthetic',state:'completed',responseMessageId:'answer-synthetic',text:'',createdAt:now.toISOString()}]:[])];
  await page.route('**/api/orbit/requests?*',route=>route.fulfill({json:{requests:rows()}}));
  await page.route('**/api/ai-schedule/history?*',route=>route.fulfill({json:{messages:history,requests:rows(),start:null,nextBefore:null}}));
  await page.route('**/api/orbit/requests/*/events',route=>route.fulfill({contentType:'text/event-stream',body:': heartbeat\n\n'}));
  await page.route('**/api/orbit/requests/request-synthetic/cancel',async route=>{cancelCalls++;state='cancelled';await route.fulfill({json:{request:row()}});});
  await page.route('**/api/orbit/requests/request-synthetic/continue',async route=>{continueCalls++;expect(route.request().postDataJSON().requestId).toMatch(/^[a-f0-9-]{36}$/);await new Promise<void>(r=>release=r);continued=true;history=[history[0],{id:'answer-synthetic',role:'assistant',type:'text',text:'继续查询后的完整回答。',timestamp:now.toISOString()}];await route.fulfill({status:202,json:{request:{id:'continuation-synthetic',state:'queued'}}});});
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  await page.goto(base+'/assistant');
  const send = page.getByRole('button',{name:'发送',exact:true});
  await expect(send).toHaveText('');
  await expect(send).toBeDisabled();
  const sendBox = await send.boundingBox(); expect(sendBox!.width).toBeGreaterThanOrEqual(44); expect(sendBox!.height).toBeGreaterThanOrEqual(44);
  const card=page.locator('[data-request-id="request-synthetic"]');
  const stop=card.getByRole('button',{name:'停止生成',exact:true});await expect(stop).toBeVisible();
  await expect(card).not.toContainText('合成问题可以选择复制');await expect(card.locator('.orbit-request-elapsed')).toHaveText('12 秒');
  const box=await stop.boundingBox();expect(box!.width).toBeGreaterThanOrEqual(44);expect(box!.height).toBeGreaterThanOrEqual(44);
  await stop.focus();await expect(stop).toBeFocused();await page.clock.runFor(500);await expect(page.getByRole('tooltip',{name:'停止生成',exact:true})).toBeVisible();
  await page.getByLabel('AI 助手输入框',{exact:true}).focus();
  const user=page.locator('.orbit-user-message .orbit-message-body');
  await user.scrollIntoViewIfNeeded();const userBox=await user.boundingBox();
  await page.mouse.move(userBox!.x+1,userBox!.y+userBox!.height/2);await page.mouse.down();await page.mouse.move(userBox!.x+userBox!.width-1,userBox!.y+userBox!.height/2,{steps:12});await page.mouse.up();
  const dragged=await page.evaluate(()=>getSelection()?.toString());expect(dragged!.length).toBeGreaterThan(3);
  await page.keyboard.press('Shift+ArrowLeft');const keyboardSelected=await page.evaluate(()=>getSelection()?.toString());expect(keyboardSelected).not.toBe(dragged);expect(keyboardSelected!.length).toBeGreaterThan(2);
  await page.keyboard.press('ControlOrMeta+c');const composer=page.getByLabel('AI 助手输入框',{exact:true});await composer.focus();await page.keyboard.press('ControlOrMeta+v');await expect(composer).toHaveValue(keyboardSelected!);await composer.fill('');
  const selection=await user.evaluate(element=>{
    const range=document.createRange();range.selectNodeContents(element);const selection=window.getSelection()!;selection.removeAllRanges();selection.addRange(range);
    return {text:selection.toString(),background:getComputedStyle(element,'::selection').backgroundColor,bubble:getComputedStyle(element.parentElement!).backgroundColor,color:getComputedStyle(element,'::selection').color,userSelect:getComputedStyle(element).userSelect};
  });
  expect(selection.text).toBe('合成问题可以选择复制');expect(selection.background).not.toBe(selection.bubble);expect(selection.userSelect).toBe('text');
  await checkVisual(page,`ai-chat-selected-${width}-${theme}.png`,false,false);
  await page.evaluate(()=>getSelection()?.removeAllRanges());
  await stop.click();expect(cancelCalls).toBe(1);await expect(card).toContainText('已停止');await expect(card.getByRole('alert')).toHaveCount(0);
  state='failed';history=[history[0],{id:'old-error',role:'assistant',type:'error',text:'DUPLICATE_ERROR_MUST_NOT_RENDER',timestamp:now.toISOString(),orbitMeta:{requestId:'request-synthetic'}}];
  await page.clock.runFor(2100);await expect(card).toContainText(errorInfo.message);await expect(page.getByText('DUPLICATE_ERROR_MUST_NOT_RENDER')).toHaveCount(0);await expect(page.getByText('RAW_ERROR_MUST_NOT_RENDER')).toHaveCount(0);await expect(page.getByRole('alert')).toHaveCount(1);
  await card.getByText('处理详情',{exact:false}).click();await expect(card).toContainText('request-synthetic');
  await checkVisual(page,`ai-chat-failed-${width}-${theme}.png`,false,false);
  state='partial';history=[history[0]];await page.clock.runFor(2100);const resume=card.getByRole('button',{name:'继续查询',exact:true});await expect(resume).toBeVisible();await resume.click();await expect.poll(()=>continueCalls).toBe(1);await expect(card.getByRole('button',{name:'正在继续…',exact:true})).toBeDisabled();release();
  await expect(page.getByText('继续查询后的完整回答。',{exact:true})).toBeVisible();await expect(page.locator('.orbit-user-message')).toHaveCount(1);await expect(page.locator('[data-request-id="continuation-synthetic"]')).toHaveCount(0);
  const answer=page.locator('.orbit-message .orbit-message-body').last();
  await answer.evaluate(element=>{const range=document.createRange();range.selectNodeContents(element);getSelection()?.removeAllRanges();getSelection()?.addRange(range);});expect(await page.evaluate(()=>getSelection()?.toString())).toBe('继续查询后的完整回答。');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);expect(errors).toEqual([]);
});

test('personal key paste preserves ASCII through the password component and save request',async({context,page})=>{
  const token=await fixtureToken(context,'preview-guards@example.invalid');await context.addInitScript(token=>localStorage.setItem('aicalendar_token',token),token);
  let saved:string|undefined;
  await page.route('**/api/user-api-key',async route=>{if(route.request().method()==='POST'){saved=route.request().postDataJSON().apiKey;return route.fulfill({json:{success:true}});}return route.fulfill({json:{hasKey:false,baseUrl:''}});});
  await page.route('**/api/check-login',route=>route.fulfill({json:{isLoggedIn:false,hasApiKey:false}}));
  let probes=0;await page.route('**/api/verify-api-key',route=>{probes++;return route.fulfill({json:{valid:true,verification:'generation',authenticationVerified:true,model:'synthetic-model'}});});
  await page.goto(base+'/settings/ai'); await page.getByRole('button', { name: /^WorkBuddy/ }).click();
  await expect(page.getByRole('button', { name: '日程 AI 模型', exact:true })).toBeEnabled();
  await page.getByRole('button',{name:'配置 API Key',exact:true}).click();
  const key=page.getByLabel('API Key（必填）',{exact:true}),marker='ck_synthetic-only.not-a-real-key';
  await context.grantPermissions(['clipboard-read','clipboard-write']);await page.evaluate(text=>navigator.clipboard.writeText(text),marker);
  await key.focus();await page.keyboard.press('ControlOrMeta+v');await expect(key).toHaveValue(marker);
  await page.getByRole('button',{name:'保存 API Key',exact:true}).click();await expect.poll(()=>saved).toBe(marker);
  await page.getByRole('button',{name:'配置 API Key',exact:true}).click();await expect(key).toHaveValue('');await expect(key).toHaveAttribute('placeholder','输入 API Key');
  await key.fill('合成中文占位文字');await expect(key).toHaveAttribute('aria-invalid','true');
  await expect(key).toHaveAccessibleDescription(/粘贴内容包含中文/);
  await expect(page.getByRole('alert')).toHaveText(/粘贴内容包含中文/);
  await expect(page.getByRole('button',{name:'保存 API Key',exact:true})).toBeDisabled();expect(saved).toBe(marker);
  await page.getByRole('button',{name:'取消',exact:true}).click();await page.getByRole('button',{name:'测试连接',exact:true}).click();await expect.poll(()=>probes).toBe(1);await expect(page.getByText('WorkBuddy 对话连接验证通过，模型：synthetic-model',{exact:true})).toBeVisible();
});

test('structured reminder keeps one title and separates execution and trigger times', async ({ context, page }) => {
  const token = await fixtureToken(context, 'preview-chat-experience@example.invalid');
  await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(base + '/assistant');
  const notification = page.locator('.orbit-message.is-notification');
  await expect(notification.getByText('做融资平台', { exact: true })).toHaveCount(1);
  await expect(notification.getByText('独立新增的周一安排。', { exact: true })).toHaveCount(1);
  await expect(notification.getByRole('button', { name: '打开日程详情：做融资平台' })).toContainText('12:00');
  await expect(notification.getByText('提醒时间', { exact: false })).toBeVisible();
  await expect(notification.locator('time[datetime="2026-11-09T03:45:00.000Z"]')).toBeVisible();
  await expect(notification.getByText('温馨提示：请先确认资料清单和负责人。')).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: '融资平台推进计划' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: '这一周要交付什么' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 3, name: '验收口径' })).toBeVisible();
  await expect(page.getByRole('region', { name: '消息表格' })).toBeVisible();
  await expect(page.getByRole('button', { name: '复制代码' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
});

test('paste and drop images, retry one upload, send explicitly, and drop on the correct notes', async ({ context, page }) => {
  // An interrupted attempt may leave uploads in its server-side draft.
  const token = await fixtureToken(context, test.info().retry
    ? 'preview-chat-retry@example.invalid' : 'preview-chat-experience@example.invalid');
  const auth = { Authorization: 'Bearer ' + token };
  await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route('**/api/orbit/ai-connections', async route => {
    const response = await route.fetch();
    const data = await response.json();
    await route.fulfill({ response, json: { ...data, connections: data.connections.map((item: { id: string }) =>
      item.id === 'workbuddy' ? { ...item, connected: true } : item) } });
  });
  await page.route('**/api/orbit/ai-routing', route => route.fulfill({ json: {
    default: { connectionId: 'workbuddy', modelId: 'glm-5.1' }, overrides: {}, configured: true,
  } }));
  await page.route('**/api/models', route => route.fulfill({ json: { models: [{ modelId: 'glm-5.1', displayName: '合成测试模型' }] } }));
  const createNote = async (content: string) => {
    const response = await context.request.post(base + '/api/note-items', { headers: auth, data: { content } });
    expect(response.status()).toBe(201);
    return (await response.json()).items[0].id as string;
  };
  const readingId = await createNote('阅读态原始记事');
  const editingId = await createNote('编辑态原始记事');
  const image = (await (await context.request.get(base + '/orbit-logo.png')).body()).toString('base64');
  const uploadNames: string[] = [];
  const inFlight = new Set<import('@playwright/test').Request>();
  let peakUploads = 0;
  page.on('request', request => {
    if (request.method() !== 'POST' || !request.url().endsWith('/attachments')) return;
    uploadNames.push(request.postDataJSON().name);
    inFlight.add(request);
    peakUploads = Math.max(peakUploads, inFlight.size);
  });
  page.on('response', response => inFlight.delete(response.request()));
  let failOnce = true;
  await page.route('**/api/orbit/conversations/*/attachments', async route => {
    if (route.request().method() === 'POST' && route.request().postDataJSON().name === '重试.png' && failOnce) {
      failOnce = false;
      await route.fulfill({ status: 503, json: { error: '网络暂时不可用' } });
    } else await route.continue();
  });
  await page.goto(base + '/assistant');
  const composer = page.getByRole('textbox', { name: 'AI 助手输入框' });
  const send = page.getByRole('button', { name: '发送', exact: true });
  await expect(composer).toBeEnabled();
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.evaluate(() => navigator.clipboard.writeText('这段普通文字保留'));
  await composer.focus();
  await page.keyboard.press('ControlOrMeta+v');
  await expect(composer).toHaveValue('这段普通文字保留');
  await expect(send).toBeEnabled();
  await composer.evaluate((element, base64) => {
    const data = new DataTransfer();
    data.items.add(new File([Uint8Array.from(atob(base64), char => char.charCodeAt(0))], '粘贴.png', { type: 'image/png' }));
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, image);
  const drop = async (target: import('@playwright/test').Locator, names: string[], mime = 'image/png') => {
    const payload = await page.evaluateHandle(({ image, names, mime }) => {
      const data = new DataTransfer();
      for (const name of names) data.items.add(new File([Uint8Array.from(atob(image), char => char.charCodeAt(0))], name, { type: mime }));
      return data;
    }, { image, names, mime });
    await target.dispatchEvent('dragenter', { dataTransfer: payload });
    await expect(target).toHaveAttribute('data-dragging', 'true');
    await target.dispatchEvent('drop', { dataTransfer: payload });
    await payload.dispose();
  };
  await expect(page.locator('.orbit-draft-file img')).toHaveCount(1);
  await drop(page.locator('.orbit-composer-drop'), ['重试.png', '移除.png']);
  await expect(page.getByText('网络暂时不可用')).toBeVisible();
  await expect(send).toBeDisabled();
  await page.getByRole('button', { name: '重试', exact: true }).click();
  await expect(page.locator('.orbit-draft-file').getByText('待发送')).toHaveCount(3);
  expect(peakUploads).toBe(1);
  expect(uploadNames).toEqual(['粘贴.png', '重试.png', '移除.png', '重试.png']);
  let releaseRemoval!: () => void;
  const removalGate = new Promise<void>(resolve => { releaseRemoval = resolve; });
  await page.route('**/api/orbit/attachments/*', async route => {
    if (route.request().method() === 'DELETE') await removalGate;
    await route.continue();
  });
  try {
    await page.getByRole('button', { name: '移除附件 移除.png' }).click();
    await expect(send).toBeDisabled();
    await expect(page.getByText('移除中…', { exact: true })).toBeVisible();
  } finally { releaseRemoval(); }
  await expect(page.getByRole('button', { name: '移除附件 移除.png' })).toHaveCount(0);
  await expect(page.locator('.orbit-draft-file img')).toHaveCount(2);
  await expect(composer).toHaveValue('这段普通文字保留');
  await expect(page.locator('.orbit-user-message').getByText('这段普通文字保留', { exact: true })).toHaveCount(0);
  await send.click();
  await expect(page.getByRole('button', { name: '下载附件 粘贴.png' })).toBeVisible();
  await expect(page.getByRole('button', { name: '下载附件 重试.png' })).toBeVisible();

  const reading = page.locator('#orbit-note-' + readingId);
  const editing = page.locator('#orbit-note-' + editingId);
  await drop(reading, ['阅读图片.png']);
  await expect(reading.getByRole('button', { name: /查看图片.*阅读图片/ })).toBeEnabled();
  await expect(reading.getByRole('textbox')).toHaveCount(0);
  await expect(editing.getByRole('button', { name: /查看图片/ })).toHaveCount(0);
  expect(await editing.locator('.note-board-content-button').evaluate(el => getComputedStyle(el).fontSize)).toBe('12px');
  await editing.getByRole('button', { name: /^编辑记事/ }).click();
  const editor = editing.getByRole('textbox', { name: '编辑记事正文' });
  await expect(editing.locator('.note-board-row-toolbar button')).toHaveCount(2);
  expect(await editor.evaluate(el => getComputedStyle(el).fontSize)).toBe('12px');
  await editor.fill('插图前插图后');
  const location = await editor.evaluate(el => {
    const text = el.querySelector('p')!.firstChild!;
    const range = document.createRange();
    range.setStart(text, 3);
    range.collapse(true);
    const { left, top, height } = range.getBoundingClientRect();
    return { clientX: left, clientY: top + height / 2 };
  });
  const payload = await page.evaluateHandle(image => {
    const data = new DataTransfer();
    data.items.add(new File([Uint8Array.from(atob(image), char => char.charCodeAt(0))], '编辑图片.png', { type: 'image/png' }));
    return data;
  }, image);
  await editor.dispatchEvent('dragover', { ...location, dataTransfer: payload });
  await expect(editing.locator('.note-editor-drop-caret')).toBeVisible();
  await editor.dispatchEvent('drop', { ...location, dataTransfer: payload });
  await payload.dispose();
  await expect(editor.getByRole('img', { name: '编辑图片.png' })).toBeVisible();
  await expect(editor.locator('p').nth(0)).toHaveText('插图前');
  await expect(editor.locator('p').nth(1)).toHaveText('插图后');
  await page.keyboard.insertText('继续写');
  await expect(editor.locator('p').nth(1)).toHaveText('继续写插图后');
  const noteUrl = base + '/api/note-items/' + editingId;
  let failSave = true;
  await page.route(noteUrl, route => {
    if (route.request().method() === 'PATCH' && failSave) {
      failSave = false;
      return route.fulfill({ status: 503, json: { error: '合成记事保存失败' } });
    }
    return route.continue();
  });
  const save = editing.getByRole('button', { name: /^保存记事/ });
  await save.click();
  await expect(editing.getByRole('alert')).toHaveText('保存结果待核对（合成记事保存失败）');
  await expect(editor.getByRole('img', { name: '编辑图片.png' })).toBeVisible();
  const prior = (await (await context.request.get(base + '/api/note-items', { headers: auth })).json()).items.find((item: { id: string }) => item.id === editingId);
  expect(prior.content).toBe('编辑态原始记事');
  expect(prior.images).toEqual([]);
  await save.click();
  await expect(editing.locator('.note-board-content-button').getByRole('img', { name: '编辑图片.png' })).toBeVisible();
  await drop(reading, ['非法.txt'], 'text/plain');
  await expect(reading.getByRole('alert')).toContainText('JPEG、PNG 或 WebP');
  await page.reload();
  await expect(reading.getByRole('button', { name: /查看图片.*阅读图片/ })).toBeEnabled();
  await expect(editing.getByRole('button', { name: /查看图片.*编辑图片/ })).toBeEnabled();
  await expect(editing.locator('.note-board-text-part').first()).toHaveText('插图前');
  await expect(editing.locator('.note-board-text-part').last()).toHaveText('继续写插图后');
  const copyNote = editing.getByRole('button', { name: /^复制记事/ });
  await expect(copyNote).toHaveAttribute('title', '复制正文');
  await copyNote.click();
  // The image is fetched asynchronously. Read only after this note's write resolves.
  await expect(copyNote).toHaveAttribute('title', '已复制');
  await expect.poll(() => page.evaluate(async () => {
    const items = await navigator.clipboard.read();
    const html = items.find(item => item.types.includes('text/html'));
    if (!html) return [];
    const body = new DOMParser().parseFromString(await (await html.getType('text/html')).text(), 'text/html');
    return Array.from(body.querySelectorAll('p')).map(p => p.querySelector('img')?.alt || p.textContent);
  })).toEqual(['插图前', '编辑图片.png', '继续写插图后']);
  await expect(page.getByRole('button', { name: '下载附件 粘贴.png' })).toBeVisible();
});

for (const width of [390, 1440]) for (const theme of ['light', 'dark']) {
  test(`remember note line breaks and cancel edits ${width} ${theme}`, async ({ context, page }) => {
    const token = await fixtureToken(context, 'preview-chat-experience@example.invalid');
    const auth = { Authorization: 'Bearer ' + token };
    await context.addInitScript(({ token, theme }) => {
      localStorage.setItem('aicalendar_token', token);
      localStorage.setItem('theme', theme);
    }, { token, theme });
    await page.setViewportSize({ width, height: 900 });
    await page.goto(base + '/assistant');
    await page.getByRole('button', { name: '记事', exact: true }).click();
    const checkbox = page.getByRole('checkbox', { name: '整段保存' });
    await expect(checkbox).not.toBeChecked();
    const compose = page.getByRole('textbox', { name: '记事输入框' });
    const content = `整段保存 ${width} ${theme}\n\n第二行`;
    const saveNote = async () => {
      const sent = page.waitForResponse(response => response.url().endsWith('/api/note-items') && response.request().method() === 'POST');
      await compose.fill(content);
      await page.getByRole('button', { name: '保存记事', exact: true }).click();
      const response = await sent;
      expect(response.status()).toBe(201);
      return (await response.json()).items;
    };
    expect((await saveNote()).map((item: { content: string }) => item.content)).toEqual(content.split('\n').filter(Boolean));
    await checkbox.check();
    const [item] = await saveNote();
    expect(item.content).toBe(content);
    const toggle = page.getByRole('button', { name: '打开 AI 记事板', exact: true });
    if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
    const row = page.locator('#orbit-note-' + item.id);
    const readingFont = await row.locator('.note-board-content-button').evaluate(el => {
      const style = getComputedStyle(el);
      return [style.fontSize, style.fontFamily, style.lineHeight];
    });
    const edit = row.getByRole('button', { name: /^编辑记事/ });
    await edit.click();
    const editor = row.getByRole('textbox', { name: '编辑记事正文' });
    expect(readingFont[0]).toBe(width < 768 ? '14px' : '12px');
    expect(await editor.evaluate(el => {
      const style = getComputedStyle(el);
      return [style.fontSize, style.fontFamily, style.lineHeight];
    })).toEqual(readingFont);
    await expect(row.locator('.note-board-row-toolbar button')).toHaveCount(2);
    const bytes = await (await context.request.get(base + '/orbit-logo.png')).body();
    const file = { name: '取消图片.png', mimeType: 'image/png', buffer: bytes };
    await page.route('**/api/note-items/images', route => route.fulfill({ status: 503, json: { error: '合成上传失败' } }));
    const picker = row.locator('input[type=file]');
    await picker.setInputFiles(file);
    await expect(row.getByRole('alert')).toHaveText('合成上传失败');
    await row.getByRole('alert').scrollIntoViewIfNeeded();
    await diagnosticScreenshot(page, { path: test.info().outputPath('inline-row-' + width + '-' + theme + '.png'), animations: 'disabled' });
    await checkAlert(row.getByRole('alert'), 'ai-chat ' + width + ' ' + theme);
    await page.unroute('**/api/note-items/images');
    await editor.fill('尚未保存的修改');
    const uploaded = page.waitForResponse(response => response.url().endsWith('/api/note-items/images') && response.request().method() === 'POST');
    await picker.setInputFiles(file);
    const image = (await (await uploaded).json()).image;
    await expect(editor.getByRole('img', { name: file.name })).toBeVisible();
    const cleanup = page.waitForResponse(response => response.url().endsWith('/api/note-items/images/' + image.id) && response.request().method() === 'DELETE');
    if (theme === 'dark') await editor.press('Escape');
    else await row.getByRole('button', { name: /^取消编辑记事/ }).click();
    expect((await cleanup).status()).toBe(200);
    await expect(edit).toBeFocused();
    await expect(row.locator('.note-board-content-button')).toHaveText(content);
    const response = await context.request.get(base + '/api/note-items/images/' + image.id, { headers: auth });
    expect(response.status()).toBe(404);
  });
}

test.describe('mobile composer controls', () => {
  test.use({ hasTouch: true });

  test('switching mode with the keyboard open keeps the draft and toolbar in place', async ({ page, context }) => {
    const token = await fixtureToken(context, 'preview-guards@example.invalid');
    await context.addInitScript(value => localStorage.setItem('aicalendar_token', value), token);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(base + '/assistant');
    const command = page.getByRole('textbox', { name: 'AI 助手输入框' });
    const note = page.getByRole('textbox', { name: '记事输入框' });
    const dock = page.locator('.orbit-dock-area');
    const modes = page.getByRole('group', { name: '发送方式' });
    const draft = '切换发送方式不应发出这段文字';
    await command.fill(draft);
    await page.evaluate(() => document.documentElement.style.setProperty('--orbit-vv-height', '460px'));
    await expect(dock).toBeHidden();
    expect(await command.evaluate(node => node.getBoundingClientRect().bottom)).toBeLessThanOrEqual(460);
    await modes.getByRole('button', { name: '记事', exact: true }).tap();
    await expect(note).toBeFocused();
    await expect(note).toHaveValue(draft);
    const whole = page.getByRole('checkbox', { name: '整段保存' });
    await whole.tap();
    await expect(whole).toBeChecked();
    await expect(note).toBeFocused();
    expect(await note.evaluate(node => node.getBoundingClientRect().bottom)).toBeLessThanOrEqual(460);
    await expect(dock).toBeHidden();
    await modes.getByRole('button', { name: '指令', exact: true }).tap();
    await expect(command).toBeFocused();
    await expect(command).toHaveValue(draft);
    await page.evaluate(() => document.documentElement.style.removeProperty('--orbit-vv-height'));
    await command.blur();
    await expect(dock).toBeVisible();
    const switchMode = modes.getByRole('button', { name: '记事', exact: true });
    await switchMode.press('Enter');
    await expect(switchMode).toBeFocused();
    await expect(note).toHaveValue(draft);
  });
});

for (const [width, height] of [[390, 844], [430, 932], [768, 1024], [1440, 900]]) {
  for (const theme of ['light', 'dark']) {
    test(`Phase 3A AI empty state and right-side note board ${width}×${height} ${theme}`, async ({ context, page }) => {
      const token = await fixtureToken(context, 'preview-guards@example.invalid');
      await context.addInitScript(({ token, theme }) => {
        localStorage.setItem('aicalendar_token', token);
        localStorage.setItem('theme', theme);
      }, { token, theme });
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.route('**/api/ai-schedule/history?*', route => route.fulfill({ json: { messages: [], requests: [], nextBefore: null } }));
      let sent = 0;
      page.on('request', request => {
        if (request.method() === 'POST' && request.url().endsWith('/api/orbit/requests')) sent++;
      });
      await page.goto(base + '/assistant');
      const toggle = page.getByRole('button', { name: '打开 AI 记事板', exact: true });
      const panel = page.locator('.note-board-drawer');
      if (width > 1100) await toggle.click();
      await expect(panel).toHaveCount(0);
      const empty = page.getByRole('region', { name: '你好，我是 Orbit' });
      await expect(empty.getByRole('button')).toHaveCount(4);
      const logo = empty.locator('.orbit-chat-empty-mark');
      expect(await logo.evaluate(node => getComputedStyle(node, '::before').animationName)).toBe('none');
      const composer = page.getByRole('textbox', { name: 'AI 助手输入框' });
      await expect(empty.getByRole('button', { name: /安排日程/ })).toBeEnabled();
      if (width >= 768) {
        const surface = (selector: string) => page.locator(selector).evaluate(el => getComputedStyle(el).backgroundColor);
        expect(await surface('.orbit-dock-area')).toBe(await surface('.ai-assistant-page'));
        expect(await surface('.orbit-dock')).toBe(await surface('.ai-assistant-page'));
      }
      await checkVisual(page, `phase3a-ai-empty-${width}-${theme}.png`, false, false);
      const pick = (name: string) => empty.getByRole('button', { name: new RegExp(name) }).click();
      const refs = page.getByRole('button', { name: /移除引用：(打卡|日程)/ });
      await pick('梳理今天');
      await expect(composer).toBeFocused();
      await expect(composer).toHaveValue(/今天的安排和打卡.*「日程」和「打卡」/);
      await expect(refs).toHaveCount(2);
      await pick('安排日程');
      await expect(composer).toBeFocused();
      await expect(composer).toHaveValue(/^帮我安排明天下午的项目讨论，留出 30 分钟准备。$/);
      await expect(refs).toHaveCount(0);
      await pick('随手记一笔');
      const note = page.getByRole('textbox', { name: '记事输入框' });
      await expect(note).toBeFocused();
      await expect(note).toHaveValue('');
      await expect(page.getByRole('button', { name: '保存记事' })).toBeDisabled();
      await note.fill('私人草稿');
      let uploads = 0;
      await page.route('**/api/orbit/conversations/*/attachments', async route => {
        const request = route.request();
        if (request.method() !== 'POST') return route.continue();
        uploads++;
        const { requestId, name, mime, base64 } = request.postDataJSON();
        const conversationId = new URL(request.url()).pathname.split('/').at(-2);
        expect(conversationId).toBeTruthy();
        expect(requestId).toBeTruthy();
        expect(name).toBe('test.txt');
        expect(mime).toBe('text/plain');
        expect(Buffer.from(base64, 'base64').toString()).toBe('test');
        return route.fulfill({ json: { attachment: {
          id: requestId, conversationId, name, mime, state: 'ready', size: 4, sent: false,
        } } });
      });
      const chooseFile = async () => {
        const chooser = page.waitForEvent('filechooser');
        await pick('读文件和图片');
        return chooser;
      };
      await (await chooseFile()).setFiles([]);
      await expect(note).toHaveValue('私人草稿');
      expect(uploads).toBe(0);
      await pick('安排日程');
      await expect(composer).toBeFocused();
      await expect(composer).toHaveValue('私人草稿');
      await composer.fill('');
      await (await chooseFile()).setFiles({ name: 'test.txt', mimeType: 'text/plain', buffer: Buffer.from('test') });
      await expect(composer).toBeFocused();
      await expect(composer).toHaveValue(/附件里的重点/);
      await expect(page.getByText('待发送', { exact: true })).toBeVisible();
      expect(uploads).toBe(1);
      await expect(refs).toHaveCount(0);
      await expect(page.getByRole('navigation', { name: '产品导航' })).toBeVisible({ visible: width >= 768 });
      expect(sent).toBe(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);

      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await toggle.click();
      const transform = () => panel.evaluate(node => new DOMMatrixReadOnly(getComputedStyle(node).transform).m41);
      await expect(panel).toHaveAttribute('data-phase', 'open');
      expect(await panel.evaluate(node => getComputedStyle(node).transitionDuration)).toBe('0.22s');
      await expect.poll(transform).toBe(0);
      await checkVisual(page, `phase3a-note-open-${width}-${theme}.png`, false, false);
      // Read the phase and easing on the same live node before React can unmount it.
      const exit = await panel.evaluateHandle(node => {
        const sample: { phase?: string; easing?: string; connected?: boolean } = {};
        node.addEventListener('transitionrun', event => {
          if (event.target !== node || (event as TransitionEvent).propertyName !== 'transform') return;
          sample.phase = node.getAttribute('data-phase') ?? '';
          sample.easing = getComputedStyle(node).transitionTimingFunction;
          sample.connected = node.isConnected;
        });
        return sample;
      });
      await panel.getByRole('button', { name: '关闭记事板' }).click();
      await expect(panel).toHaveCount(0);
      expect(await exit.jsonValue()).toEqual({ phase: 'closing', easing: 'cubic-bezier(0.4, 0, 1, 1)', connected: true });
      await exit.dispose();
      await expect(toggle).toBeFocused();
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await toggle.click();
      expect(await panel.evaluate(node => getComputedStyle(node).transitionDuration)).toBe('0s');
      await page.keyboard.press('Escape');
      await expect(panel).toHaveCount(0);
    });
  }
}
