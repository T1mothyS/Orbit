import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { base, endpoint, input, list, main, other, prepare, readyComposer } from './conversation-fixture';
import { diagnosticScreenshot } from './visual-check';

const album = base + '/assistant?conversation=' + other.id;
const requests = base + '/api/orbit/requests';
const prompt = '周末去看相册';
const send = (page: Page) => page.getByRole('button', { name: '发送', exact: true });
const uncertain = (page: Page) => page.getByRole('alert').filter({ hasText: '发送结果暂未确认' });
type Entry = { id: string; conversationId: string; text: string; state: string };

async function setup(page: Page, context: BrowserContext, width: number) {
  const { writes, errors } = await prepare(page, context, width);
  await readyComposer(page);
  await page.route(endpoint, route => route.fulfill({
    json: route.request().method() === 'GET' ? list : { conversation: { id: 'home', title: prompt, is_main: 0 } },
  }));
  const submitted: Entry[] = [];
  const capture = (body: Record<string, string>) => {
    const row = { id: body.requestId, conversationId: body.conversationId, text: body.text, state: 'completed' };
    submitted.push(row);
    return row;
  };
  return { writes, errors, submitted, capture };
}

for (const [caseName, width] of [
  ['missing', 320], ['partial', 390], ['different ID', 1440], ['different conversation', 430], ['negative', 768],
] as const) {
  test('a ' + caseName + ' queue receipt preserves the draft and the original request ID', async ({ page, context }) => {
    const { errors, submitted, capture } = await setup(page, context, width);
    await page.route(requests, route => {
      const row = capture(route.request().postDataJSON());
      if (submitted.length > 1) return route.fulfill({ status: 202, json: { request: row } });
      const request = caseName === 'different ID' ? { ...row, id: 'another' }
        : caseName === 'different conversation' ? { ...row, conversationId: main.id } : row;
      return route.fulfill({ status: caseName === 'partial' ? 206 : 202,
        json: caseName === 'missing' ? {} : { request, success: caseName !== 'negative' } });
    });
    await page.goto(album);
    await input(page).fill(prompt);
    await send(page).click();
    await expect(uncertain(page)).toBeVisible();
    await expect(input(page)).toHaveValue(prompt);
    if (width === 320) await diagnosticScreenshot(page, { path: test.info().outputPath('message-320.png'), animations: 'disabled' });
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(send(page)).toBeEnabled();
    expect(submitted).toHaveLength(1);
    await send(page).click();
    await expect(input(page)).toHaveValue('');
    await expect(uncertain(page)).toHaveCount(0);
    expect(submitted).toHaveLength(2);
    expect(submitted[0]).toEqual({ id: expect.stringMatching(/^[a-f0-9-]{36}$/), conversationId: other.id, text: prompt, state: 'completed' });
    expect(submitted[1]).toEqual(submitted[0]);
    expect(errors).toEqual([]);
  });
}

test('a Home submission keeps its original line on an unresolved message receipt', async ({ page, context }) => {
  const { errors, writes, submitted, capture } = await setup(page, context, 390);
  await page.route(requests, route => {
    const request = capture(route.request().postDataJSON());
    return route.fulfill({ status: 202, json: { request: { ...request, text: '并非这条消息' } } });
  });
  await page.goto(base + '/');
  const field = page.locator('.home-composer input');
  await field.fill(prompt);
  await field.press('Enter');
  await expect(uncertain(page)).toBeVisible();
  await expect(field).toHaveValue(prompt);
  expect(writes).toEqual(['POST /api/orbit/conversations', 'POST /api/orbit/requests']);
  expect(submitted[0].conversationId).toBe('home');
  expect(errors).toEqual([]);
});

test('a lost message reply is confirmed by a matching read without erasing newer input', async ({ page, context }) => {
  const { errors, submitted, capture } = await setup(page, context, 1440);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let verifying = false;
  await page.route(requests, route => {
    capture(route.request().postDataJSON());
    return route.abort();
  });
  await page.route(requests + '?*', async route => {
    if (!submitted.length) return route.fulfill({ json: { requests: [] } });
    verifying = true;
    await gate;
    return route.fulfill({ json: { requests: submitted } });
  });
  await page.goto(album);
  await input(page).fill(prompt);
  try {
    await send(page).click();
    await expect.poll(() => verifying).toBe(true);
    await input(page).fill('下一条草稿');
    await expect(send(page)).toBeDisabled();
  } finally { release(); }
  await expect(send(page)).toBeEnabled();
  await expect(uncertain(page)).toHaveCount(0);
  await expect(page.getByRole('alert').filter({ hasText: /fetch|发送失败/i })).toHaveCount(0);
  await expect(input(page)).toHaveValue('下一条草稿');
  expect(submitted).toHaveLength(1);
  expect(errors).toEqual([]);
});

test('a confirmed queue entry stays accepted when refreshing its timeline fails', async ({ page, context }) => {
  const { errors, submitted, capture } = await setup(page, context, 1440);
  await page.route(requests, route => route.fulfill({ status: 202, json: { request: capture(route.request().postDataJSON()) } }));
  await page.route(requests + '?*', route => submitted.length
    ? route.fulfill({ status: 503, json: { error: '暂不可读' } }) : route.fallback());
  await page.goto(album);
  await input(page).fill(prompt);
  await send(page).click();
  await expect(input(page)).toHaveValue('');
  await expect(page.getByText(/状态暂时无法刷新|暂时无法更新对话|正在重新连接/).first()).toBeVisible();
  await expect(uncertain(page)).toHaveCount(0);
  expect(submitted).toHaveLength(1);
  expect(errors).toEqual([]);
});

test('a different conversation cannot replace the unresolved request ID of the original draft', async ({ page, context }) => {
  const { errors, submitted, capture } = await setup(page, context, 1440);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(requests, async route => {
    const request = capture(route.request().postDataJSON());
    if (submitted.length > 1) return route.fulfill({ status: 202, json: { request } });
    await gate;
    return route.abort();
  });
  await page.goto(album);
  await input(page).fill(prompt);
  try {
    await send(page).click();
    await expect.poll(() => submitted.length).toBe(1);
    await page.getByRole('button', { name: 'Orbit（主对话）' }).click();
    await expect(input(page)).toHaveValue('');
  } finally { release(); }
  await input(page).fill('第二条独立消息');
  await expect(send(page)).toBeEnabled();
  await expect(uncertain(page)).toHaveCount(0);
  await send(page).click();
  await expect(input(page)).toHaveValue('');
  await page.getByRole('button', { name: other.title, exact: true }).click();
  await expect(input(page)).toHaveValue(prompt);
  await expect(uncertain(page)).toBeVisible();
  await uncertain(page).getByRole('button', { name: '关闭提示' }).press('Enter');
  await expect(uncertain(page)).toHaveCount(0);
  await expect(input(page)).toBeFocused();
  await expect(input(page)).toHaveValue(prompt);
  await send(page).click();
  await expect(input(page)).toHaveValue('');
  expect(submitted.map(row => row.conversationId)).toEqual([other.id, main.id, other.id]);
  expect(submitted[1].id).not.toBe(submitted[0].id);
  expect(submitted[2]).toEqual(submitted[0]);
  expect(errors).toEqual([]);
});
