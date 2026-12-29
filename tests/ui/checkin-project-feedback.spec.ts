import { expect, test, type Page } from '@playwright/test';
import { CHECKIN_DEFAULT } from '../../src/utils/checkin';
import { diagnosticScreenshot } from './visual-check';
import { base, setup } from './home-schedule-fixture';

const path = base + '/api/checkin/projects';
const project = { id: 'r1', projectId: 'walk', timezone: 'Asia/Shanghai', createdAt: '2032-03-01T04:00:00Z',
  effectiveAt: '2032-03-01T04:00:00Z', config: { ...CHECKIN_DEFAULT, name: '午间散步' } };
const edited = { ...project, id: 'r2', effectiveAt: '2032-03-02T04:00:00Z', config: { ...project.config, name: '晨间散步' } };

async function prepare(page: Page, width = 390) {
  await setup(page.context(), page, width, width === 320 ? 'dark' : 'light');
  const errors: string[] = [], writes: string[] = [];
  page.on('pageerror', error => errors.push(error.name));
  page.on('request', request => {
    if (request.url().startsWith(base + '/api/checkin/') && request.method() !== 'GET') writes.push(request.method());
  });
  return { errors, writes };
}

for (const kind of ['partial', 'wrong-id', 'wrong-week', 'unchanged-version', 'missing-fields', 'network'] as const) {
  test('an unverified project edit keeps its draft until a read-only comparison – ' + kind, async ({ page }) => {
    const { errors, writes } = await prepare(page, kind === 'partial' ? 320 : 390);
    let confirmed = false, reads = 0;
    await page.route(path, route => {
      reads++;
      return route.fulfill({ json: { projects: [confirmed ? edited : project] } });
    });
    await page.route(path + '/walk', route => {
      const data = route.request().postDataJSON();
      expect(data).toMatchObject({ name: edited.config.name, revisionId: project.id });
      if (kind === 'network') return route.abort();
      const json = kind === 'wrong-id' ? { ...edited, projectId: 'reading' }
        : kind === 'wrong-week' ? { ...edited, config: { ...edited.config, weekdays: [2] } }
        : kind === 'unchanged-version' ? { ...edited, id: project.id }
        : kind === 'missing-fields' ? { projectId: project.projectId } : edited;
      return route.fulfill({ status: kind === 'partial' ? 206 : 200, json });
    });
    await page.goto(base + '/checkin?view=projects');
    await page.getByRole('button', { name: '编辑项目：午间散步' }).click();
    const panel = page.getByRole('dialog');
    const name = panel.getByRole('textbox', { name: '项目名称' });
    const save = panel.getByRole('button', { name: '保存项目', exact: true });
    await name.fill(edited.config.name);
    await save.click();
    const check = panel.getByRole('button', { name: '核对项目', exact: true });
    await expect(check).toBeVisible({ timeout: 2400 });
    await expect(name).toHaveValue(edited.config.name);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await name.press('Enter');
    expect(writes).toEqual(['PATCH']);
    if (kind === 'partial') {
      await diagnosticScreenshot(page, { path: test.info().outputPath('checkin-verify-320.png'), animations: 'disabled' });
    }
    const before = reads;
    confirmed = true;
    await check.click();
    await expect(panel.getByText(/当前项目与提交内容一致/)).toBeVisible();
    expect(reads).toBeGreaterThan(before);
    await expect(name).toHaveValue(edited.config.name);
    const close = panel.getByRole('button', { name: '确认一致并关闭', exact: true });
    await expect(close).toBeEnabled();
    await expect(panel.getByText(/项目已变更|结果待核对/)).toHaveCount(0);
    await close.click();
    await expect(panel).toHaveCount(0);
    expect(writes).toEqual(['PATCH']);
    expect(errors).toEqual([]);
  });
}

