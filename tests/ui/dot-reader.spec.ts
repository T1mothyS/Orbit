import { expect, test, type Page, type BrowserContext } from '@playwright/test';
import { fixtureToken } from './auth-fixture';

const app = 'http://127.0.0.1:4187';
const date = '2026-12-26', hash = 'b'.repeat(64);
const issueUrl = app+'/reports/'+date+'?edition='+hash;
const issue = {
  id:'edition',date,contentHash:hash,headline:'开源项目新进展',source:'cloud',deliveryStatus:'RECEIVED',
  dotUpdate:0,rich:true,emailStatus:'SENT',preparation:'ready',html:'',markdown:'',photoCount:25,
  hours:Array(24).fill(1),heroImageUrl:'/daily-report-media/'+'a'.repeat(64)+'.jpg',
  stories:Array.from({length:25},(_,i)=>({
    title:i?'合成消息 '+i:'开源项目新进展',summary:'公开消息的简要介绍。',why:'该项目的使用方法。',
    section:i<3?'lead':i<15?'brief':i<18?'focus':i<20?'deep':i<23?'watch':'extra',category:'科技',
    time:date+'T01:00:00Z',publisher:'合成来源',url:'https://example.org/news/'+i,
    image:{filename:i.toString(16).padStart(64,'0')+'.jpg',illustration:true,caption:'AI 专题插画'},
    paragraphs:['长文本测试'.repeat(80),'更多细节'],sources:[{publisher:'原始数据',url:'https://example.org/paper/'+i}],
  })),
  agenda:{events:[{title:'虚构见面会',time:'18:00',ended:false,location:'试验场 2',conflict:true},
    {title:'上午讨论',time:'08:00',ended:true}],tasks:[{id:'fixture-task',title:'签收样品',label:'今日',href:'/today'}],remaining:0},
  market:{quotes:[{symbol:'HSI',name:'恒生指数',unit:'点',provider:'收盘报道',source:'https://example.org/a',
    points:[1,2,3,4,5].map(i=>({date:'2026-12-2'+i,value:i*100,source:'https://example.org/day/'+i,corroboration:'https://example.org/check/'+i})),
    change:25,stale:false}],missing:['黄金']},personalAvailable:true,
};

async function mock(page:Page,context:BrowserContext) {
  const token=await fixtureToken(context,'preview@example.invalid');
  await context.addInitScript(t=>localStorage.setItem('aicalendar_token',t),token);
  const calls={private:0,writes:0,wrong:false,history:false,failMail:false};
  await page.route('**/api/daily-reports?*',route=>route.fulfill({json:{dot:true,reports:[issue,
    {...issue,id:'older',date:'2026-12-24',headline:'软件开发讨论',contentHash:'c'.repeat(64)}]}}));
  await page.route('**/api/daily-reports/'+date+'*',route=>{
    const url=new URL(route.request().url());
    if (url.searchParams.has('shadow') || url.searchParams.get('view')==='candidates') calls.wrong=true;
    return route.fulfill({json:{reports:[issue],report:{...issue,
      agenda:calls.history?undefined:{...issue.agenda,tasks:calls.writes?[]:issue.agenda.tasks}}}});
  });
  await page.route('**/api/daily-reports/'+date+'/personal?*',route=>{
    calls.private++;
    if (new URL(route.request().url()).searchParams.get('edition')!==hash) calls.wrong=true;
    return calls.failMail?route.fulfill({status:503,json:{error:'暂不可用'}}):
      route.fulfill({json:{weather:{state:'available',place:'杭州',description:'多云',low:6,high:13},
        inbox:{entries:[{sender:'合成测试员',subject:'样稿到达',action:'待确认'}],label:'9 封未读 · 检查 9 封 · 展示 1 封'}}});
  });
  await page.route('**/api/schedules/fixture-task/toggle',route=>{
    if (route.request().method()!=='POST' || route.request().postDataJSON().completed!==true) calls.wrong=true;
    calls.writes++;
    return route.fulfill({json:{schedule:{is_completed:true}}});
  });
  // The legacy response lacks an id. A follow-up GET must stay synthetic too.
  await page.route('**/api/schedules/fixture-task', route => {
    if (route.request().method() !== 'GET') calls.wrong = true;
    return route.fulfill({ status: 404, json: { error: '合成事项未找到' } });
  });
  await page.route('**/daily-report-media/*',route=>route.fulfill({contentType:'image/svg+xml',
    body:'<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400"><rect width="640" height="400" fill="#699"/></svg>'}));
  return calls;
}

