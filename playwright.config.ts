import { defineConfig } from '@playwright/test';
import os from 'node:os';
import path from 'node:path';
import { uiTestDir, uiTestPatterns, uiTestScope } from './scripts/ui-test-scope.mjs';

// Browser tests never boot the production API, load .env or open a business database.
const scope = uiTestScope(process.env.ORBIT_UI_SCOPE, !!process.env.CI);
export default defineConfig({
  testDir: uiTestDir,
  ...uiTestPatterns(scope),
  timeout: 30_000,
  fullyParallel: true,
  globalSetup: scope === 'gallery' ? undefined : './tests/ui/auth-fixture.ts',
  workers: 2,
  forbidOnly: !!process.env.CI,
  updateSnapshots: 'none',
  retries: process.env.CI ? 1 : 0,
  reporter: [['list']],
  outputDir: process.env.ORBIT_UI_QA_DIR || path.join(os.tmpdir(), 'orbit-ui-tests'),
  snapshotPathTemplate: '{testDir}/baselines/{platform}/{projectName}/{arg}{ext}',
  expect: { toHaveScreenshot: { threshold: 0.2, maxDiffPixelRatio: 0.002, animations: 'disabled' } },
  use: {
    baseURL: 'http://127.0.0.1:4196',
    browserName: 'chromium',
    channel: process.env.ORBIT_BROWSER_CHANNEL || undefined,
    // Keep failure traces and DOM snapshots without continuously encoding frames.
    trace: process.env.ORBIT_UI_GITHUB_STRICT === '1'
      ? { mode: 'retain-on-failure', screenshots: false }
      : 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: [...(scope !== 'app' ? [{
    command: 'npm run dev:ui',
    url: 'http://127.0.0.1:4196/dev/ui',
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  }] : []), ...(scope !== 'gallery' ? [{
    command: 'node --import tsx scripts/orbit-ui-preview.ts 4187 --iteration --account-ui --checkin-ui --phase3bc-preview',
    url: 'http://127.0.0.1:4187/api/health',
    gracefulShutdown: { signal: 'SIGTERM' as const, timeout: 5000 },
    reuseExistingServer: false,
    timeout: 60_000,
  }, {
    // Real login retries need their own rate-limit bucket, independent of fixture authentication.
    command: 'node --import tsx scripts/orbit-ui-preview.ts 4188',
    url: 'http://127.0.0.1:4188/api/health',
    gracefulShutdown: { signal: 'SIGTERM' as const, timeout: 5000 },
    reuseExistingServer: false,
    timeout: 60_000,
  }] : [])],
});
