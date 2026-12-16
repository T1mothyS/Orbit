import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

const read = (file: string) => readFileSync(file, 'utf8');

test('desktop excludes WidgetKit while Android refresh and renewal remain account-bound', async () => {
  for (const path of ['macos-widget', 'scripts/build-macos-widget.mjs']) assert.equal(existsSync(path), false);
  const hook = read('src/hooks/useTodayWidget.ts');
  const auth = read('src/hooks/useAuth.ts');
  const workflows = readdirSync('.github/workflows').filter(f => /\.ya?ml$/.test(f));
  for (const file of ['electron/main.ts', 'electron/preload.ts', 'electron-builder.yml', 'package.json',
    'scripts/prepare-electron-config.mjs', ...workflows.map(name => '.github/workflows/' + name)]) {
    assert.doesNotMatch(read(file), /macos-widget|OrbitWidgetSync|OrbitToday|today-widget-|orbit-today:|ORBIT_WIDGET_|orbit-widget-group/i, file);
  }
  assert.doesNotMatch(auth + hook, /orbitTodayWidget|today-widget-/);
  assert.match(auth, /androidLogout\(\)/);
  const root = 'android/app/src/main/';
  const manifest = read(root + 'AndroidManifest.xml');
  for (const name of ['.TodayWidget', '.ReminderAlarmReceiver', '.OrbitMessagingService', '@xml/today_widget']) {
    assert.ok(manifest.includes(name), name);
  }
  for (const dir of ['xml', 'layout', 'values', 'values-night']) read(root + 'res/' + dir + '/today_widget.xml');
  read(root + 'java/io/github/t1mothys/orbit/TodayWidget.kt');

  // The sandbox loads a classic script. Static ESM imports would break the entire bridge.
  const preload = ts.transpileModule(read('electron/preload.ts'), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exposed: string[] = [];
  runInNewContext(preload, {
    process: { platform: 'darwin' },
    require: (name: string) => {
      assert.equal(name, 'electron');
      return { contextBridge: { exposeInMainWorld: (key: string) => exposed.push(key) }, ipcRenderer: {} };
    },
  });
  assert.deepEqual(exposed, ['electronAPI']);

  // Execute the real effect with only the browser, React scheduling and native boundary stubbed.
  const code = ts.transpileModule(hook, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  for (const scenario of ['web', 'fresh', 'expired', 'switched', 'unsupported']) {
    const calls: string[] = [];
    let token = 'initial';
    let poll: () => Promise<void> = async () => {};
    const noop = () => {};
    const browser = { addEventListener: noop, removeEventListener: noop, clearInterval: noop,
      setInterval: (fn: () => Promise<void>) => { poll = fn; },
      get orbitTodayWidget() { throw new Error('legacy bridge accessed'); } };
    const modules: Record<string, unknown> = {
      react: { useEffect: (effect: () => void) => effect() },
      './useAuth': { useAuth: () => ({ user: { id: 'a' }, token, isAuthenticated: true }) },
      '../services/android-bridge': {
        isAndroid: () => scenario !== 'web',
        androidCall: async (method: string, params: { accountId: string }) => {
          calls.push(method + ':' + params.accountId);
          if (scenario === 'unsupported') throw new Error('未知 Android 操作');
          return { installed: true, expiresAt: scenario === 'fresh' ? Date.now() + 7200000 : 0 };
        },
      },
    };
    runInNewContext(code + '\nexports.useTodayWidget()', {
      exports: {}, require: (id: string) => modules[id], AbortController, Error, window: browser,
      document: { visibilityState: 'visible', addEventListener: noop, removeEventListener: noop },
      localStorage: { getItem: () => token },
      fetch: async (url: string, init: RequestInit) => {
        calls.push(init.method + ' ' + url);
        if (scenario === 'switched') token = 'changed';
        return { ok: true, json: async () => ({ credential: 'synthetic', expiresAt: Date.now() + 7200000 }) };
      },
    });
    await new Promise(resolve => setImmediate(resolve));
    if (scenario === 'unsupported') await poll();
    const expected = scenario === 'web' ? [] : ['todayWidgetStatus:a'];
    if (scenario === 'fresh') expected.push('todayWidgetRefresh:a');
    if (scenario === 'expired' || scenario === 'switched') expected.push('POST /api/action-center/widget/access');
    if (scenario === 'expired') expected.push('todayWidgetAccess:a');
    assert.deepEqual(calls, expected, scenario);
  }
});
