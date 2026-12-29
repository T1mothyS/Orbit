import { expect, test, type Page, type BrowserContext } from '@playwright/test';
import { base, endpoint, list, prepare, input, other, main } from './conversation-fixture';
import { diagnosticScreenshot } from './visual-check';
import { answerConfirmation } from './confirmation';

const album = base + '/assistant?conversation=album';
const orbit = base + '/assistant?conversation=primary';
const old = '装订资料';
const edited = '装订新的资料';
async function setup(page: Page, context: BrowserContext, width: number, start = album) {
  const { errors, writes } = await prepare(page, context, width);
  let created = false;
  const added = { id: 'new', title: '新内容', is_main: 0 };
  await page.route(endpoint, route => {
    if (route.request().method() === 'POST') {
      created = true;
      return route.fulfill({ json: { conversation: added } });
    }
    return route.fulfill({ json: created ? { conversations: [main, added, other] } : list });
  });
  const plan = { id: 'draft', state: 'pending', revision: 2, warnings: [], operations: [
    { type: 'create', key: '0', title: old, startTime: '2032-10-20T09:00:00', scheduleType: 'event' },
  ] };
  await page.route(base + '/api/ai-schedule/history?*', route => {
    const show = new URL(route.request().url()).searchParams.get('conversationId') === 'album';
    return route.fulfill({ json: { messages: show
      ? [{ id: 'm1', role: 'assistant', type: 'plan', text: '待确认的安排', plan }]
      : [{ id: 'm2', role: 'assistant', text: '主对话中的消息' }] } });
  });
  await page.route(base + '/api/ai-chat/**', route => {
    if (route.request().method() !== 'GET') writes.push(route.request().method());
    return route.abort();
  });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const field = page.locator('.ai-plan-operation-editor').getByRole('textbox', { name: '标题', exact: true });
  const edit = async () => {
    await button('编辑计划项 ' + old).click();
    await expect(field).toHaveValue(old);
    await field.fill(edited);
  };
  await page.goto(start);
  return { button, writes, errors, edit, field };
}

for (const width of [320, 1440]) {
  test('a plan draft survives cancelled conversation navigation at ' + width, async ({ page, context }) => {
    const { button, edit, field, errors, writes } = await setup(page, context, width);
    await input(page).fill('输入舱草稿');
    await edit();
    const switchConversation = async () => {
      if (!(await button('Orbit（主对话）').isVisible())) await button('历史对话').click();
      await button('Orbit（主对话）').click();
    };
    await switchConversation();
    const dialog = page.getByRole('dialog', { name: '放弃未保存的修改？' });
    await expect(dialog).toBeVisible({ timeout: 3500 });
    await expect(dialog).toContainText('计划');
    await diagnosticScreenshot(page, { path: test.info().outputPath('leave-' + width + '.png'), animations: 'disabled' });
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(page).toHaveURL(album);
    if (width === 320) {
      await expect(button('Orbit（主对话）')).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(page.locator('#orbit-history')).toHaveCount(0);
      await expect(button('历史对话')).toBeFocused();
    }
    await expect(field).toHaveValue(edited);
    await expect(input(page)).toHaveValue('输入舱草稿');
    await answerConfirmation(page, true, switchConversation);
    await expect(page).toHaveURL(orbit);
    await expect(page.getByText('主对话中的消息')).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(album);
    await expect(input(page)).toHaveValue('输入舱草稿');
    await expect(field).toHaveCount(0);
    await expect(button('编辑计划项 ' + old)).toBeVisible();
    expect(errors).toEqual([]);
    expect(writes).toEqual([]);
  });
}

test('browser Back and Forward preserve the right conversation until confirmed', async ({ page, context }) => {
  const { edit, field, errors, writes } = await setup(page, context, 1440, orbit);
  await page.locator('#orbit-history').getByText(other.title).click();
  await expect(page).toHaveURL(album);
  await edit();
  const back = () => page.evaluate(() => window.history.back());
  await answerConfirmation(page, false, back);
  await expect(page).toHaveURL(album);
  await expect(field).toHaveValue(edited);
  await answerConfirmation(page, true, back);
  await expect(page).toHaveURL(orbit);
  await page.goForward();
  await expect(page).toHaveURL(album);
  await expect(field).toHaveCount(0);
  expect(errors).toEqual([]);
  expect(writes).toEqual([]);
});

test('a new conversation waits for a decision before creating anything', async ({ page, context }) => {
  const { button, edit, field, errors, writes } = await setup(page, context, 1440);
  await edit();
  const create = () => button('新对话').click();
  await answerConfirmation(page, false, create);
  await expect(field).toHaveValue(edited);
  expect(writes).toEqual([]);
  await answerConfirmation(page, true, create);
  await expect(page).toHaveURL(base + '/assistant?conversation=new');
  expect(writes).toEqual(['POST /api/orbit/conversations']);
  expect(errors).toEqual([]);
});

