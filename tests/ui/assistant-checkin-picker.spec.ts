import { expect, test, type Page } from '@playwright/test';
import { CHECKIN_DEFAULT } from '../../src/utils/checkin';
import { fixtureToken } from './auth-fixture';
import { diagnosticScreenshot } from './visual-check';

const base = 'http://127.0.0.1:4187';
const date = '2032-02-29';
const stamp = date + 'T07:00:00Z';
const day = { day: date, today: date, oldest: '2032-02-23', timezone: 'Asia/Shanghai', instances: [], adHoc: [] };
const project = { id: 'revision', projectId: 'reading', createdAt: stamp, effectiveAt: stamp, timezone: day.timezone,
  config: { ...CHECKIN_DEFAULT, name: '午后阅读', fields: ['note'], required: [] } };
const sleeping = { ...project, id: 'paused', projectId: 'pause', config: { ...project.config, name: '已暂停散步', status: 'paused' } };
const projects = { projects: [sleeping, project] };
const dateUrl = base + '/api/checkin/day';
const listUrl = base + '/api/checkin/projects';

async function prepare(page: Page) {
  const errors: string[] = [];
  const token = await fixtureToken(page.context(), 'preview-guards@example.invalid');
  await page.context().addInitScript(t => localStorage.setItem('aicalendar_token', t), token);
  await page.clock.setFixedTime(new Date(stamp));
  page.on('pageerror', error => errors.push(error.name));
  page.on('request', request => {
    if (request.url().startsWith(base + '/api/checkin/') && request.method() !== 'GET') errors.push(request.method());
  });
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    return url.origin !== base || url.pathname === '/api/orbit/requests' || url.pathname === '/api/ai-chat'
      || (url.pathname.startsWith('/api/checkin/') && route.request().method() !== 'GET') ? route.abort() : route.continue();
  });
  await page.route(dateUrl, route => route.fulfill({ json: day }));
  await page.route(listUrl, route => route.fulfill({ json: projects }));
  return errors;
}

async function open(page: Page) {
  await page.goto(base + '/assistant');
  await page.getByLabel('AI 助手输入框', { exact: true }).fill('/checkin');
  await page.getByRole('option', { name: /打卡/ }).click();
  const panel = page.getByRole('dialog', { name: '随手记录', exact: true });
  await expect(panel).toBeVisible();
  return { panel, next: panel.getByRole('button', { name: '继续', exact: true }) };
}

for (const kind of ['partial', 'previous day', 'invalid project', 'reconnect'] as const) {
  test('the assistant check-in picker rejects an incomplete selection – ' + kind, async ({ page }) => {
    await page.setViewportSize({ width: kind === 'partial' ? 320 : 390, height: 760 });
    const errors = await prepare(page);
    let failed = true;
    const list = kind === 'partial' || kind === 'invalid project';
    await page.route(list ? listUrl : dateUrl, route => {
      if (!failed) return route.fallback();
      if (kind === 'reconnect') return route.fulfill({ status: 503, json: { error: '今日不可用' } });
      const data = kind === 'previous day' ? { ...day, day: '2032-02-28' }
        : kind === 'partial' ? projects : { projects: [{ ...project, id: '' }] };
      return route.fulfill({ status: kind === 'partial' ? 206 : 200, json: data });
    });
    const { panel, next } = await open(page);
    const retry = panel.getByRole('button', { name: '重试', exact: true });
    await expect(retry).toBeVisible({ timeout: 2200 });
    await expect(next).toHaveCount(0);
    if (kind === 'partial') {
      await diagnosticScreenshot(page, { path: test.info().outputPath('assistant-picker-320.png'), animations: 'disabled' });
    }
    failed = false;
    if (kind === 'reconnect') await page.evaluate(() => window.dispatchEvent(new Event('online')));
    else await retry.click();
    await expect(next).toBeEnabled({ timeout: 2800 });
    await expect(panel.getByRole('combobox')).toContainText('午后阅读');
    await next.click();
    await expect(page.getByRole('dialog', { name: '午后阅读', exact: true })).toBeVisible();
    expect(errors).toEqual([]);
  });
}

for (const reason of ['project change', 'creation cancelled'] as const) {
  test('the assistant check-in picker waits for new data after ' + reason, async ({ page }) => {
    const errors = await prepare(page);
    let held = false, release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const nextProject = { ...project, projectId: 'swimming', config: { ...project.config, name: '清晨游泳' } };
    await page.route(listUrl, async route => {
      if (!held) return route.fallback();
      await gate;
      await route.fulfill({ json: { projects: [nextProject] } });
    });
    const { panel, next } = await open(page);
    await expect(next).toBeEnabled();
    held = true;
    try {
      if (reason === 'project change') await page.evaluate(() => window.dispatchEvent(new Event('orbit:data-change')));
      else {
        await panel.getByRole('button', { name: /新建打卡项目/ }).click();
        await page.getByRole('dialog', { name: '新建打卡项目' }).getByRole('button', { name: '取消' }).click();
      }
      await expect(panel.getByText('正在读取打卡项目…')).toBeVisible({ timeout: 2400 });
      await expect(next).toHaveCount(0);
      release();
      await expect(next).toBeEnabled();
      await expect(panel.getByRole('combobox')).toContainText('清晨游泳');
      expect(errors).toEqual([]);
    } finally { release(); }
  });
}

