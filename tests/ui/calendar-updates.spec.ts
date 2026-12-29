import { test, expect } from '@playwright/test';
import { base, day, entry, list, setup, url } from './calendar-fixture';
import { checkAlert } from './contrast';

for (const key of ['Enter', 'Space']) {
  test('the agenda completion button handles its own ' + key + ' without opening details', async ({ context, page }) => {
    await setup(context, page);
    let current = { ...entry };
    const writes: unknown[] = [];
    await page.route(list, route => route.fulfill({ json: { schedules: [current] } }));
    await page.route(url + '/toggle', route => {
      writes.push(route.request().postDataJSON());
      current = { ...current, is_completed: !current.is_completed };
      return route.fulfill({ json: { schedule: current } });
    });
    await page.goto(base + '/schedule?date=' + day);
    const card = page.locator('[data-schedule-id="book"]');
    const complete = card.getByRole('button', { name: '标记完成', exact: true });
    const reopen = card.getByRole('button', { name: '标记未完成', exact: true });
    await complete.press(key);
    await expect(page.getByRole('dialog', { name: entry.title })).toHaveCount(0);
    await expect(reopen).toBeFocused();
    await reopen.press(key);
    await expect(complete).toBeFocused();
    await expect(page.getByRole('dialog', { name: entry.title })).toHaveCount(0);
    expect(writes).toEqual([{ completed: true }, { completed: false }]);
  });
}

test('calendar state is checked after an uncertain mutation and a failed read cannot unlock replay', async ({ context, page }) => {
  await setup(context, page, 320);
  const sent: unknown[] = [];
  let reads = 0;
  await page.route(list, route => {
    if (++reads === 2) return route.fulfill({ status: 503, json: { error: '暂时无法核对' } });
    return route.fulfill({ json: { schedules: [{ ...entry, is_completed: reads > 2 }] } });
  });
  await page.route(url + '/toggle', route => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({ json: { schedule: { ...entry, id: 'other', is_completed: true } } });
  });
  await page.goto(base + '/schedule?date=' + day);
  const card = page.locator('[data-schedule-id="book"]');
  const complete = card.getByRole('button', { name: '标记完成', exact: true });
  await complete.click();
  await expect.poll(() => reads).toBe(2);
  await expect(page.locator('[data-schedule-id="other"]')).toHaveCount(0);
  await expect(complete).toBeDisabled();
  const retry = page.getByRole('alert').filter({ hasText: '暂时无法核对' }).getByRole('button', { name: '重新加载' });
  await expect(retry).toBeInViewport({ ratio: 1 });
  await retry.click();
  await expect(card.getByRole('button', { name: '标记未完成', exact: true })).toBeEnabled();
  expect(reads).toBe(3);
  expect(sent).toEqual([{ completed: true }]);
});

