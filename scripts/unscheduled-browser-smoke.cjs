// Synthetic browser acceptance only; never contacts a live backend.
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), http = require('node:http');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const out = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'unscheduled-browser-'));
const server = http.createServer((req, res) => {
  const pathname = new URL(req.url, 'http://local').pathname;
  let file = path.resolve('dist', '.' + pathname);
  if (!file.startsWith(path.resolve('dist') + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.resolve('dist/index.html');
  res.setHeader('Content-Type', { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml' }[path.extname(file)] || 'application/octet-stream'); res.end(fs.readFileSync(file));
});
(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const channel = process.env.ORBIT_BROWSER_CHANNEL || 'msedge';
  const browser = await chromium.launch({ channel, headless: true });
  console.log('Suspended task browser', channel, browser.version(), 'evidence', out);
  const errors = [];
  try {
    for (const [width, height] of [[390,844], [430,932], [768,1024], [1440,900]]) {
      const context = await browser.newContext({ viewport: { width, height } });
      await context.addInitScript(() => localStorage.setItem('aicalendar_token', 'synthetic-only'));
      let fail = false;
      const toggles = [], edits = [];
      const rows = [false, true].map((done, i) => ({ id: 'test-' + i, title: i ? '已完成合成待办' : '长标题中文与Emoji📅'.repeat(15), type: 'todo', calendar_id: 'personal', start_time: '2020-01-01T09:00:00', all_day: false, is_unscheduled: true, is_completed: done, category: 'other', priority: 'medium', notes: '检索备注', is_repeated: false, reminders: [], created_at: '2020-01-01T00:00:00Z', updated_at: '2020-01-01T00:00:00Z' }));
      await context.route('**/*', async route => {
        const u = new URL(route.request().url()); if (u.origin !== base) return route.abort();
        if (!u.pathname.startsWith('/api/')) return route.continue();
        let body = { schedules: [], tasks: [], notifications: [], items: [], reports: [], messages: [], users: [] };
        if (u.pathname === '/api/auth/me') body = { user: { id: 'synthetic', email: 'test@example.invalid', role: 'user' } };
        if (u.pathname === '/api/action-center') {
          body = {
            upcomingDays: Number(u.searchParams.get('upcomingDays')),
            today: [], tomorrow: [], upcoming: [], overdue: [], completedToday: [],
            unscheduled: rows.filter(row => !row.is_completed && row.is_unscheduled).map(row => ({
              id: 'schedule:' + row.id, sourceId: row.id, sourceType: 'schedule', instanceId: null,
              title: row.title, dueAt: row.start_time, allDay: false, status: 'today', priority: row.priority,
              nextAction: '', itemType: 'todo', isUnscheduled: true, completedAt: null, completionId: null, proof: null,
            })),
          };
        }
        if (u.pathname === '/api/schedules/unscheduled') {
          await new Promise(r => setTimeout(r, 150));
          if (fail) return route.fulfill({ status: 503, json: { error: '合成加载错误' } });
          body = { schedules: rows.filter(r => r.is_unscheduled) };
        }
        if (u.pathname.endsWith('/toggle')) {
          const row = rows.find(r => u.pathname === '/api/schedules/' + r.id + '/toggle');
          const { completed } = route.request().postDataJSON() || {};
          toggles.push({ id: row.id, completed, previous: row.is_completed });
          row.is_completed = completed;
          body = { schedule: row };
        }
        const selected = rows.find(r => u.pathname === '/api/schedules/' + r.id);
        if (selected) {
          if (route.request().method() === 'PUT') {
            edits.push(route.request().postDataJSON());
            Object.assign(selected, edits.at(-1));
          }
          body = { schedule: selected, expectedState: 'current' };
        }
        if (u.pathname === '/api/history') body = { completions: [{ id: 'proof', completedAt: '2020-01-01',
          sourceType: 'schedule', sourceId: u.searchParams.get('sourceId'), instanceId: null, reopenedAt: null, note: '合成记录' }] };
        await route.fulfill({ json: body });
      });
      const page = await context.newPage(); page.on('pageerror', e => errors.push(e.message));
      await page.goto(base + '/today');await page.waitForLoadState('networkidle');
      const trigger = page.getByRole('button', { name: '查看全部挂起待办' });
      await trigger.click(); const drawer = page.getByRole('dialog', {name:'无固定期限待办',exact:true});
      await drawer.getByText('已完成合成待办', { exact: true }).waitFor();
      const bounds = await drawer.boundingBox();
      assert(Math.abs(bounds.x + bounds.width / 2 - width / 2) < 2, 'dialog horizontally centered');
      assert(bounds.y >= 0 && bounds.y + bounds.height <= height + 1, 'dialog remains inside viewport');
      if(width>=768)assert(Math.abs(bounds.y + bounds.height / 2 - height / 2) < 2, 'desktop dialog vertically centered');
      await page.mouse.click(3, 2);
      await drawer.waitFor({ state: 'detached' });
      assert(await trigger.evaluate(el => el === document.activeElement));
      await trigger.click();
      await drawer.getByText('已完成合成待办', { exact: true }).waitFor();
      await drawer.getByRole('button', { name: /^设为未完成：/ }).click();
      await drawer.getByRole('combobox',{name:'状态',exact:true}).click();await page.getByRole('option',{name:'未完成（2）',exact:true}).waitFor();await page.keyboard.press('Escape');
      await drawer.getByRole('button', { name: /^标记完成：/ }).last().click();
      await drawer.getByRole('button', { name: /^设为未完成：/ }).waitFor();
      assert.deepEqual(toggles, [
        { id: 'test-1', completed: false, previous: true }, { id: 'test-1', completed: true, previous: false },
      ]);
      await drawer.getByRole('button', { name: /^详情：/ }).last().click();
      await drawer.getByText('2020-01-01：合成记录', { exact: true }).waitFor();
      for (const theme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme: theme });
        await page.waitForFunction(theme => document.documentElement.classList.contains('dark') === (theme === 'dark'), theme);
        await page.evaluate(async () => {
          await document.fonts.ready;
          await Promise.all(document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity)
            .map(a => a.finished.catch(() => {})));
        });
        assert.equal(await drawer.evaluate(el => el.scrollWidth > el.clientWidth + 1), false);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
        await page.screenshot({ path: path.join(out, `${width}-${theme}.png`) });
      }
      await drawer.getByLabel('搜索', { exact: true }).fill('不存在'); await drawer.getByText('没有符合条件的待办').waitFor();
      await drawer.getByLabel('搜索', { exact: true }).fill('');
      await drawer.getByRole('button',{name:/^更多操作：/}).last().click();await page.getByRole('menuitem',{name:'编辑',exact:true}).click();
      const editor = page.getByRole('dialog', { name: '编辑待办', exact: true });
      const suspended = editor.getByRole('radio', { name: '无固定期限', exact: true });
      assert(await suspended.isChecked());
      await editor.getByRole('radio', { name: '指定时间', exact: true }).check();
      assert.equal(await suspended.isChecked(), false);
      await editor.getByRole('button', { name: '选择日期', exact: true }).waitFor();
      assert.equal(await editor.getByRole('textbox', { name: '日期', exact: true }).inputValue(), '');
      assert(await editor.getByRole('button', { name: '保存修改', exact: true }).isDisabled());
      await editor.getByRole('button', { name: '取消', exact: true }).click();
      await page.getByRole('dialog',{name:'放弃未保存的修改？',exact:true}).getByRole('button',{name:'放弃修改',exact:true}).click();
      await editor.waitFor({ state: 'detached' });
      assert.deepEqual(edits, []);
      await drawer.getByRole('combobox',{name:'状态',exact:true}).click();await page.getByRole('option',{name:/^已完成/}).click();
      assert.equal(await drawer.locator('article').count(), 1);
      await drawer.getByRole('combobox',{name:'状态',exact:true}).click();await page.getByRole('option',{name:/^全部/}).click();
      await page.keyboard.press('Escape'); await drawer.waitFor({ state: 'detached' }); assert(await trigger.evaluate(el => el === document.activeElement));
      fail = true; await trigger.click(); await drawer.getByRole('alert').waitFor();
      assert.match(await drawer.getByRole('alert').innerText(), /合成加载错误/);
      assert.doesNotMatch(await drawer.innerText(), /没有符合条件|共 0 项/);
      await page.screenshot({ path: path.join(out, `${width}-error.png`) });
      fail = false; await page.getByRole('button', { name: '重新加载' }).click(); await page.getByText('已完成合成待办', { exact: true }).waitFor();
      await context.close();
    }
    assert.deepEqual(errors, []); console.log('PASS: four viewports, light/dark, history, toggle, edit, empty/error, Escape/focus. Evidence:', out);
  } finally { await browser.close(); server.close(); }
})().catch(e => { console.error(e); server.close(); process.exitCode = 1; });
