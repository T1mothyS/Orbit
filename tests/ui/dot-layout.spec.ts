import { test, expect } from '@playwright/test';
import { fixtureToken } from './auth-fixture';

test('日报搜索跟随容器宽度，窄屏满行，宽屏右对齐，切换同日版本', async ({context,page}) => {
  const base = 'http://127.0.0.1:4187';
  const token = await fixtureToken(context,'preview@example.invalid');
  await context.addInitScript(t => localStorage.setItem('aicalendar_token', t), token);
  const report = {date:'2026-12-26', id:'issue', headline:'模型开放权重', excerpt:'今日资讯', hours:Array(24).fill(1),
    source:'cloud',deliveryStatus:'RECEIVED',emailStatus:'SENT',dotUpdate:1,contentHash:'a'.repeat(64),html:''};
  const prior = {...report, id:'prior',date:'2026-12-25',headline:'开发工具升级'};
  const regular = {...report,id:'regular',dotUpdate:0,contentHash:'b'.repeat(64)};
  await page.route('**/api/daily-reports?*', route => route.fulfill({json:{dot:true,reports:[report, prior]}}));
  await page.route('**/api/daily-reports/2026-12-26*', route => {
    const selected = route.request().url().includes(regular.contentHash) ? regular : report;
    const stories = [{title:selected.dotUpdate ? '模型开放权重' : '早间正刊',time:'2026-12-26T01:00Z',publisher:'样刊',url:'https://example.org'}];
    return route.fulfill({json:{report:{...selected,stories},reports:[report,regular]}});
  });
  await page.goto(base+'/reports');
  await expect(page.getByRole('link',{name:'日报设置'})).toHaveAttribute('href','/settings/reports');
  for (const width of [320,375,430,768,936,1440]) {
    await page.setViewportSize({width,height:850});
    const heading = page.locator('.daily-report-history-heading');
    const row = (await heading.boundingBox())!;
    const search = (await heading.locator('.oui-search-field').boundingBox())!;
    const title = (await heading.locator('h2').boundingBox())!;
    expect(Math.abs(search.x+search.width-row.x-row.width)).toBeLessThan(2);
    if (row.width<=420) {
      expect(Math.abs(search.x-row.x)).toBeLessThan(2);
      expect(search.y).toBeGreaterThanOrEqual(title.y+title.height);
    } else {
      expect(search.x).toBeGreaterThan(title.x+title.width);
      expect(Math.abs(search.y+search.height/2-title.y-title.height/2)).toBeLessThan(3);
    }
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await page.setViewportSize({width:375,height:840});
  await page.getByPlaceholder('搜索往期').fill('不匹配');
  await expect(page.getByText('开发工具升级')).toHaveCount(0);
  await page.getByPlaceholder('搜索往期').fill('开发');
  await expect(page.getByText('开发工具升级')).toBeVisible();
  await page.locator('.daily-report-featured-open').click();
  await expect(page.locator('.dot-edition h1')).toHaveText('模型开放权重');
  await page.locator('.edition-picker button').first().click();
  await page.getByRole('option',{name:'正刊'}).click();
  await expect(page.locator('.dot-edition h1')).toHaveText('早间正刊');
});