test('a linked calendar detail submits the state shown in that dialog, not the older row', async ({ context, page }) => {
  await setup(context, page, 768);
  const writes: unknown[] = [];
  await page.route(list, route => route.fulfill({ json: { schedules: [entry] } }));
  await page.route(url, route => route.fulfill({ json: { schedule: { ...entry, is_completed: true } } }));
  await page.route(url + '/toggle', route => {
    writes.push(route.request().postDataJSON());
    return route.fulfill({ json: { schedule: entry } });
  });
  await page.goto(base + '/schedule?date=' + day + '&schedule=book');
  const dialog = page.getByRole('dialog', { name: entry.title });
  await dialog.getByRole('button', { name: '标记未完成', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('[data-schedule-id="book"]').getByRole('button', { name: '标记完成', exact: true })).toBeVisible();
  expect(writes).toEqual([{ completed: false }]);
});

test('a calendar delete ends the old confirmation when a disconnected reply cannot be checked', async ({ context, page }) => {
  await setup(context, page, 390);
  let reads = 0, deletes = 0;
  await page.route(list, route => {
    if (++reads === 2) return route.fulfill({ status: 503, json: { error: '列表读取中断' } });
    return route.fulfill({ json: { schedules: reads === 1 ? [entry] : [] } });
  });
  await page.route(url, route => {
    expect(route.request().method()).toBe('DELETE');
    deletes++;
    return route.abort();
  });
  await page.goto(base + '/schedule?date=' + day);
  const card = page.locator('[data-schedule-id="book"]');
  await card.press('Enter');
  const detail = page.getByRole('dialog', { name: entry.title });
  const remove = detail.getByRole('button', { name: '删除', exact: true });
  const prompt = page.getByRole('dialog', { name: '删除日程？' });
  await remove.click();
  await prompt.getByRole('button', { name: '取消' }).click();
  expect(deletes).toBe(0);
  await remove.click();
  await prompt.getByRole('button', { name: '删除日程', exact: true }).click();
  await expect.poll(() => reads).toBe(2);
  await expect(prompt).toHaveCount(0);
  await expect(detail).toHaveCount(0);
  const alert = page.getByRole('alert').filter({ hasText: '列表读取中断' });
  await expect(alert).toContainText('操作结果尚未确认');
  await expect(card).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(card).toHaveCount(0);
  await expect(alert).toHaveCount(0);
  expect([reads, deletes]).toEqual([3, 1]);
});

test('a calendar action handles repeated activation once while waiting and keeps keyboard focus', async ({ context, page }) => {
  await setup(context, page, 390);
  const writes: unknown[] = [];
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route(list, route => route.fulfill({ json: { schedules: [entry] } }));
  await page.route(url + '/toggle', async route => {
    writes.push(route.request().postDataJSON());
    await held;
    return route.fulfill({ json: { schedule: { ...entry, is_completed: true } } });
  });
  await page.goto(base + '/schedule?date=' + day);
  const card = page.locator('[data-schedule-id="book"]');
  const complete = card.getByRole('button', { name: '标记完成', exact: true });
  try {
    await complete.press('Enter');
    await expect.poll(() => writes.length).toBe(1);
    await expect(complete).toBeDisabled();
    await expect(complete).toBeFocused();
    await page.keyboard.press('Space');
    await page.keyboard.press('Enter');
  } finally {
    release();
  }
  await expect(card.getByRole('button', { name: '标记未完成', exact: true })).toBeFocused();
  await expect(page.getByRole('dialog', { name: entry.title })).toHaveCount(0);
  expect(writes).toEqual([{ completed: true }]);
});

for (const action of ['complete', 'remove']) {
  test('calendar refusal is shown once at the active ' + action + ' control', async ({ context, page }) => {
    await setup(context, page, 390);
    let writes = 0, reads = 0;
    const message = '请在周期提醒页面修改';
    await page.route(list, route => {
      reads++;
      return route.fulfill({ json: { schedules: [entry] } });
    });
    await page.route(action === 'remove' ? url : url + '/toggle', route => {
      writes++;
      return route.fulfill({ status: 400, json: { error: message } });
    });
    await page.goto(base + '/schedule?date=' + day);
    const card = page.locator('[data-schedule-id="book"]');
    await card.press('Enter');
    const detail = page.getByRole('dialog', { name: entry.title });
    const prompt = page.getByRole('dialog', { name: '删除日程？' });
    const button = detail.getByRole('button', { name: action === 'remove' ? '删除' : '标记完成', exact: true });
    await button.click();
    if (action === 'remove') await prompt.getByRole('button', { name: '删除日程', exact: true }).click();
    const feedback = (action === 'remove' ? prompt : detail).getByRole('alert');
    await expect(feedback).toHaveText(message);
    await expect(feedback).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole('alert')).toHaveCount(1);
    if (action === 'complete') await checkAlert(feedback, 'calendar action');
    if (action === 'remove') await prompt.getByRole('button', { name: '取消' }).click();
    await expect(button).toBeEnabled();
    await expect(button).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(detail).toHaveCount(0);
    await expect(page.getByRole('alert')).toHaveCount(0);
    expect([reads, writes]).toEqual([1, 1]);
  });
}