test('cancelling Forward restores the edit and its forward destination', async ({ page, context }) => {
  const { button, edit, field, errors, writes } = await setup(page, context, 1440);
  await button('Orbit（主对话）').click();
  await expect(page).toHaveURL(orbit);
  await page.goBack();
  await expect(page).toHaveURL(album);
  await edit();
  const forward = () => page.evaluate(() => window.history.forward());
  await answerConfirmation(page, false, forward);
  await expect(page).toHaveURL(album);
  await expect(field).toHaveValue(edited);
  await answerConfirmation(page, true, forward);
  await expect(page).toHaveURL(orbit);
  await expect(page.getByText('主对话中的消息')).toBeVisible();
  expect(errors).toEqual([]);
  expect(writes).toEqual([]);
});

test('a save of the original value guards navigation while sending and awaiting verification', async ({ page, context }) => {
  const { button, field, errors, writes } = await setup(page, context, 1440);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(base + '/api/ai-chat/plans/draft/operations/0', async route => {
    writes.push(route.request().method());
    await gate;
    return route.fulfill({ json: {} });
  });
  const leave = () => button('Orbit（主对话）').click();
  try {
    await button('编辑计划项 ' + old).click();
    await expect(field).toHaveValue(old);
    await button('保存这项').click();
    await expect.poll(() => writes).toEqual(['PATCH']);
    await answerConfirmation(page, false, leave);
    await expect(page).toHaveURL(album);
  } finally { release(); }
  await expect(button('核对修改')).toBeVisible();
  await answerConfirmation(page, false, leave);
  await expect(page).toHaveURL(album);
  await expect(button('核对修改')).toBeVisible();
  expect(writes).toEqual(['PATCH']);
  expect(errors).toEqual([]);
});

test('leaving from the dock guards only unsaved changes in the plan editor', async ({ page, context }) => {
  const { edit, field, errors, writes } = await setup(page, context, 390);
  await edit();
  const dock = page.getByRole('navigation', { name: '产品导航' }).getByRole('button', { name: '日程', exact: true });
  await answerConfirmation(page, false, () => dock.click());
  await expect(field).toHaveValue(edited);
  await field.fill(old);
  await dock.click();
  await expect(page).toHaveURL(base + '/schedule');
  expect(writes).toEqual([]);
  expect(errors).toEqual([]);
});

test('selecting the current thread keeps an unfinished plan without a second history entry', async ({ page, context }) => {
  const { button, edit, field, errors, writes } = await setup(page, context, 1440, orbit);
  await button('相册计划').click();
  await expect(page).toHaveURL(album);
  await edit();
  await button('相册计划').click();
  await expect(field).toHaveValue(edited);
  await expect(page.getByRole('dialog', { name: '放弃未保存的修改？' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /清空当前对话/ })).toBeDisabled();
  await button('对话操作：相册计划').click();
  await expect(page.getByRole('menuitem', { name: /^删除/ })).toBeDisabled();
  await page.keyboard.press('Escape');
  await field.fill(old);
  await expect(button('清空当前对话')).toBeEnabled();
  await page.goBack();
  await expect(page).toHaveURL(orbit);
  expect(errors).toEqual([]);
  expect(writes).toEqual([]);
});

test('clearing both end fields cancels the required-date hint and restoring them allows leaving', async ({ page, context }) => {
  const { button, errors, writes } = await setup(page, context, 1440);
  await button('编辑计划项 ' + old).click();
  const date = page.getByRole('textbox', { name: '结束日期', exact: true });
  const time = page.getByRole('textbox', { name: '结束时间', exact: true });
  const original = await date.inputValue();
  await time.fill('10:30');
  await date.clear();
  await button('保存这项').press('Enter');
  await expect(date).toBeFocused();
  await expect(date).toHaveAccessibleDescription('请输入有效日期（YYYY-MM-DD）');
  await answerConfirmation(page, false, () => button('Orbit（主对话）').click());
  await expect(time).toHaveValue('10:30');
  await time.clear();
  await expect(date).not.toHaveAttribute('aria-invalid', 'true');
  await expect(date).toHaveAccessibleDescription('');
  await date.fill(original);
  await button('Orbit（主对话）').click();
  await expect(page).toHaveURL(orbit);
  expect(writes).toEqual([]);
  expect(errors).toEqual([]);
});

test('the first automatic selection never closes a history drawer the user opened during loading', async ({ page, context }) => {
  const { errors, writes } = await prepare(page, context, 390);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(endpoint, async route => {
    await gate;
    return route.fulfill({ json: list });
  });
  const toggle = page.getByRole('button', { name: '历史对话', exact: true });
  try {
    await page.goto(base + '/assistant');
    await toggle.click();
    await expect(page.locator('#orbit-history')).toBeVisible();
  } finally { release(); }
  await expect(page).toHaveURL(orbit);
  const history = page.locator('#orbit-history');
  await expect(history).toBeVisible();
  await history.getByRole('button', { name: other.title, exact: true }).click();
  await expect(page).toHaveURL(album);
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(input(page)).toBeEnabled();
  expect(writes).toEqual([]);
  expect(errors).toEqual([]);
});