test('新版日报在小屏与桌面可读，邮件深链接、原文、收藏、行情逐日出处与历史隔离',async({page,context})=>{
  const calls=await mock(page,context);
  calls.history=true;
  await page.goto(issueUrl+'&article=18');
  const article=page.locator('.rd-article');
  await expect(article.locator('h2')).toHaveText('合成消息 18');
  await expect(article.getByRole('link',{name:'原始数据'})).toHaveAttribute('href','https://example.org/paper/18');
  await page.getByRole('button',{name:'收藏文章',exact:true}).click();
  await page.getByRole('button',{name:'喜欢',exact:true}).click();
  await expect(page.getByRole('button',{name:'喜欢',exact:true})).toHaveAttribute('aria-pressed','true');
  await page.getByRole('button',{name:'下一篇'}).click();
  await expect(article.locator('h2')).toHaveText('合成消息 19');
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(issueUrl);
  await expect(page.locator('.rd-pic')).toHaveCount(25);
  await expect(page.locator('#rd-day')).toHaveCount(0);
  await expect(page.getByText('黄金暂无报价')).toBeVisible();
  for(const width of [320,390,768,1440]){
    await page.setViewportSize({width,height:844});
    await expect(page.getByRole('heading',{name:issue.headline})).toBeVisible();
    expect(await page.locator('main.rd-page').evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
  }
  await page.getByRole('button',{name:'查看恒生指数历史报价'}).click();
  await expect(page.locator('.rd-history time')).toHaveCount(5);
  await expect(page.locator('.rd-history a').first()).toHaveAttribute('href','https://example.org/day/5');
  await page.keyboard.press('Escape');
  await page.getByRole('button',{name:'切换到深色'}).click();
  await expect(page.getByRole('button',{name:'切换到浅色'})).toBeVisible();
  await page.reload();
  await page.getByRole('button',{name:'本期收藏',exact:true}).click();
  await page.locator('.rd-saved button').click();
  await expect(article.locator('h2')).toHaveText('合成消息 18');
  expect(calls).toMatchObject({private:0,writes:0,wrong:false});
});

test('Dot 旧预览入口回到正刊，个人区失败可恢复，点击前不写待办，保留历史检索',async({page,context})=>{
  const calls=await mock(page,context);
  calls.failMail=true;
  await page.setViewportSize({width:390,height:844});
  await page.goto(app+'/reports?view=shadow');
  await expect(page).toHaveURL(app+'/reports');
  await expect(page.getByText('新版预览',{exact:true})).toHaveCount(0);
  await page.getByPlaceholder('搜索往期').fill('软件');
  await page.locator('.daily-report-featured-open').click();
  await expect(page).toHaveURL(issueUrl);
  await expect(page.getByText('时间重叠')).toBeVisible();
  await expect(page.getByText('上午讨论')).not.toBeVisible();
  await page.locator('.rd-ended summary').click();
  await expect(page.getByText('上午讨论')).toBeVisible();
  await expect(page.getByText('个人简报暂不可用',{exact:false})).toBeVisible();
  calls.failMail=false;
  await page.locator('.rd-personal').getByRole('button',{name:'重试'}).click();
  await expect(page.getByText('9 封未读 · 检查 9 封 · 展示 1 封')).toBeVisible();
  await page.locator('.rd-mail summary').click();
  await expect(page.getByText('待确认',{exact:true})).toBeVisible();
  expect(calls.writes).toBe(0);
  await page.getByRole('checkbox',{name:'完成待办 签收样品'}).click();
  await expect(page.getByText('暂无待办')).toBeVisible();
  expect(calls.writes).toBe(1);
  await page.getByRole('button',{name:'返回日报列表'}).click();
  await expect(page.getByPlaceholder('搜索往期')).toHaveValue('软件');
  await page.goto(app+'/reports/'+date+'?shadow=old');
  await expect(page).toHaveURL(app+'/reports/'+date);
  await expect(page.locator('#rd-lead')).toBeVisible();
  expect(calls.wrong).toBe(false);
  expect(await page.evaluate(()=>JSON.stringify(localStorage).includes('样稿到达'))).toBe(false);
});

test('首页按卡片版次打开无 HTML 的正刊，同日加更保持未读', async ({ page, context }) => {
  await mock(page, context);
  await page.route('**/api/home', route => route.fulfill({ json: {
    date, timezone: 'Asia/Shanghai', items: [], aiAvailable: false,
  } }));
  let latest = issue;
  await page.route('**/api/daily-reports?limit=1&*', route =>
    route.fulfill({ json: { dot: true, reports: [latest] } }));
  const card = page.getByRole('link', { name: /未读日报/ });
  await page.goto(app + '/');
  await expect(card).toBeVisible();
  const update = { ...issue, id: 'extra', contentHash: 'a'.repeat(64), dotUpdate: 1, headline: '当日加更' };
  latest = update;
  const request = page.waitForRequest(r => new URL(r.url()).pathname === '/api/daily-reports/' + date);
  await card.click();
  expect(new URL((await request).url()).searchParams.get('edition')).toBe(hash);
  await expect(page).toHaveURL(issueUrl);
  await expect(page.locator('.rd-page')).toBeVisible();
  await page.goBack();
  await expect(card).toContainText(update.headline);
  latest = issue;
  const loaded = page.waitForResponse(r => r.url().includes('/api/daily-reports?limit=1&'));
  await page.reload();
  await loaded;
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
  await expect(card).toHaveCount(0);
});

test('日报列表和阅读页拒绝未确认接收状态的内容', async ({ page, context }) => {
  await mock(page, context);
  const unknown = { ...issue, deliveryStatus: undefined, headline: '状态缺失的样稿' };
  await page.route('**/api/daily-reports?*', route => route.fulfill({ json: { reports: [unknown] } }));
  await page.route('**/api/daily-reports/' + date + '?*', route =>
    route.fulfill({ json: { report: unknown, reports: [unknown] } }));
  await page.goto(app + '/reports');
  await expect(page.getByText('还没有日报', { exact: true })).toBeVisible();
  await page.goto(issueUrl);
  await expect(page.locator('.daily-report-reader-state strong')).toBeVisible();
  await expect(page.locator('.rd-page')).toHaveCount(0);
  await expect(page.getByText(unknown.headline)).toHaveCount(0);
});

const brief = {
  weather: { state: 'available', place: '合成地点', description: '晴', low: 3, high: 11 },
  inbox: { entries: [{ sender: '合成人员', subject: '合成摘要' }], label: '展示测试内容' },
};
for (const [width, status, data] of [
  [320, 200, {}], [390, 206, brief], [768, 200, { ...brief, inbox: { ...brief.inbox, entries: [null] } }],
  [1440, 200, { ...brief, weather: {} }],
] as const) {
  test('ReaderDay retries an incomplete personal summary without reloading the issue at ' + width, async ({ page, context }) => {
    const calls = await mock(page, context);
    const problems: string[] = [];
    page.on('pageerror', error => problems.push(error.name));
    await page.setViewportSize({ width, height: 780 });
    await page.addInitScript(dark => localStorage.setItem('theme', dark ? 'dark' : 'light'), width === 320 || width === 768);
    const reads: string[] = [];
    await page.route('**/api/daily-reports/' + date + '/personal?*', route => {
      const request = route.request();
      expect(request.method()).toBe('GET');
      reads.push(new URL(request.url()).search);
      return route.fulfill(reads.length === 1 ? { status, json: data } : { json: brief });
    });
    await page.goto(issueUrl);
    const day = page.locator('.rd-personal');
    const retry = day.getByRole('button', { name: '重试' });
    await expect(day.getByRole('status')).toContainText('个人简报暂不可用');
    await expect(day.getByText('正在读取未读邮件…')).toHaveCount(0);
    await expect(page.locator('#rd-lead')).toBeVisible();
    await expect(day).toContainText('虚构见面会');
    await expect(day).not.toContainText('合成摘要');
    await retry.focus();
    const bounds = await retry.boundingBox();
    if (width < 768) expect(bounds?.height).toBeGreaterThanOrEqual(44);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: test.info().outputPath('brief-retry-' + width + '.png'), animations: 'disabled' });
    await retry.press('Enter');
    await expect(day.getByRole('heading', { name: '邮件简报' })).toBeFocused();
    await expect(day).toContainText('合成摘要');
    await expect(day.getByRole('status')).toHaveCount(0);
    expect(reads).toEqual(['?edition=' + hash, '?edition=' + hash]);
    expect(calls.writes).toBe(0);
    expect(problems).toEqual([]);
  });
}