test('calendar does not reuse a delete confirmation after rereading an item with new details', async ({ context, page }) => {
  await setup(context, page, 390);
  let reads = 0, removes = 0;
  await page.route(list, route => {
    reads++;
    return route.fulfill({ json: { schedules: [{ ...entry, location: reads > 1 ? '新馆' : '图书馆' }] } });
  });
  await page.route(url, route => {
    removes++;
    return route.abort();
  });
  await page.goto(base + '/schedule?date=' + day);
  const card = page.locator('[data-schedule-id="book"]');
  await card.press('Enter');
  const detail = page.getByRole('dialog', { name: entry.title });
  await detail.getByRole('button', { name: '删除', exact: true }).click();
  const prompt = page.getByRole('dialog', { name: '删除日程？' });
  await prompt.getByRole('button', { name: '删除日程', exact: true }).click();
  await expect.poll(() => reads).toBe(2);
  await expect(prompt).toHaveCount(0);
  await expect(detail).toHaveCount(0);
  await expect(page.getByRole('alert')).toContainText('核对最新日历');
  await card.press('Enter');
  await expect(detail).toContainText('新馆');
  expect(removes).toBe(1);
});

test('calendar action menu sends the visible goal and returns focus to its card', async ({ context, page }) => {
  await setup(context, page, 768);
  const writes: unknown[] = [];
  await page.route(list, route => route.fulfill({ json: { schedules: [entry] } }));
  await page.route(url + '/toggle', route => {
    writes.push(route.request().postDataJSON());
    return route.fulfill({ json: { schedule: { ...entry, is_completed: true } } });
  });
  await page.goto(base + '/schedule?date=' + day);
  const card = page.locator('[data-schedule-id="book"]');
  await card.press('Shift+F10');
  const menu = page.getByRole('menu', { name: entry.title + ' 的日程操作' });
  await menu.getByRole('menuitem', { name: '标记为已完成' }).press('Enter');
  await expect(menu).toHaveCount(0);
  await expect(card.getByRole('button', { name: '标记未完成', exact: true })).toBeVisible();
  await expect(card).toBeFocused();
  expect(writes).toEqual([{ completed: true }]);
});

for (const view of ['日', '周', '月']) {
  test('calendar todo action sends the visible goal in ' + view + '视图', async ({ context, page }) => {
    await setup(context, page, 1440);
    const todo = { ...entry, type: 'todo', end_time: '' };
    const writes: unknown[] = [];
    await page.route(list, route => route.fulfill({ json: { schedules: [todo] } }));
    await page.route(url + '/toggle', route => {
      writes.push(route.request().postDataJSON());
      return route.fulfill({ json: { schedule: { ...todo, is_completed: true } } });
    });
    await page.goto(base + '/schedule?date=' + day);
    await page.getByRole('radio', { name: '切换到' + view + '视图', exact: true }).click();
    const card = page.locator('[data-schedule-id="book"]');
    await card.getByRole('button', { name: /标记.*完成/ }).press('Enter');
    if (view === '日') {
      await expect(card.getByRole('button', { name: '标记待办未完成' })).toBeFocused();
    } else {
      await expect(card).toHaveCount(0);
      await expect(page.getByRole('radio', { name: '切换到' + view + '视图', exact: true })).toBeFocused();
      await page.getByRole('radio', { name: '切换到日视图', exact: true }).press('Enter');
      await expect(card.getByRole('button', { name: '标记待办未完成' })).toBeVisible();
    }
    await expect(page.getByRole('dialog', { name: todo.title })).toHaveCount(0);
    expect(writes).toEqual([{ completed: true }]);
  });
}

