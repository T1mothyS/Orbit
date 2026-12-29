// Real isolated API required. Optional Playwright is supplied externally, like existing smoke scripts.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { createAuditContext } = require('./browser-automation.cjs');
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), os = require('node:os');
assert.equal(process.env.ORBIT_UI_AUDIT_SYNTHETIC, 'true', 'Explicit synthetic preview required');
const normalBase = process.env.ORBIT_PREVIEW_URL, automatedBase = process.env.ORBIT_AUDIT_URL;
assert.ok(normalBase && automatedBase, 'Supply normal and ui-audit preview origins');
const output = process.env.ORBIT_UI_QA_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-native-dialog-'));
fs.mkdirSync(output, { recursive: true });
const checks = [], telemetry = [];
let diagnosticPage;
const savedProfile = `合成已保存正常资料 ${Date.now()}`;
async function login(audit, base) {
  const response = await audit.context.request.post(base + '/api/auth/login', { data: { email: process.env.ORBIT_UI_QA_EMAIL || 'preview@example.invalid', password: process.env.ORBIT_UI_QA_PASSWORD || 'OrbitPreview123!' } });
  assert.equal(response.status(), 200); const { token } = await response.json();
  // Give the disposable account an actual image so missing-avatar fallback 404s do not
  // contaminate console diagnostics for the dialog scenarios.
  const headers = { Authorization: `Bearer ${token}` };
  const profile = await audit.context.request.get(base + '/api/orbit/profile', { headers });
  if (!(await profile.json()).avatarId) {
    const png = await require('sharp')({ create: { width: 8, height: 8, channels: 3, background: '#5a7399' } }).png().toBuffer();
    const avatar = await audit.context.request.post(base + '/api/orbit/profile/avatar', { headers, data: { mimeType: 'image/png', base64: png.toString('base64') } });
    assert.equal(avatar.status(), 200);
  }
  await audit.context.addInitScript(({ token, origin }) => { if (location.origin === origin) localStorage.setItem('aicalendar_token', token); }, { token, origin: new URL(base).origin });
}
async function answerProfile(page, accept) {
  const dialog = page.getByRole('dialog', { name: '放弃未保存的修改？', exact: true });
  await dialog.waitFor();
  assert.equal(await dialog.count(), 1);
  assert.match(await dialog.innerText(), /返回主应用会丢弃以下未保存的修改：个人资料/);
  await dialog.getByRole('button', { name: '继续编辑', exact: true }).and(page.locator(':focus')).waitFor();
  await dialog.getByRole('button', { name: accept ? '放弃修改' : '继续编辑', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
  telemetry.push({ mode: 'profile-dialog', width: page.viewportSize().width, decision: accept ? 'accept' : 'dismiss' });
}
async function discardEditor(page, accept) {
  await page.getByLabel('关闭日程编辑', { exact: true }).click();
  const confirmation = page.getByRole('dialog', { name: '放弃未保存的修改？', exact: true });
  await confirmation.waitFor();
  assert.equal(await confirmation.evaluate(element => element.closest('dialog')?.getAttribute('aria-label')), '新增日程');
  await confirmation.getByRole('button', { name: accept ? '放弃修改' : '取消', exact: true }).click();
  await confirmation.waitFor({ state: 'detached' });
}
async function exitLink(page) {
  const parent = page.getByRole('link', { name: '返回设置', exact: true });
  if (await parent.isVisible()) await parent.click();
  const exit = page.getByRole('link', { name: '返回主应用', exact: true });
  await exit.waitFor();
  return exit;
}
async function background(page) {
  const field=page.getByLabel('职业背景',{exact:true});
  const toggle=page.getByRole('button',{name:/^个人背景/});
  await toggle.waitFor();
  if (!(await field.isVisible())) await toggle.click();
  await field.waitFor();
}
async function career(page) {
  await background(page);
  return page.getByLabel('职业背景',{exact:true}).textContent();
}
async function editCareer(page,value) {
  await background(page);
  await page.getByRole('button',{name:'编辑职业背景',exact:true}).click();
  const dialog=page.getByRole('dialog');
  await dialog.getByRole('textbox',{name:'职业背景',exact:true}).fill(value);
  await dialog.getByRole('button',{name:'保存到草稿',exact:true}).click();
  await dialog.waitFor({state:'hidden'});
  assert.equal(await career(page), value);
}
async function openProfileFromSettings(page) {
  await page.getByRole('link', { name: '账户与安全', exact: true }).filter({ visible: true }).last().click();
  await page.getByRole('tab', { name: '个人资料', exact: true }).click();
  await background(page);
}
async function newSchedule(page) { await page.getByRole('button', { name: '添加日程', exact: true }).click(); await page.getByLabel('日程标题', { exact: true }).waitFor(); }
// Navigation tests start from a rendered avatar; they do not race its disposable blob loader.
async function avatarReady(page) {
  await page.waitForLoadState('networkidle');
  await page.waitForFunction(() => { const image = document.querySelector('[data-account-menu-trigger] img'); return image?.complete && image.naturalWidth > 0; });
}
async function profileHeaderReady(page) {
  await page.getByRole('heading', { name: '个人资料', exact: true, level: 1 }).waitFor();
  assert.equal(await page.locator('[data-account-menu-trigger]').count(), 0);
}
// Chromium can leave reload waiting for a load event after beforeunload is dismissed.
// Used only with an explicit dismiss expectation; the caller also checks the retained draft.
async function abortedReload(page) { try { await page.reload({ timeout: 3000 }); } catch (error) { if (error.name !== 'TimeoutError' && !String(error).includes('ERR_ABORTED')) throw error; } }
(async () => {
  const browser = await chromium.launch({ channel: process.env.ORBIT_BROWSER_CHANNEL || 'msedge', headless: true });
  try {
    const native = await createAuditContext(browser, { baseURL: normalBase, synthetic: true, viewport: { width: 390, height: 844 } });
    telemetry.push({ mode: 'native', records: native.records });
    await login(native, normalBase);
    await native.context.addInitScript(() => {
      const add = window.addEventListener, remove = window.removeEventListener, listeners = new Set();
      window.addEventListener = function (type, listener, options) { if (type === 'beforeunload') listeners.add(listener); return add.call(this, type, listener, options); };
      window.removeEventListener = function (type, listener, options) { if (type === 'beforeunload') listeners.delete(listener); return remove.call(this, type, listener, options); };
      // Vite also observes unload for its websocket; count only handlers that request a confirmation.
      window.__auditUnloadCount = () => [...listeners].filter(listener => String(listener).includes('returnValue')).length;
    });
    const page = await native.context.newPage(); diagnosticPage = page; page.setDefaultTimeout(6000);
    await page.goto(normalBase + '/schedule');
    assert.equal(await page.locator('#orbit-browser-audit-controls').count(), 0);
    await newSchedule(page); await page.getByLabel('关闭日程编辑', { exact: true }).click(); assert.equal(native.records.filter(r => r.type === 'dialog').length, 0);
    await newSchedule(page); await page.getByLabel('日程标题', { exact: true }).fill('合成原生确认验证');
    await discardEditor(page, false);
    assert.equal(await page.getByLabel('日程标题', { exact: true }).inputValue(), '合成原生确认验证');
    await discardEditor(page, true);
    assert.equal(await page.getByRole('dialog', { name: '新增日程', exact: true }).count(), 0); checks.push('normal: clean close no dialog; application confirm cancel preserves / accept discards; no native schedule dialog');
    await page.goto(normalBase + '/settings/profile'); await background(page);
    assert.equal(await page.evaluate(() => window.__auditUnloadCount()), 0);
    const original = await career(page);
    await editCareer(page, original + '合成正常模式未保存修改');
    await page.waitForFunction(() => window.__auditUnloadCount() === 1);
    await native.dialogs(page).expectDialog({ type: 'beforeunload', action: 'dismiss' }, () => abortedReload(page));
    const nativeExit = await exitLink(page);
    await nativeExit.click();
    await answerProfile(page, false);
    assert.equal(new URL(page.url()).pathname, '/settings');
    await openProfileFromSettings(page);
    assert.equal(await career(page), original + '合成正常模式未保存修改');
    await page.getByRole('button', { name: '取消', exact: true }).click(); await page.waitForFunction(() => window.__auditUnloadCount() === 0);
    assert.equal(await career(page), original);
    await editCareer(page, savedProfile); await page.getByRole('button', { name: '保存', exact: true }).click();
    await page.waitForFunction(() => window.__auditUnloadCount() === 0);
    const dialogsBefore = native.records.filter(r => r.type === 'dialog').length;
    await page.reload(); await background(page);
    assert.equal(await career(page), savedProfile);
    assert.equal(native.records.filter(r => r.type === 'dialog').length, dialogsBefore);
    await (await exitLink(page)).click(); checks.push('normal: unload 0 clean / 1 dirty / 0 revert-save; dirty refresh refused; saved refresh-return clean');
    await page.screenshot({ path: path.join(output, 'normal-after-save.png') });
    await page.close(); native.assertHealthy(); await native.context.close();

    const auto = await createAuditContext(browser, { baseURL: automatedBase, synthetic: true }); telemetry.push({ mode: 'automated-native-events', records: auto.records }); await login(auto, automatedBase);
    const automated = await auto.context.newPage(); diagnosticPage = automated; automated.setDefaultTimeout(6000);
    for (const [width, height] of [[390, 844], [430, 932], [768, 1024], [1440, 900]]) {
      await automated.setViewportSize({ width, height }); await automated.goto(automatedBase + '/schedule'); await avatarReady(automated);
      await automated.locator('#orbit-browser-audit-controls').waitFor();
      // Development source transforms may be cold; action deadlines remain 6s after page readiness.
      await automated.getByRole('button', { name: '添加日程', exact: true }).waitFor({ timeout: 30000 });
      if (width < 900) {
        await automated.getByLabel('打开日历侧栏', { exact: true }).click();
        const rail = automated.getByRole('dialog', { name: '日历导航', exact: true });
        await rail.getByRole('button', { name: '关闭日历导航', exact: true }).press('Escape');
        await rail.waitFor({ state: 'hidden' });
        await automated.getByLabel('打开日历侧栏', { exact: true }).waitFor({ state: 'visible' });
      }
      await newSchedule(automated);
      await automated.getByLabel('日程标题', { exact: true }).fill(`合成自动化时间 ${width}`);
      await automated.getByRole('button', { name: '选择开始', exact: true }).click();
      await automated.getByLabel('开始时间：小时', { exact: true }).press('ArrowDown');
      await automated.getByLabel('开始时间：小时', { exact: true }).press('Enter');
      await automated.getByLabel('开始时间：分钟', { exact: true }).press('ArrowDown');
      await automated.getByLabel('开始时间：分钟', { exact: true }).press('Space');
      const timePicker = automated.getByRole('dialog', { name: '开始时间选择', exact: true });
      await timePicker.getByRole('button', { name: width < 768 ? '完成' : '确定', exact: true }).press('Enter');
      await timePicker.waitFor({ state: 'hidden' });
      await automated.getByRole('button', { name: '选择开始', exact: true }).and(automated.locator(':focus')).waitFor();
      assert.equal(await automated.getByLabel('开始', { exact: true }).inputValue(), '10:01');
      await discardEditor(automated, false); assert.equal(await automated.getByRole('dialog', { name: '新增日程', exact: true }).count(), 1);
      await automated.getByRole('dialog', { name: '新增日程', exact: true }).getByRole('button', { name: '添加日程', exact: true }).click();
      await automated.getByRole('dialog', { name: '新增日程', exact: true }).waitFor({ state: 'detached' });
      await newSchedule(automated); await automated.getByLabel('日程标题', { exact: true }).fill('合成放弃验证');
      await discardEditor(automated, true); assert.equal(await automated.getByRole('dialog', { name: '新增日程', exact: true }).count(), 0);
      assert.deepEqual(await automated.evaluate(() => window.__orbitBrowserAudit.failures), []);
      telemetry.push({ mode: 'prelude-schedule', width, records: await automated.evaluate(() => window.__orbitBrowserAudit.records) });
      await automated.locator('[data-account-menu-trigger]').click(); await automated.getByRole('menuitem', { name: '设置', exact: true }).or(automated.getByRole('dialog', {name:'个人菜单',exact:true}).getByRole('button', { name: '设置', exact: true })).click();
      await automated.getByRole('heading',{name:'设置',exact:true}).waitFor();
      await (await exitLink(automated)).click();
      await automated.waitForURL('**/schedule');
      await automated.waitForFunction(() => document.activeElement?.matches('[data-account-menu-trigger]'));
      // Legacy setting URLs return to their real source using the same root exit.
      await automated.goto(automatedBase + '/schedule?settings=setting-ai-1l45kwl');
      await automated.getByRole('link', { name: '返回设置', exact: true }).waitFor();
      await (await exitLink(automated)).click();
      await automated.waitForURL('**/schedule');
      await automated.waitForFunction(() => document.activeElement?.matches('[data-account-menu-trigger]'));
      await automated.goto(automatedBase + '/settings/profile'); await background(automated); await profileHeaderReady(automated);
      await editCareer(automated, `合成资料修改 ${width}`);
      const exit = await exitLink(automated);
      await exit.click(); await answerProfile(automated, false); assert.ok(automated.url().endsWith('/settings'));
      await openProfileFromSettings(automated);
      assert.equal(await career(automated), `合成资料修改 ${width}`);
      await exitLink(automated);
      await exit.click(); await answerProfile(automated, true); await automated.waitForURL(url => url.pathname === '/');
      await automated.locator('[data-account-menu-trigger]').click();
      assert.equal(await automated.getByRole('dialog', {name:'个人菜单',exact:true}).getByRole('button', { name: '个人资料', exact: true }).count(), 0);
      await automated.keyboard.press('Escape');
      await automated.getByLabel('打开全局搜索', { exact: true }).click();
      await automated.getByLabel('搜索日程、记事、日报、知识库、设置…', { exact: true }).fill('个人资料');
      await automated.getByRole('button', { name: /^个人资料/ }).first().click();
      await background(automated);
      await editCareer(automated, `合成浏览器返回 ${width}`);
      await automated.evaluate(() => history.back());
      await answerProfile(automated, false);
      await automated.waitForURL(url => url.pathname === '/settings/account/profile');
      assert.equal(await career(automated), `合成浏览器返回 ${width}`);
      await automated.evaluate(() => history.back());
      await answerProfile(automated, true);
      await automated.waitForURL(automatedBase + '/');
      assert.deepEqual(await automated.evaluate(() => window.__orbitBrowserAudit.failures), []);
      telemetry.push({ mode: 'prelude-profile', width, records: await automated.evaluate(() => window.__orbitBrowserAudit.records) });
      await automated.goto(automatedBase + '/settings/profile'); await background(automated); await profileHeaderReady(automated); await editCareer(automated, '合成刷新丢弃'); await automated.reload(); await background(automated); await profileHeaderReady(automated);
      assert.equal(await career(automated), savedProfile);
      assert.equal(await automated.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
      await automated.screenshot({ path: path.join(output, `automated-${width}.png`) });
      checks.push(`automated ${width}: time keyboard, confirm cancel/save/discard, settings page return and legacy route return-focus, dirty return cancel/accept, dirty refresh, navigation/overflow`);
    }
    await editCareer(automated, '合成关闭页面未保存');
    await Promise.all([automated.waitForEvent('close'), automated.close({ runBeforeUnload: true })]); await auto.context.close();
    assert.ok(auto.records.some(record => record.type === 'beforeunload' && record.decision === 'bypass'));
    assert.equal(auto.records.filter(record => record.type === 'dialog').length, 0); auto.assertHealthy();
    fs.writeFileSync(path.join(output, 'dialog-smoke.json'), JSON.stringify({ checks, telemetry }, null, 2)); console.log('PASS:', checks.length, 'groups; automatic native dialogs 0. Evidence:', output);
  } catch (error) {
    if (diagnosticPage && !diagnosticPage.isClosed()) {
      await diagnosticPage.screenshot({ path: path.join(output, 'failure-page.png'), fullPage: true }).catch(() => undefined);
      fs.writeFileSync(path.join(output, 'failure-page.json'), JSON.stringify({ url: diagnosticPage.url(), text: await diagnosticPage.locator('body').innerText().catch(() => ''), error: String(error) }, null, 2));
    }
    throw error;
  } finally { await browser.close(); }
})().catch(error => { console.error(error); fs.writeFileSync(path.join(output, 'dialog-smoke-failed.json'), JSON.stringify({ checks, telemetry }, null, 2)); process.exitCode = 1; });