test('ReaderDay retires the visible summary on hide and ignores an older response', async ({ context, page }) => {
  const calls = await mock(page, context);
  let count = 0, release!: () => void, finished!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const done = new Promise<void>(resolve => { finished = resolve; });
  await page.route('**/api/daily-reports/' + date + '/personal?*', async route => {
    const index = ++count;
    if (index === 2) await held;
    try {
      await route.fulfill({ json: { weather: brief.weather, inbox: { entries: [], label: '合成状态 ' + index } } });
    } finally { if (index === 2) finished(); }
  });
  const toggle = (hidden: boolean) => page.evaluate(value => {
    Object.defineProperty(document, 'hidden', { value, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
  await page.goto(issueUrl);
  const summary = page.locator('.rd-mail-total');
  await expect(summary).toHaveText('合成状态 1');
  await toggle(true);
  await expect(summary).toHaveCount(0);
  await expect(page.getByText(/合成地点/)).toHaveCount(0);
  expect(count).toBe(1);
  try {
    await toggle(false);
    await expect.poll(() => count).toBe(2);
    await toggle(true);
    await toggle(false);
    await expect(summary).toHaveText('合成状态 3');
  } finally { release(); }
  await done;
  await expect(summary).toHaveText('合成状态 3');
  expect([count, calls.writes]).toEqual([3, 0]);
});

test('ReaderDay an incomplete task list leaves the issue readable and can be reloaded independently', async ({ context, page }) => {
  const calls = await mock(page, context);
  let count = 0;
  await page.route('**/api/daily-reports/' + date + '?*', route => {
    const agenda = ++count === 1 ? { ...issue.agenda, tasks: [null] } : issue.agenda;
    return route.fulfill({ json: { reports: [issue], report: { ...issue, agenda } } });
  });
  await page.goto(issueUrl);
  const day = page.locator('.rd-personal');
  await expect(day.getByRole('status').filter({ hasText: '日程与待办读取失败' })).toBeVisible();
  await expect(page.locator('#rd-lead')).toBeVisible();
  await expect(page.getByText('暂无待办')).toHaveCount(0);
  await expect(page.locator('.rd-todos')).toHaveCount(0);
  await day.getByRole('button', { name: '刷新日程' }).click();
  await expect(page.getByRole('checkbox', { name: '完成待办 签收样品' })).toBeVisible();
  expect([count, calls.writes]).toEqual([2, 0]);
});

test('ReaderDay an impossible remainder can be retried without inventing two empty lists', async ({ page, context }) => {
  const calls = await mock(page, context);
  let reads = 0;
  await page.setViewportSize({ width: 320, height: 700 });
  await page.route('**/api/daily-reports/' + date + '?*', route => {
    const events = ++reads === 1 ? [] : Array.from({ length: 5 }, (_, i) => ({
      title: '合成日程 ' + i, time: '全天', ended: false,
    }));
    return route.fulfill({ json: { reports: [issue], report: { ...issue, agenda: { events, tasks: [], remaining: 1 } } } });
  });
  await page.goto(issueUrl);
  const day = page.locator('#rd-day');
  await expect(day).toBeVisible();
  await expect(day.getByText('今天暂无日程')).toHaveCount(0);
  await expect(day.getByText('暂无待办')).toHaveCount(0);
  await expect(day.getByText(/日程与待办读取失败/)).toBeVisible();
  await day.getByRole('button', { name: '刷新日程' }).press('Enter');
  await expect(day.getByText('合成日程 4')).toBeVisible();
  await expect(day.getByRole('heading', { name: '今日日程' })).toBeFocused();
  await expect(day.getByText('暂无待办')).toBeVisible();
  const more = day.getByRole('link', { name: '另有 1 项日程', exact: true });
  await expect(more).toHaveAttribute('href', '/today');
  await expect(day.locator('.rd-todos').getByRole('link')).toHaveCount(0);
  expect((await more.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await more.focus();
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: test.info().outputPath('day-remainder-320.png'), animations: 'disabled' });
  expect([reads, calls.writes]).toEqual([2, 0]);
});

test('ReaderDay a confirmed events-only remainder is kept outside the task list', async ({ context, page }) => {
  await mock(page, context);
  const events = Array.from({ length: 5 }, (_, i) => ({ time: '18:00', title: '日程 ' + i, ended: false }));
  await page.route('**/api/daily-reports/' + date + '?*', route =>
    route.fulfill({ json: { report: { ...issue, agenda: { events, tasks: [], remaining: 3 } } } }));
  await page.goto(issueUrl);
  await expect(page.getByText('暂无待办')).toBeVisible();
  await expect(page.locator('.rd-todos .rd-more')).toHaveCount(0);
  await expect(page.getByRole('link', { name: '另有 3 项日程', exact: true })).toBeVisible();
});

test('ReaderDay changing the edition retires the old brief even when the first response finishes last', async ({ context, page }) => {
  const calls = await mock(page, context);
  const extra = { ...issue, contentHash: 'e'.repeat(64), dotUpdate: 1, id: 'second' };
  const editions: string[] = [];
  let release!: () => void, ended!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const done = new Promise<void>(resolve => { ended = resolve; });
  await page.route('**/api/daily-reports/' + date + '?*', route => {
    const report = new URL(route.request().url()).searchParams.get('edition') === hash ? issue : extra;
    return route.fulfill({ json: { report, reports: [issue, extra] } });
  });
  await page.route('**/api/daily-reports/' + date + '/personal?*', async route => {
    const edition = new URL(route.request().url()).searchParams.get('edition')!;
    editions.push(edition);
    const old = edition === hash;
    if (old) await wait;
    try {
      await route.fulfill({ json: { ...brief, inbox: { entries: [], label: old ? '旧版摘要' : '本版摘要' } } });
    } finally { if (old) ended(); }
  });
  await page.goto(issueUrl);
  try {
    await expect.poll(() => editions).toEqual([hash]);
    await page.locator('.edition-picker button').first().click();
    await page.getByRole('option', { name: '加更 1' }).click();
    await expect(page.locator('.rd-mail-total')).toHaveText('本版摘要');
  } finally { release(); }
  await done;
  await expect(page.locator('.rd-mail-total')).toHaveText('本版摘要');
  await expect(page.getByText('旧版摘要')).toHaveCount(0);
  expect(editions).toEqual([hash, extra.contentHash]);
  expect(calls.writes).toBe(0);
});

const taskPath = app + '/api/schedules/fixture-task';
const completeTask = {
  id: 'fixture-task', title: '签收样品', category: '日常', calendar_id: 'test', type: 'todo',
  priority: 'medium', all_day: true, start_time: date, is_completed: true,
};

for (const outcome of ['missing', 'different', 'partial', 'offline'] as const) {
  test('ReaderTodo checks a non-final result before confirming or allowing another action: ' + outcome, async ({ context, page }) => {
    const calls = await mock(page, context);
    const requests: string[] = [];
    let state: boolean | undefined;
    await page.setViewportSize({ width: outcome === 'missing' ? 320 : 768, height: 700 });
    await page.route(taskPath + '/toggle', route => {
      requests.push(route.request().method());
      expect(route.request().postDataJSON()).toEqual({ completed: true });
      if (outcome === 'offline') return route.abort();
      if (outcome === 'missing') return route.fulfill({ json: {} });
      if (outcome === 'partial') return route.fulfill({ status: 206, json: { schedule: completeTask } });
      return route.fulfill({ json: { schedule: { ...completeTask, id: 'other' } } });
    });
    await page.route(taskPath, route => {
      requests.push(route.request().method());
      if (state === undefined) return route.fulfill({ status: 503, json: { error: '合成离线' } });
      return route.fulfill({ json: { schedule: { ...completeTask, is_completed: state } } });
    });
    await page.goto(issueUrl);
    const checkbox = page.getByRole('checkbox', { name: '完成待办 签收样品' });
    expect(requests).toEqual([]);
    await checkbox.press('Space');
    const pending = page.getByRole('alert').filter({ hasText: '完成结果尚未确认' });
    await expect(pending).toContainText('签收样品');
    await expect(checkbox).toBeDisabled();
    await expect(checkbox).not.toBeChecked();
    await expect(page.getByRole('heading', { name: '今日待办', exact: true })).toBeFocused();
    expect(requests).toEqual(['POST', 'GET']);
    if (outcome === 'missing') {
      await pending.scrollIntoViewIfNeeded();
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: test.info().outputPath('todo-check-320.png'), animations: 'disabled' });
    }
    state = outcome === 'partial' || outcome === 'missing';
    if (state) calls.writes = 1;
    if (outcome === 'offline' || outcome === 'partial') await page.evaluate(() => window.dispatchEvent(new Event('online')));
    else await pending.getByRole('button', { name: '核对状态' }).press('Enter');
    await expect(pending).toHaveCount(0);
    if (state) {
      await expect(page.getByText('暂无待办')).toBeVisible();
      await expect(checkbox).toHaveCount(0);
    } else {
      await expect(page.getByRole('alert')).toContainText('目前仍未完成');
      await expect(checkbox).toBeEnabled();
    }
    expect(requests).toEqual(['POST', 'GET', 'GET']);
  });
}

test('ReaderTodo an item leaving the short list does not confirm an interrupted write', async ({ context, page }) => {
  const calls = await mock(page, context);
  const requests: string[] = [];
  await page.route(taskPath + '/toggle', route => {
    calls.writes++;
    requests.push(route.request().method());
    return route.abort();
  });
  await page.route(taskPath, route => {
    requests.push(route.request().method());
    return route.fulfill({ status: 503, json: { error: '合成离线' } });
  });
  await page.goto(issueUrl);
  await page.getByRole('checkbox', { name: '完成待办 签收样品' }).click();
  await expect(page.getByText('暂无待办')).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('完成结果尚未确认');
  expect(requests).toEqual(['POST', 'GET']);
});

test('ReaderTodo keeps the confirmed control disabled until the refreshed issue arrives', async ({ context, page }) => {
  await mock(page, context);
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const requests: string[] = [];
  await page.route(taskPath + '/toggle', route => {
    requests.push(route.request().method());
    expect(route.request().postDataJSON()).toEqual({ completed: true });
    return route.fulfill({ json: { schedule: completeTask } });
  });
  await page.route(taskPath, route => { requests.push('unexpected'); return route.abort(); });
  let reads = 0;
  await page.route('**/api/daily-reports/' + date + '?*', async route => {
    const changed = ++reads > 1;
    if (changed) await held;
    return route.fulfill({ json: { reports: [issue], report: { ...issue,
      agenda: changed ? { ...issue.agenda, tasks: [] } : issue.agenda } } });
  });
  await page.goto(issueUrl);
  const checkbox = page.getByRole('checkbox', { name: '完成待办 签收样品' });
  await checkbox.click();
  try {
    await expect.poll(() => reads).toBe(2);
    await expect(checkbox).toBeChecked();
    await expect(checkbox).toBeDisabled();
    expect(requests).toEqual(['POST']);
  } finally { release(); }
  await expect(page.getByText('暂无待办')).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(requests).toEqual(['POST']);
});

test('ReaderTodo keeps an unconfirmed choice during an issue read failure and never submits on reload', async ({ page, context }) => {
  await mock(page, context);
  const calls: string[] = [];
  let issueReads = 0, done = false;
  await page.route('**/api/daily-reports/' + date + '?*', route => {
    if (++issueReads === 2) return route.fulfill({ status: 503, json: { error: '合成服务未就绪' } });
    const agenda = done ? { ...issue.agenda, tasks: [] } : issue.agenda;
    return route.fulfill({ json: { reports: [issue], report: { ...issue, agenda } } });
  });
  await page.route(taskPath + '/toggle', route => {
    calls.push(route.request().method());
    return route.abort();
  });
  await page.route(taskPath, route => {
    calls.push(route.request().method());
    if (!done) return route.fulfill({ status: 503, json: { error: '合成服务未就绪' } });
    return route.fulfill({ json: { schedule: completeTask } });
  });
  await page.goto(issueUrl);
  const checkbox = page.getByRole('checkbox', { name: '完成待办 签收样品' });
  await checkbox.click();
  const warning = page.getByRole('alert').filter({ hasText: '更新失败' });
  await expect(warning).toBeVisible();
  await expect(page.locator('#rd-day')).toHaveCount(0);
  expect(calls).toEqual(['POST', 'GET']);
  await warning.getByRole('button', { name: '重试' }).click();
  await expect(checkbox).toBeDisabled();
  await expect(checkbox).not.toBeChecked();
  const pending = page.getByRole('alert').filter({ hasText: '完成结果尚未确认' });
  await expect(pending).toBeVisible();
  expect(calls).toEqual(['POST', 'GET']);
  done = true;
  await pending.getByRole('button', { name: '核对状态' }).click();
  await expect(page.getByText('暂无待办')).toBeVisible();
  await expect(pending).toHaveCount(0);
  expect(calls).toEqual(['POST', 'GET', 'GET']);
});

test('ReaderTodo a day refresh while submitting cannot unlock the item on a stale snapshot', async ({ page, context }) => {
  await mock(page, context);
  let releaseWrite!: () => void, releaseRead!: () => void;
  const holdWrite = new Promise<void>(resolve => { releaseWrite = resolve; });
  const holdRead = new Promise<void>(resolve => { releaseRead = resolve; });
  const calls: string[] = [];
  let issueReads = 0;
  await page.route(taskPath + '/toggle', async route => {
    calls.push(route.request().method());
    await holdWrite;
    return route.fulfill({ json: { schedule: completeTask } });
  });
  await page.route(taskPath, route => { calls.push(route.request().method()); return route.abort(); });
  await page.route('**/api/daily-reports/' + date + '?*', async route => {
    const read = ++issueReads;
    if (read >= 3) await holdRead;
    const agenda = {
      ...issue.agenda, remaining: read === 2 ? 7 : 0, tasks: read >= 3 ? [] : issue.agenda.tasks,
    };
    return route.fulfill({ json: { reports: [issue], report: { ...issue, agenda } } });
  });
  await page.goto(issueUrl);
  const checkbox = page.getByRole('checkbox', { name: '完成待办 签收样品' });
  try {
    await checkbox.click();
    await expect.poll(() => calls).toEqual(['POST']);
    await page.evaluate(() => window.dispatchEvent(new Event('orbit:data-change')));
    await expect(page.getByRole('link', { name: '另有 7 项' })).toBeVisible();
    await expect(checkbox).toBeDisabled();
    releaseWrite();
    await expect.poll(() => issueReads).toBe(3);
    await expect(checkbox).toBeChecked();
    await expect(checkbox).toBeDisabled();
  } finally {
    releaseWrite();
    releaseRead();
  }
  await expect(page.getByText('暂无待办')).toBeVisible();
  expect(calls).toEqual(['POST']);
});

test('ReaderTodo a truncated task list keeps the separate combined count when events are also present', async ({ page, context }) => {
  const calls = await mock(page, context);
  const tasks = Array.from({ length: 6 }, (_, i) => ({
    ...issue.agenda.tasks[0], id: 'task-' + i, title: '日常待办 ' + i,
  }));
  let reads = 0;
  await page.route('**/api/daily-reports/' + date + '?*', route => {
    const events = ++reads === 1 ? [] : issue.agenda.events;
    return route.fulfill({ json: { report: { ...issue, agenda: { tasks, events, remaining: 2 } } } });
  });
  await page.goto(issueUrl);
  const day = page.locator('#rd-day');
  await expect(day.getByRole('checkbox')).toHaveCount(6);
  await expect(day.getByRole('link', { name: '另有 2 项待办', exact: true })).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('orbit:data-change')));
  await expect(day.getByText('虚构见面会')).toBeVisible();
  await expect(day.getByRole('link', { name: '另有 2 项', exact: true })).toBeVisible();
  await expect(day.getByRole('checkbox')).toHaveCount(6);
  expect([reads, calls.writes]).toEqual([2, 0]);
});

