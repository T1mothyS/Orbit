import { expect, test } from '@playwright/test';
import { base, day, entry, list, setup } from './calendar-fixture';
import { diagnosticScreenshot } from './visual-check';

test.use({ timezoneId: 'Asia/Shanghai' });

const timed = { ...entry, type: 'todo', title: '带笔', id: 'timed', end_time: null };
const schedules = [
  { ...entry, category: 'life' },
  { ...entry, category: 'life', id: 'outing', title: '参观', all_day: true, start_time: day, end_time: null },
  timed,
  { ...timed, id: 'all', title: '交表', all_day: true, start_time: day, category: 'work' },
  { ...timed, id: 'done', title: '已提交', is_completed: true },
  { ...timed, id: 'pending', title: '暂未安排', is_unscheduled: true },
  { ...timed, id: 'monday', title: '本周一', start_time: '2030-10-28T10:30:00' },
  { ...timed, id: 'tomorrow', title: '下周一', start_time: '2030-11-04T08:30:00' },
  { ...timed, id: 'end', title: '月底', start_time: '2030-11-30T23:59:59' },
  { ...timed, id: 'next', title: '下月', start_time: '2030-12-01T00:00:00' },
];

for (const [view, label, count] of [
  ['日', '今日待办', 2], ['周', '本周待办', 3], ['月', '本月待办', 4], ['日程', '本月待办', 4],
] as const) {
  test(view + ' toolbar counts only unfinished scheduled todos in visible categories', async ({ context, page }) => {
    await setup(context, page, 1440);
    await page.clock.setFixedTime(new Date(day + 'T10:00:00+08:00'));
    await page.route(list, route => route.fulfill({ json: { schedules, timezone: 'Asia/Shanghai' } }));
    await page.goto(base + '/schedule?date=' + day);
    await page.getByRole('radio', { name: '切换到' + view + '视图', exact: true }).click();
    const indicator = page.locator('.calendar-toolbar-todo');
    const filter = (name: string) => page.locator('.schedule-left-rail').getByRole('button', { name, exact: true });
    await expect(indicator).toBeVisible();
    await diagnosticScreenshot(page, { path: test.info().outputPath('count-' + view + '.png'), animations: 'disabled' });
    await expect(indicator).toHaveText(label + ' ' + count + ' 项', { timeout: 2000 });
    if (view === '周') {
      await expect(page.locator('.calendar-open-day[aria-current="date"]')).toHaveAccessibleName(/1 项定时待办/);
    }
    await filter('工作').click();
    await expect(indicator).toHaveText(label + ' ' + (count - 1) + ' 项');
    await filter('其他').click();
    await expect(indicator).toHaveCount(0);
    await filter('全部分类').click();
    await expect(indicator).toHaveText(label + ' ' + count + ' 项');
    if (view === '日') {
      await page.getByRole('button', { name: '下一天', exact: true }).click();
      await expect(indicator).toHaveCount(0);
    }
  });
}
