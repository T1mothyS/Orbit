import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { createTemporaryFixture } from '../scripts/temporary-fixture.js';

// Use a fresh module cache. The positive control prevents a changed TS resolver
// or an ineffective loader from turning an import regression into a passing test.
for (const { title, entries, blocked } of [
  { title: 'connection setup does not evaluate account queries', entries: ['database/connection'], blocked: 'database/queries/credentials' },
  { title: 'library reads do not load experience commands', entries: ['library-service'], blocked: 'experience-service' },
  { title: 'statistics and calendar context do not load the notification scheduler',
    entries: ['activity-reports', 'orbit-schedule-context', 'orbit-proactive'], blocked: 'notification-scheduler' },
  { title: 'standalone HTML renderers do not load the report dispatcher',
    entries: ['daily-report-markdown', 'library-markdown'], blocked: 'markdown-renderer' },
]) {
  test(title, () => {
    const url = (name: string) => new URL('./' + name + '.ts', import.meta.url).href;
    const hook = `
      export async function resolve(specifier, context, next) {
        const result = await next(specifier, context);
        if (result.url.split('?')[0] === ${JSON.stringify(url(blocked))}) {
          throw new Error('Unwanted runtime dependency: ${blocked}');
        }
        return result;
      }
    `;
    const script = `
      import { register } from 'node:module';
      import assert from 'node:assert/strict';
      import fs from 'node:fs';
      register(${JSON.stringify('data:text/javascript,' + encodeURIComponent(hook))});
      await assert.rejects(import(${JSON.stringify(url(blocked))}), /Unwanted runtime dependency/);
      for (const entry of ${JSON.stringify(entries.map(url))}) await import(entry);
      assert.deepEqual(fs.readdirSync(process.env.DATA_DIR), []);
    `;
    const child = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], {
      encoding: 'utf8', timeout: 30_000,
      env: {
        PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
        NODE_ENV: 'test', APP_ENV: 'development', DATA_DIR: createTemporaryFixture('orbit-composition-'),
      },
    });
    assert.ifError(child.error);
    assert.equal(child.status, 0, child.stderr);
  });
}

test('the shared escape contract preserves the published and library renderers', async () => {
  const { escapeHtml } = await import('./html-escape.js');
  const old = await import('./markdown-renderer.js');
  const library = await import('./library-markdown.js');
  const reports = await import('./daily-report-markdown.js');
  assert.equal(old.escapeHtml, escapeHtml);
  assert.equal(escapeHtml("<span title=\"'\">&"), '&lt;span title=&quot;&#39;&quot;&gt;&amp;');
  const content = '合成内容 <script> & <img>\n\n**核对**';
  for (const render of [library.renderLibraryMarkdown, reports.renderDailyReportMarkdown, old.renderMarkdown]) {
    const result = render(content);
    assert.match(result, /&lt;script&gt;/);
    assert.match(result, /&amp;/);
    assert.doesNotMatch(result, /<script>|<img>|&amp;lt;/);
  }
});