test('ReaderTodo keeps individual feedback for two interrupted actions verified together', async ({ page, context }) => {
  await mock(page, context);
  const second = { ...issue.agenda.tasks[0], id: 'item-b', title: '跟进排期' };
  const calls: string[] = [];
  let online = false, done = false;
  await page.route('**/api/daily-reports/' + date + '?*', route => {
    const tasks = done ? issue.agenda.tasks : [...issue.agenda.tasks, second];
    return route.fulfill({ json: { report: { ...issue, agenda: { ...issue.agenda, tasks } } } });
  });
  for (const task of [issue.agenda.tasks[0], second]) {
    const path = app + '/api/schedules/' + task.id;
    await page.route(path + '/toggle', route => {
      calls.push(route.request().method() + ' ' + task.id);
      return route.abort();
    });
    await page.route(path, route => {
      calls.push(route.request().method() + ' ' + task.id);
      if (!online) return route.fulfill({ status: 503, json: { error: '合成断线' } });
      done = task.id === second.id;
      return route.fulfill({ json: { schedule: { ...completeTask, title: task.title, id: task.id, is_completed: done } } });
    });
  }
  await page.goto(issueUrl);
  const firstBox = page.getByRole('checkbox', { name: '完成待办 签收样品' });
  const secondBox = page.getByRole('checkbox', { name: '完成待办 跟进排期' });
  await firstBox.click();
  await expect(page.getByRole('alert')).toContainText('签收样品');
  await secondBox.click();
  await expect(page.getByRole('alert').filter({ hasText: '完成结果尚未确认' })).toHaveCount(2);
  online = true;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(secondBox).toHaveCount(0);
  await expect(firstBox).toBeEnabled();
  await expect(firstBox).not.toBeChecked();
  expect(calls).toEqual(['POST fixture-task', 'GET fixture-task', 'POST item-b', 'GET item-b', 'GET fixture-task', 'GET item-b']);
  await expect(page.getByRole('alert')).toContainText('“签收样品”目前仍未完成');
});