for (const source of ['detail', 'day']) {
  test('rechecking one calendar item invalidates a pending confirmation for a changed second item in ' + source, async ({ context, page }) => {
    await setup(context, page, 1440);
    const inline = source === 'day';
    const second = { ...entry, id: 'other', title: '第二项' };
    let reads = 0, deletes = 0, changes = 0;
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route(list, route => {
      const initial = ++reads === 1;
      return route.fulfill({ json: { schedules: [
        { ...entry, all_day: true, type: 'todo', start_time: day, end_time: '', is_completed: !initial },
        initial ? second : { ...second, title: '已改名' },
      ] } });
    });
    await page.route(url + '/toggle', async route => {
      changes++;
      await held;
      return route.abort();
    });
    await page.route(list + '/other', route => {
      if (route.request().method() === 'DELETE') deletes++;
      return route.fulfill({ json: { success: true } });
    });
    await page.goto(base + '/schedule?date=' + day);
    if (inline) await page.getByRole('radio', { name: '切换到日视图', exact: true }).click();
    const card = page.locator('[data-schedule-id="other"]');
    const prompt = page.getByRole('dialog', { name: '删除日程？' });
    try {
      await page.locator('[data-schedule-id="book"]').getByRole('button', { name: /^标记完成/ }).click();
      await expect.poll(() => changes).toBe(1);
      if (inline) {
        await card.getByRole('button', { name: `删除日程 ${day} 12:00 ${second.title}`, exact: true }).click();
      } else {
        await card.press('Enter');
        await page.getByRole('dialog', { name: second.title }).getByRole('button', { name: '删除', exact: true }).click();
      }
      await expect(prompt).toContainText(second.title);
    } finally {
      release();
    }
    await expect(card).toContainText('已改名');
    if (inline) {
      await prompt.getByRole('button', { name: '删除日程', exact: true }).click();
      await expect(page.getByRole('alert')).toContainText('未执行删除');
    }
    await expect(prompt).toHaveCount(0);
    await expect(page.getByRole('dialog', { name: second.title })).toHaveCount(0);
    await expect(card).toContainText('已改名');
    expect([reads, changes, deletes]).toEqual([2, 1, 0]);
  });
}

test('holding Enter across a quick calendar receipt cannot reopen the completed item', async ({ context, page }) => {
  await setup(context, page);
  const writes: unknown[] = [];
  await page.route(list, route => route.fulfill({ json: { schedules: [entry] } }));
  await page.route(url + '/toggle', route => {
    const body = route.request().postDataJSON();
    writes.push(body);
    return route.fulfill({ json: { schedule: { ...entry, is_completed: body.completed } } });
  });
  await page.goto(base + '/schedule?date=' + day);
  const card = page.locator('[data-schedule-id="book"]');
  const complete = card.getByRole('button', { name: '标记完成', exact: true });
  const reopen = card.getByRole('button', { name: '标记未完成', exact: true });
  await complete.focus();
  try {
    await page.keyboard.down('Enter');
    await expect(reopen).toBeEnabled();
    await expect(reopen).toBeFocused();
    await page.keyboard.down('Enter');
  } finally {
    await page.keyboard.up('Enter');
  }
  // Let the second keydown's native activation settle before a new press.
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  expect(writes).toEqual([{ completed: true }]);
  await expect(reopen).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(complete).toBeFocused();
  expect(writes).toEqual([{ completed: true }, { completed: false }]);
});

for (const source of ['detail', 'menu']) {
  test('a calendar ' + source + ' opened before the response uses the confirmed state', async ({ context, page }) => {
    await setup(context, page, 768);
    const writes: unknown[] = [];
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route(list, route => route.fulfill({ json: { schedules: [entry] } }));
    await page.route(url + '/toggle', async route => {
      const body = route.request().postDataJSON();
      writes.push(body);
      await held;
      return route.fulfill({ json: { schedule: { ...entry, is_completed: body.completed } } });
    });
    await page.goto(base + '/schedule?date=' + day);
    const card = page.locator('[data-schedule-id="book"]');
    const complete = card.getByRole('button', { name: '标记完成', exact: true });
    const menu = source === 'menu';
    const overlay = menu ? page.getByRole('menu', { name: /的日程操作$/ }) : page.getByRole('dialog', { name: entry.title });
    const role = menu ? 'menuitem' : 'button';
    try {
      await complete.click();
      await expect.poll(() => writes.length).toBe(1);
      await card.press(menu ? 'Shift+F10' : 'Enter');
      await expect(overlay.getByRole(role, { name: menu ? '标记为已完成' : '标记完成', exact: true })).toBeDisabled();
    } finally {
      release();
    }
    const reopen = overlay.getByRole(role, { name: menu ? '标记为未完成' : '标记未完成', exact: true });
    await expect(reopen).toBeEnabled();
    await reopen.press('Enter');
    await expect(overlay).toHaveCount(0);
    await expect(complete).toBeEnabled();
    expect(writes).toEqual([{ completed: true }, { completed: false }]);
  });
}