async function reselect(page: Page, history = false) {
  await page.setViewportSize({ width: 320, height: 700 });
  const errors = await prepare(page);
  const other = { ...project, projectId: 'swimming', id: 'r2', config: { ...project.config, name: '清晨游泳' } };
  let rows = [project, other];
  await page.route(listUrl, route => route.fulfill({ json: { projects: rows } }));
  if (history) {
    await page.goto(base + '/checkin?view=history');
    await page.getByRole('button', { name: '随手补录', exact: true }).click();
  } else await open(page);
  const panel = page.getByRole('dialog', { name: history ? '随手补录' : '随手记录', exact: true });
  const next = panel.getByRole('button', { name: '继续', exact: true });
  const select = panel.getByRole('combobox', { name: '选择打卡项目' });
  await select.click();
  await page.getByRole('option', { name: '清晨游泳' }).click();
  await expect(select).toContainText('清晨游泳');
  rows = [project];
  await page.evaluate(() => window.dispatchEvent(new Event('orbit:data-change')));
  await expect(panel.getByText('原项目已不可用，请重新选择。')).toBeVisible({ timeout: 2400 });
  await expect(next).toHaveCount(0);
  await expect(select).toHaveAccessibleDescription('原项目已不可用，请重新选择。');
  await diagnosticScreenshot(page, { path: test.info().outputPath(history ? 'history-reselect-320.png' : 'assistant-reselect-320.png'), animations: 'disabled' });
  await select.click();
  await page.getByRole('option', { name: '午后阅读' }).click();
  await expect(next).toBeEnabled();
  await expect(select).toContainText('午后阅读');
  await expect(panel.getByText('原项目已不可用，请重新选择。')).toHaveCount(0);
  expect(errors).toEqual([]);
}

test('a deliberate project selection never switches to another target on refresh', async ({ page }) => {
  await reselect(page);
});

test('the history picker also requires reselecting a project removed during refresh', async ({ page }) => {
  await reselect(page, true);
});

for (const remains of [true, false]) {
  test('the explicit selection survives cancelling a new project, still available ' + remains, async ({ page }) => {
    const errors = await prepare(page);
    const other = { ...project, projectId: 'swimming', id: 'r2', config: { ...project.config, name: '清晨游泳' } };
    let rows = [project, other], reads = 0;
    await page.route(listUrl, route => {
      reads++;
      return route.fulfill({ json: { projects: rows } });
    });
    const { panel, next } = await open(page);
    const select = panel.getByRole('combobox', { name: '选择打卡项目' });
    await select.click();
    await page.getByRole('option', { name: '清晨游泳' }).click();
    await expect(select).toContainText('清晨游泳');
    const before = reads;
    await panel.getByRole('button', { name: /新建打卡项目/ }).click();
    if (!remains) rows = [project];
    await page.getByRole('dialog', { name: '新建打卡项目' }).getByRole('button', { name: '取消' }).click();
    await expect.poll(() => reads).toBeGreaterThan(before);
    if (remains) {
      await expect(select).toContainText('清晨游泳', { timeout: 2400 });
      await expect(next).toBeEnabled();
    } else {
      await expect(select).toHaveAccessibleDescription('原项目已不可用，请重新选择。', { timeout: 2400 });
      await expect(next).toHaveCount(0);
    }
    expect(errors).toEqual([]);
  });
}

test('a selection that disappeared still requires a choice when its project returns', async ({ page }) => {
  const errors = await prepare(page);
  const other = { ...project, projectId: 'swimming', id: 'r2', config: { ...project.config, name: '清晨游泳' } };
  let rows = [project, other];
  await page.route(listUrl, route => route.fulfill({ json: { projects: rows } }));
  const { panel, next } = await open(page);
  const select = panel.getByRole('combobox');
  await select.click();
  await page.getByRole('option', { name: '清晨游泳' }).click();
  await expect(select).toContainText('清晨游泳');
  rows = [];
  await page.evaluate(() => window.dispatchEvent(new Event('orbit:data-change')));
  await expect(panel.getByText('先启用一个打卡项目。')).toBeVisible();
  rows = [project, other];
  await page.evaluate(() => window.dispatchEvent(new Event('orbit:data-change')));
  await expect(select).toHaveAccessibleDescription('原项目已不可用，请重新选择。', { timeout: 2400 });
  await expect(next).toHaveCount(0);
  await select.click();
  await page.getByRole('option', { name: '清晨游泳' }).click();
  await expect(select).toContainText('清晨游泳');
  await expect(next).toBeEnabled();
  expect(errors).toEqual([]);
});

test('the assistant picker ignores a superseded project response', async ({ page }) => {
  const errors = await prepare(page);
  let release!: () => void, settled = false;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let slow: import('@playwright/test').Request | undefined;
  const observe = (request: import('@playwright/test').Request) => { if (request === slow) settled = true; };
  page.on('requestfinished', observe);
  page.on('requestfailed', observe);
  let stage = 0;
  await page.route(listUrl, async route => {
    if (!stage) return route.fallback();
    const title = stage === 1 ? '旧项目' : '新项目';
    if (stage === 1) {
      slow = route.request();
      await gate;
    }
    await route.fulfill({ json: { projects: [{ ...project, id: title, config: { ...project.config, name: title } }] } });
  });
  try {
    const { panel, next } = await open(page);
    const select = panel.getByRole('combobox');
    await expect(select).toContainText('午后阅读');
    stage = 1;
    await page.evaluate(() => window.dispatchEvent(new Event('orbit:data-change')));
    await expect.poll(() => !!slow).toBe(true);
    await expect(next).toHaveCount(0);
    stage = 2;
    await page.evaluate(() => window.dispatchEvent(new Event('orbit:data-change')));
    await expect(select).toContainText('新项目');
    release();
    await expect.poll(() => settled).toBe(true);
    await expect(select).toContainText('新项目');
    await expect(next).toBeEnabled();
    expect(errors).toEqual([]);
  } finally { release(); }
});