test('an unconfirmed creation cannot be resolved by the name of another project', async ({ page }) => {
  const { errors, writes } = await prepare(page);
  let reads = 0;
  await page.route(path, route => {
    if (route.request().method() === 'POST') return route.fulfill({ status: 202, json: edited });
    reads++;
    return route.fulfill({ json: { projects: [project] } });
  });
  await page.goto(base + '/checkin?view=projects');
  await page.getByRole('button', { name: '新建项目' }).click();
  const panel = page.getByRole('dialog');
  const name = panel.getByRole('textbox', { name: '项目名称' });
  await name.fill(project.config.name);
  await panel.getByRole('button', { name: '保存项目' }).click();
  const check = panel.getByRole('button', { name: '核对项目', exact: true });
  await expect(check).toBeVisible({ timeout: 2400 });
  await check.click();
  await expect(panel.getByText(/同名项目/)).toBeVisible();
  await expect(panel.getByText(/当前项目与提交内容一致/)).toHaveCount(0);
  await name.press('Enter');
  await expect(name).toHaveValue(project.config.name);
  expect(reads).toBeGreaterThan(1);
  expect(writes).toEqual(['POST']);
  expect(errors).toEqual([]);
});

test('an incomplete status response never unlocks a spurious revision', async ({ page }) => {
  const { errors, writes } = await prepare(page);
  let reads = 0;
  await page.route(path, route => {
    reads++;
    return route.fulfill({ json: { projects: [project] } });
  });
  await page.route(path + '/walk', route => route.fulfill({ status: 206, json: {
    ...edited, config: { ...project.config, status: 'paused' },
  } }));
  await page.goto(base + '/checkin?view=projects');
  const pause = page.getByRole('button', { name: '暂停', exact: true });
  await pause.click();
  const check = page.getByRole('button', { name: '核对项目', exact: true });
  await expect(check).toBeVisible({ timeout: 2400 });
  await expect(pause).toBeDisabled();
  const before = reads;
  await check.click();
  await expect(pause).toBeEnabled();
  expect(reads).toBeGreaterThan(before);
  expect(writes).toEqual(['PATCH']);
  expect(errors).toEqual([]);
});

test('a verified edit can be followed by a separate draft without reusing the prior revision', async ({ page }) => {
  const { errors, writes } = await prepare(page);
  let current = project;
  const revisions: string[] = [];
  await page.route(path, route => route.fulfill({ json: { projects: [current] } }));
  await page.route(path + '/walk', route => {
    const data = route.request().postDataJSON();
    revisions.push(data.revisionId);
    if (revisions.length === 1) {
      current = edited;
      return route.abort();
    }
    current = { ...edited, id: 'r3', config: { ...edited.config, name: data.name } };
    return route.fulfill({ json: current });
  });
  await page.goto(base + '/checkin?view=projects');
  await page.getByRole('button', { name: '编辑项目：午间散步' }).click();
  const panel = page.getByRole('dialog');
  const name = panel.getByRole('textbox', { name: '项目名称' });
  const save = panel.getByRole('button', { name: '保存项目', exact: true });
  await name.fill(edited.config.name);
  await save.click();
  const check = panel.getByRole('button', { name: '核对项目', exact: true });
  await expect(check).toBeVisible({ timeout: 2400 });
  await name.fill('晚间散步');
  await check.click();
  await expect(panel.getByText(/另有修改尚未保存/)).toBeVisible();
  await expect(name).toHaveValue('晚间散步');
  await expect(save).toBeEnabled();
  expect(revisions).toEqual(['r1']);
  await save.click();
  await expect(panel).toHaveCount(0);
  await expect(page.getByRole('button', { name: '编辑项目：晚间散步' })).toBeEnabled();
  expect(writes).toEqual(['PATCH', 'PATCH']);
  expect(revisions).toEqual(['r1', 'r2']);
  expect(errors).toEqual([]);
});

