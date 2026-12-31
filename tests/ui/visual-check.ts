import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';

// Measurements must not depend on diagnostic screenshots finishing entrance animations.
export async function waitForLayoutMotion(page: Page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.allSettled(document.getAnimations()
      .filter(animation => animation.effect?.getTiming().iterations !== Infinity)
      .map(animation => animation.finished));
  });
}

// Standalone diagnostics never compare pixels. Keep local evidence and retry
// captures. Playwright still records failures and approved baselines separately.
function captureDiagnostics() {
  return process.env.ORBIT_UI_GITHUB_STRICT !== '1'
    || process.env.ORBIT_UI_VISUAL_CANDIDATES === '1'
    || test.info().retry > 0;
}

export async function diagnosticScreenshot(page: Page, options: Parameters<Page['screenshot']>[0]) {
  if (captureDiagnostics()) await page.screenshot(options);
}

// Candidate capture only writes test output. It never updates or approves a baseline.
export async function checkVisual(page: Page, name: string, approved: boolean, fullPage = true) {
  const candidates = process.env.ORBIT_UI_VISUAL_CANDIDATES === '1';
  if (!candidates && (approved || process.env.ORBIT_UI_VISUAL === 'compare')) {
    await expect(page).toHaveScreenshot(name, { fullPage });
    return;
  }
  // Ordinary GitHub runs discard candidate output. Keep explicit capture,
  // retry diagnostics and all approved comparisons (handled above).
  if (!captureDiagnostics()) return;
  const output = test.info().outputPath('candidates', name);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const bytes = await page.screenshot({ path: output, fullPage, animations: 'disabled' });
  const version = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version;
  fs.writeFileSync(output + '.json', JSON.stringify({
    status: 'candidate', comparisonPerformed: false, name, fullPage, version,
    commit: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
    workingTreeDirty: !!execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim(),
    platform: process.platform, architecture: process.arch, node: process.version,
    browser: page.context().browser()?.version(), channel: process.env.ORBIT_BROWSER_CHANNEL || 'playwright-chromium',
    viewport: page.viewportSize(), sha256: createHash('sha256').update(bytes).digest('hex'),
    rendering: await page.evaluate(() => ({ fontFamily: getComputedStyle(document.body).fontFamily, language: document.documentElement.lang, devicePixelRatio })),
  }, null, 2) + '\n');
}
