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