test('a contradictory read cannot verify either outcome of a disconnected project edit', async ({ page }) => {
  const { errors, writes } = await prepare(page);
  let current = project;
  await page.route(path, route => route.fulfill({ json: { projects: [current] } }));
  await page.route(path + '/walk', route => route.abort());
  await page.goto(base + '/checkin?view=projects');
  await page.getByRole('button', { name: '编辑项目：午间散步' }).click();
  const panel = page.getByRole('dialog');
  const name = panel.getByRole('textbox', { name: '项目名称' });
  await name.fill(edited.config.name);
  await panel.getByRole('button', { name: '保存项目' }).click();
  const check = panel.getByRole('button', { name: '核对项目', exact: true });
  await expect(check).toBeVisible({ timeout: 2400 });
  current = { ...edited, id: project.id };
  await check.click();
  await expect(panel.getByText(/同一修订的内容不一致/)).toBeVisible();
  await name.press('Enter');
  await expect(panel.getByText(/当前项目与提交内容一致/)).toHaveCount(0);
  current = project;
  await check.click();
  await expect(panel.getByText(/仍是原修订/)).toBeVisible();
  await expect(check).toHaveCount(0);
  await expect(name).toHaveValue(edited.config.name);
  expect(writes).toEqual(['PATCH']);
  expect(errors).toEqual([]);
});

test('a status check keeps the known project locked until the same revision is coherent', async ({ page }) => {
  const { errors, writes } = await prepare(page);
  let inconsistent = false;
  await page.route(path, route => route.fulfill({ json: { projects: [
    inconsistent ? { ...project, config: { ...project.config, status: 'paused' } } : project,
  ] } }));
  await page.route(path + '/walk', route => route.fulfill({ status: 206, json: {
    ...edited, config: { ...project.config, status: 'paused' },
  } }));
  await page.goto(base + '/checkin?view=projects');
  const pause = page.getByRole('button', { name: '暂停', exact: true });
  await pause.click();
  const check = page.getByRole('button', { name: '核对项目', exact: true });
  await expect(check).toBeEnabled();
  inconsistent = true;
  await check.click();
  await expect(page.getByText(/同一修订的内容不一致/)).toBeVisible({ timeout: 2400 });
  await expect(page.getByRole('button', { name: '恢复', exact: true })).toHaveCount(0);
  await expect(pause).toBeDisabled();
  await expect(check).toBeEnabled();
  inconsistent = false;
  await check.click();
  await expect(pause).toBeEnabled();
  await expect(check).toHaveCount(0);
  await expect(page.getByText(/当前状态为启用/)).toBeVisible();
  expect(writes).toEqual(['PATCH']);
  expect(errors).toEqual([]);
});

for (const prior of [false, true]) {
  test('unverified edits keep their exit guard after reverting the name, previously verified ' + prior, async ({ page }) => {
    const { errors, writes } = await prepare(page);
    let current = project;
    await page.route(path, route => route.fulfill({ json: { projects: [current] } }));
    await page.route(path + '/walk', route => route.abort());
    await page.goto(base + '/checkin?view=projects');
    await page.getByRole('button', { name: '编辑项目：午间散步' }).click();
    const panel = page.getByRole('dialog', { name: '编辑项目', exact: true });
    const name = panel.getByRole('textbox', { name: '项目名称' });
    const save = panel.getByRole('button', { name: '保存项目', exact: true });
    const check = panel.getByRole('button', { name: '核对项目', exact: true });
    const close = panel.getByRole('button', { name: '确认一致并关闭', exact: true });
    if (prior) {
      await name.fill(edited.config.name);
      await save.click();
      await expect(check).toBeEnabled();
      current = edited;
      await check.click();
      await expect(close).toBeEnabled();
    }
    await name.fill('晚间散步');
    await save.click();
    await expect(check).toBeEnabled();
    await name.fill(current.config.name);
    await expect(close).toHaveCount(0, { timeout: 2200 });
    if (prior) await page.keyboard.press('Escape');
    else await panel.getByRole('button', { name: '取消', exact: true }).click();
    const resume = page.getByRole('button', { name: '继续编辑', exact: true });
    await expect(resume).toBeVisible({ timeout: 2200 });
    await resume.click();
    await check.click();
    await expect(panel.getByText(/仍是原修订/)).toBeVisible();
    await expect(check).toHaveCount(0);
    await expect(name).toHaveValue(current.config.name);
    await panel.getByRole('button', { name: '取消', exact: true }).click();
    await expect(panel).toHaveCount(0);
    expect(writes).toEqual(prior ? ['PATCH', 'PATCH'] : ['PATCH']);
    expect(errors).toEqual([]);
  });
}
