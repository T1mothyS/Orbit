import { chromium } from '@playwright/test';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Linux CI only. Exercise DOM fallback in the same headless browser as the UI suite.
const output = process.argv[2];
if (!output) throw new Error('Expected a dedicated diagnostic directory');
mkdirSync(output, { recursive: true });
const sample = '账号密码日程提醒设置搜索';
const report = { sample, locale: Intl.DateTimeFormat().resolvedOptions().locale, passed: false };
let browser;
try {
  browser = await chromium.launch({ channel: process.env.ORBIT_BROWSER_CHANNEL || undefined });
  report.browser = browser.version();
  const page = await browser.newPage({ viewport: { width: 640, height: 64 } });
  report.language = await page.evaluate(() => navigator.language);
  await page.setContent(`<!doctype html><html lang="zh-CN"><style>
    body { margin:0; font:32px/48px -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",
      "Hiragino Sans GB","Microsoft YaHei","Helvetica Neue",Helvetica,Arial,sans-serif }
    span { display:inline-block; width:48px; text-align:center }
    </style><body><div id="sample">${[...sample].map(c => '<span>'+c+'</span>').join('')}</div></body></html>`);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: join(output, 'sample.png') });
  const session = await page.context().newCDPSession(page);
  await session.send('DOM.enable');
  await session.send('CSS.enable');
  const { root } = await session.send('DOM.getDocument');
  const { nodeId } = await session.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#sample' });
  const { fonts } = await session.send('CSS.getPlatformFontsForNode', { nodeId });
  report.fonts = fonts;
  // Equal-sized integer-aligned clips make repeated missing-glyph boxes identical.
  report.hashes = [];
  for (let i = 0; i < sample.length; i++) {
    const png = await page.screenshot({ clip: { x: i * 48, y: 0, width: 48, height: 48 } });
    report.hashes.push(createHash('sha256').update(png).digest('hex'));
  }
  report.passed = new Set(report.hashes).size === sample.length &&
    fonts.some(font => font.familyName === 'Noto Sans CJK SC' && font.glyphCount === sample.length);
} catch (error) {
  report.error = error.name;
} finally {
  writeFileSync(join(output, 'render.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
  await browser?.close();
}
if (!report.passed) throw new Error('Chinese UI rendering failed. Inspect sample.png and render.json');