for (const approach of ['online', 'manual']) {
  test('ReaderTodo a full connection loss can be checked with no day section, ' + approach, async ({ context, page }) => {
    await mock(page, context);
    await page.setViewportSize({ width: 390, height: 723 });
    const calls: string[] = [];
    let lost = false, done = false;
    await page.route('**/api/daily-reports/' + date + '?*', route => {
      if (lost) return route.abort();
      const agenda = { ...issue.agenda, tasks: done ? [] : issue.agenda.tasks };
      return route.fulfill({ json: { report: { ...issue, agenda } } });
    });
    await page.route(taskPath + '/toggle', route => {
      lost = true;
      calls.push(route.request().method());
      return route.abort();
    });
    await page.route(taskPath, route => {
      calls.push(route.request().method());
      if (lost) return route.abort();
      done = true;
      return route.fulfill({ json: { schedule: completeTask } });
    });
    await page.goto(issueUrl);
    await page.getByRole('checkbox', { name: '完成待办 签收样品' }).click();
    await expect(page.getByRole('alert').filter({ hasText: '更新失败' })).toBeVisible();
    await expect(page.locator('#rd-day')).toHaveCount(0);
    expect(calls).toEqual(['POST', 'GET']);
    lost = false;
    if (approach === 'online') await page.evaluate(() => window.dispatchEvent(new Event('online')));
    else {
      const check = page.getByRole('button', { name: '核对状态' });
      await expect(check).toBeVisible({ timeout: 2500 });
      await expect(check).toBeInViewport({ ratio: 1 });
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: test.info().outputPath('reader-pending-390.png'), animations: 'disabled' });
      await check.press('Enter');
    }
    await expect(page.getByText('暂无待办')).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(0);
    expect(calls).toEqual(['POST', 'GET', 'GET']);
  });
}