test('a calendar receipt predating another read cannot reinstate a vanished row', async ({ context, page }) => {
  await setup(context, page, 768);
  const second = { ...entry, id: 'other', title: '核对另一项' };
  let reads = 0, writes = 0;
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route(list, route => route.fulfill({ json: { schedules: ++reads === 1
    ? [entry, second] : [{ ...second, is_completed: true }] } }));
  await page.route(url + '/toggle', async route => {
    writes++;
    await held;
    return route.fulfill({ json: { schedule: { ...entry, is_completed: true } } });
  });
  await page.route(list + '/other/toggle', route => { writes++; return route.abort(); });
  await page.goto(base + '/schedule?date=' + day);
  const card = page.locator('[data-schedule-id="book"]');
  const other = page.locator('[data-schedule-id="other"]');
  try {
    await card.getByRole('button', { name: '标记完成', exact: true }).click();
    await expect.poll(() => writes).toBe(1);
    await other.getByRole('button', { name: '标记完成', exact: true }).click();
    await expect(other.getByRole('button', { name: '标记未完成', exact: true })).toBeEnabled();
    await expect(card).toHaveCount(0);
  } finally {
    release();
  }
  await expect(page.getByText('正在更新事项…', { exact: true })).toHaveCount(0);
  await expect(card).toHaveCount(0);
  await expect.poll(() => reads).toBe(3);
  expect(writes).toBe(2);
});

test('a description-only calendar change invalidates the older detail during a recheck', async ({ context, page }) => {
  await setup(context, page);
  const second = { ...entry, id: 'other', title: '核对介绍' };
  let reads = 0;
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route(list, route => route.fulfill({ json: { schedules: [
    { ...entry, is_completed: !!reads }, { ...second, description: ++reads === 1 ? '旧介绍' : '新介绍' },
  ] } }));
  await page.route(url + '/toggle', async route => { await held; return route.abort(); });
  await page.goto(base + '/schedule?date=' + day);
  const card = page.locator('[data-schedule-id="other"]');
  const detail = page.getByRole('dialog', { name: second.title });
  try {
    await page.locator('[data-schedule-id="book"]').getByRole('button', { name: '标记完成', exact: true }).click();
    await card.press('Enter');
    await expect(detail).toContainText('旧介绍');
  } finally {
    release();
  }
  await expect.poll(() => reads).toBe(2);
  await expect(detail).toHaveCount(0);
  await card.press('Enter');
  await expect(detail).toContainText('新介绍');
});

test('overlapping calendar rechecks retain each outcome when an older read is cancelled', async ({ context, page }) => {
  await setup(context, page, 768);
  const second = { ...entry, id: 'other', title: '收拾书架' };
  let reads = 0, writes = 0;
  let release!: () => void, finish!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const stale = new Promise<void>(resolve => { finish = resolve; });
  await page.route(list, async route => {
    const order = ++reads;
    if (order === 2) await stale;
    return route.fulfill({ json: { schedules: [entry, { ...second, is_completed: order === 3 }] } });
  });
  await page.route(url + '/toggle', async route => { writes++; await held; return route.abort(); });
  await page.route(list + '/other/toggle', async route => {
    writes++;
    await expect.poll(() => reads).toBe(2);
    return route.abort();
  });
  await page.goto(base + '/schedule?date=' + day);
  const card = page.locator('[data-schedule-id="book"]');
  const other = page.locator('[data-schedule-id="other"]');
  try {
    await card.getByRole('button', { name: '标记完成', exact: true }).click();
    await other.getByRole('button', { name: '标记完成', exact: true }).click();
    await expect.poll(() => writes).toBe(2);
    release();
    await expect(other.getByRole('button', { name: '标记未完成', exact: true })).toBeEnabled();
  } finally {
    release();
    finish();
  }
  const warning = page.getByRole('alert');
  await expect(warning).toContainText('完成状态未变化');
  await expect(warning).toContainText(entry.title);
  await expect(warning).not.toContainText(second.title);
  await expect(card.getByRole('button', { name: '标记完成', exact: true })).toBeEnabled();
  expect([reads, writes]).toEqual([3, 2]);
});
