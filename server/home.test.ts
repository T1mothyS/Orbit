import { createTemporaryFixture } from '../scripts/temporary-fixture.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { computeHomeGreeting, formatHomeDate } from '../src/utils/home.js';
import { CHECKIN_DEFAULT } from '../src/utils/checkin.js';

process.env.DATA_DIR = createTemporaryFixture('orbit-home-test-');
process.env.APP_TIMEZONE = 'Asia/Shanghai';
const db = await import('./db.js');
const reminders = await import('./reminder-store.js');
const schedules = await import('./schedule-store.js');
const activity = await import('./activity-store.js');
const { getActionCenter } = await import('./action-center.js');
const { getHomeSnapshot, invalidateHomeCache, recommendHome } = await import('./home.js');
const { setHomePreferences } = await import('./orbit-store.js');
const { workBuddyProvider } = await import('./ai-provider-workbuddy.js');
const { recordAiUsage, getAiUsage } = await import('./ai-usage.js');
const { readCheckinDay, writeCheckinProject } = await import('./checkin-store.js');

await db.initDb();
await reminders.initReminderDb();
await schedules.initScheduleDb();
await activity.initActivityDb();
const now = new Date('2026-12-05T01:00:00Z');

test('Home greeting changes exactly at each local boundary on workdays and weekends', () => {
  const boundaries = [
    ['05:00', '夜深了，今晚辛苦了', '早上好，新的一天开始了'],
    ['09:00', '早上好，新的一天开始了', '上午好', '周末好，今天慢慢来'],
    ['11:00', '上午好', '中午好，给自己留点休息时间', undefined, '周末好，今天慢慢来'],
    ['14:00', '中午好，给自己留点休息时间', '下午好', '周末下午好'],
    ['17:00', '下午好', '傍晚好', undefined, '周末下午好'],
    ['20:00', '傍晚好', '晚上好，今天过得怎么样？'],
    ['22:00', '晚上好，今天过得怎么样？', '夜深了，今晚辛苦了'],
  ] as const;
  for (const [date, weekend] of [['2026-12-04', false], ['2026-12-05', true], ['2026-12-06', true]] as const) {
    for (const [time, before, after, weekendAfter, weekendBefore] of boundaries) {
      const boundary = new Date(date + 'T' + time + ':00+08:00');
      assert.equal(computeHomeGreeting(new Date(boundary.getTime() - 1), 'Asia/Shanghai'), weekend ? weekendBefore ?? before : before, date + ' before ' + time);
      assert.equal(computeHomeGreeting(boundary, 'Asia/Shanghai'), weekend ? weekendAfter ?? after : after, date + ' at ' + time);
    }
  }
  assert.equal(computeHomeGreeting(new Date('2026-12-05T00:00:00Z'), 'UTC'), '夜深了，今晚辛苦了');
  assert.equal(computeHomeGreeting(now, 'America/Los_Angeles'), '傍晚好');
  assert.equal(formatHomeDate(now, 'Asia/Shanghai'), '12月5日星期六');
  assert.equal(formatHomeDate(now, 'America/Los_Angeles'), '12月4日星期五');
});

function owner() {
  const id = randomUUID();
  db.createUser({ id, email: id + '@example.invalid', password_hash: 'synthetic', disabled: 0, role: 'user',
    created_at: now.toISOString(), updated_at: now.toISOString() });
  return id;
}
function item(userId: string, type: 'event' | 'todo', start: string, priority: 'medium' | 'high' = 'medium', end?: string) {
  return schedules.createSchedule({ id: randomUUID(), user_id: userId, calendar_id: 'personal', title: '合成事项',
    type, start_time: start, end_time: end, all_day: false, category: 'work', priority, is_completed: false,
    is_repeated: false, reminders: [], is_high_risk: false });
}

test('Home uses each open check-in’s planned time and observes both window boundaries across midnight', () => {
  const userId = owner();
  const before = new Date('2026-12-04T00:00:00+08:00');
  const projects = [
    writeCheckinProject(userId, { ...CHECKIN_DEFAULT, name: '饮食记录', icon: 'meal', times: ['23:30'] }, undefined, before),
    writeCheckinProject(userId, { ...CHECKIN_DEFAULT, name: '早晚刷牙', icon: 'care', times: ['06:30'] }, undefined, before),
    writeCheckinProject(userId, { ...CHECKIN_DEFAULT, name: '用药记录', icon: 'medicine', times: ['22:30'] }, undefined, before),
  ];
  const afterMidnight = new Date('2026-12-05T00:05:00+08:00');
  const day = readCheckinDay(userId, undefined, afterMidnight);
  assert.equal(day.instances.find(row => row.projectId === projects[2].projectId && row.day === day.day)?.state, 'upcoming');
  const snapshot = getHomeSnapshot(userId, afterMidnight);
  assert.deepEqual(snapshot.items.map(row => [row.checkin?.day, row.title, row.explanation]), [
    ['2026-12-04', '用药记录', '22:30 · 晚间用药'],
    ['2026-12-04', '饮食记录', '23:30 · 夜宵'],
    ['2026-12-05', '早晚刷牙', '06:30 · 早间洗漱'],
  ]);
  assert.doesNotMatch(snapshot.items.map(row => row.explanation).join(' '), /可记录至|开放至/);
  const at = (time: string) => getHomeSnapshot(userId, new Date('2026-12-05T' + time + '+08:00')).items;
  assert.equal(at('10:29:59.999').some(row => row.checkin?.day === day.day && row.title === '用药记录'), false);
  const evening = at('10:30:00').filter(row => row.title === '用药记录');
  assert.deepEqual(evening.map(row => [row.checkin?.day, row.explanation]), [['2026-12-05', '22:30 · 晚间用药']]);
});

test('Home AI ranks open check-ins using planned time and preserves the system subtitle', async () => {
  const userId = owner();
  const earlier = new Date('2026-12-04T00:00:00+08:00');
  const meal = writeCheckinProject(userId, { ...CHECKIN_DEFAULT, name: '饮食记录', icon: 'meal', times: ['07:30'] }, undefined, earlier);
  const later = writeCheckinProject(userId, { ...CHECKIN_DEFAULT, name: '用药记录', icon: 'medicine', times: ['22:30'] }, undefined, earlier);
  db.upsertUserApiKey({ id: randomUUID(), user_id: userId, api_key: 'synthetic', base_url: null, created_at: now.toISOString(), updated_at: now.toISOString() });
  setHomePreferences(userId, { enabled: true, useContext: false, selection: { provider: 'workbuddy', models: { workbuddy: 'mock' } } });
  const plan = getHomeSnapshot(userId, now).items.find(row => row.checkin?.projectId === meal.projectId)!;
  const unopened = readCheckinDay(userId, undefined, now).instances.find(row => row.projectId === later.projectId && row.state === 'upcoming')!;
  const original = workBuddyProvider.generate;
  workBuddyProvider.generate = async request => {
    const input = request.input[0].text || '';
    const facts = JSON.parse(input).facts;
    const fact = facts.find((row: { id: string }) => row.id === plan.id);
    assert.equal(fact.plannedAt, plan.checkin?.startsAt);
    assert.equal(fact.explanation, '07:30 · 早餐');
    assert.equal(Object.hasOwn(fact, 'dueAt'), false);
    assert.ok(!input.includes(unopened.instanceId));
    assert.doesNotMatch(input, /可记录至|开放至/);
    return JSON.stringify({ items: [
      { id: 'checkin:' + unopened.instanceId, explanation: '尚未开放的任务' },
      { id: plan.id, explanation: '可记录至 19:30' },
    ] });
  };
  try {
    const ranked = await recommendHome(userId, false, now);
    assert.equal(ranked.status, 'ready');
    assert.deepEqual(ranked.items[0], plan);
    assert.ok(ranked.items.every(row => row.checkin?.instanceId !== unopened.instanceId));
    assert.doesNotMatch(ranked.items.map(row => row.explanation).join(' '), /可记录至|开放至/);
  } finally { workBuddyProvider.generate = original; }
});

test('Home and action-center reads never expire a saved cycle and compare Shanghai time with UTC correctly', context => {
  context.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-04T01:00:00Z') });
  const userId = owner();
  reminders.createReminderTask({ userId, type: 'generic', name: '旧周期', timezone: 'Asia/Shanghai',
    config: { templateKey: 'custom', rule: { frequency: 'once', anchorDate: '2026-12-04', advancePolicy: 'calendar' },
      reminderOffsets: [0], reminderTime: '12:00', actionGuide: '', priority: 'high' } });
  context.mock.timers.setTime(now.getTime());
  item(userId, 'todo', '2026-12-04T09:00:00+08:00', 'high');
  const event = item(userId, 'event', '2026-12-05T09:30:00');
  item(userId, 'event', '2026-12-05T02:30:00Z');
  const reminderDb = path.join(process.env.DATA_DIR!, 'reminder.db');
  const bytes = fs.readFileSync(reminderDb);
  const center = getActionCenter(userId, 3, now);
  assert.equal(center.next?.sourceId, event.id);
  assert.equal(center.date, '2026-12-05');
  assert.ok(center.overdue.some(row => row.title === '旧周期'));
  assert.equal(getHomeSnapshot(userId, now).items[0].id, 'schedule:' + event.id);
  assert.equal(reminders.readReminderProjectionSources(userId, true)[0].cycle?.status, 'pending');
  assert.deepEqual(fs.readFileSync(reminderDb), bytes);
  assert.deepEqual(getHomeSnapshot(owner(), now).items, []);
});

test('Home AI deduplicates the in-flight request and rapid refresh, filters unknown sources and tracks user-scoped usage', async () => {
  const userId = owner(), other = owner();
  const first = item(userId, 'event', '2026-12-05T09:30:00');
  const second = item(userId, 'todo', '2026-12-05T03:00:00Z');
  const foreign = item(other, 'todo', '2026-12-05T10:00:00');
  db.upsertUserApiKey({ id: randomUUID(), user_id: userId, api_key: 'synthetic', base_url: null, created_at: now.toISOString(), updated_at: now.toISOString() });
  db.upsertDailyReportCloudContext(userId, JSON.stringify({ profile: { identity: { name: '敏感姓名' } }, preferences: { prefer: ['预览偏好'] } }));
  assert.equal(getHomeSnapshot(userId, now).aiAvailable, false);
  setHomePreferences(userId, { enabled: true, useContext: true, selection: { provider: 'workbuddy', models: { workbuddy: 'mock' } } });
  assert.equal(getHomeSnapshot(userId, now).aiAvailable, true);
  const original = workBuddyProvider.generate;
  let count = 0;
  workBuddyProvider.generate = async request => {
    count++;
    assert.deepEqual(request.tools, []);
    assert.equal(request.webSearch, false);
    assert.equal(request.usageSource, 'home');
    assert.doesNotMatch(request.input[0].text || '', new RegExp(foreign.id + '|敏感姓名'));
    assert.match(request.input[0].text || '', /预览偏好/);
    recordAiUsage(request, 'workbuddy', { input_tokens: 100, output_tokens: 40 }, .001);
    return JSON.stringify({ items: [
      { id: 'schedule:' + foreign.id, explanation: '这个不属于当前用户' },
      { id: 'schedule:' + second.id, explanation: '今天上午要处理' },
    ] });
  };
  try {
    const [a,b] = await Promise.all([recommendHome(userId, false, now), recommendHome(userId, true, now)]);
    assert.equal(a.status, 'ready');
    assert.equal(a.items[0].id, 'schedule:' + second.id);
    assert.equal(a.items[1].id, 'schedule:' + first.id);
    assert.deepEqual(a, b);
    assert.deepEqual(await recommendHome(userId, true, new Date(now.getTime() + 1000)), a);
    assert.equal(count, 1);
    assert.deepEqual(getAiUsage(userId), [{ source: 'home', provider: 'workbuddy', model: 'mock', requests: 1,
      token_reports: 1, input_tokens: 100, output_tokens: 40, cost_reports: 1, cost_usd: .001 }]);
    assert.deepEqual(getAiUsage(other), []);
    workBuddyProvider.generate = async () => { count++; throw new Error('synthetic upstream failure'); };
    const fallback = await recommendHome(userId, true, new Date(now.getTime() + 61_000));
    assert.equal(fallback.status, 'error');
    assert.equal(fallback.items[0].id, 'schedule:' + first.id);
    assert.equal(count, 2);
  } finally { workBuddyProvider.generate = original; }
});

test('Home keeps an ongoing event and removes it at its end, across midnight as well', () => {
  const userId = owner();
  const meeting = item(userId, 'event', '2026-12-05T09:30:00', 'medium', '2026-12-05T10:30:00');
  const late = item(userId, 'event', '2026-12-04T23:50:00', 'medium', '2026-12-05T00:40:00');
  const running = getHomeSnapshot(userId, new Date('2026-12-05T01:35:00Z')).items[0];
  assert.equal(running.id, 'schedule:' + meeting.id);
  assert.match(running.explanation, /正在进行/);
  assert.equal(getHomeSnapshot(userId, new Date('2026-12-05T02:30:00Z')).items.length, 0);
  assert.equal(getHomeSnapshot(userId, new Date('2026-12-04T16:20:00Z')).items[0].id, 'schedule:' + late.id);
});

test('an explicitly changed model can generate immediately after invalidating the previous configuration', async () => {
  const userId = owner();
  const event = item(userId, 'event', '2026-12-05T09:30:00');
  db.upsertUserApiKey({ id: randomUUID(), user_id: userId, api_key: 'synthetic', base_url: null, created_at: now.toISOString(), updated_at: now.toISOString() });
  const original = workBuddyProvider.generate;
  const invoked: string[] = [];
  const configure = (model: string) => setHomePreferences(userId, { enabled: true, useContext: false,
    selection: { provider: 'workbuddy', models: { workbuddy: model } } });
  workBuddyProvider.generate = async request => {
    invoked.push(request.model);
    return JSON.stringify({ items: [{ id: 'schedule:' + event.id, explanation: request.model }] });
  };
  try {
    configure('旧模型');
    assert.equal((await recommendHome(userId, false, now)).items[0].explanation, '旧模型');
    configure('新模型');
    invalidateHomeCache(userId);
    assert.equal((await recommendHome(userId, false, now)).items[0].explanation, '新模型');
    assert.deepEqual(invoked, ['旧模型', '新模型']);
  } finally { workBuddyProvider.generate = original; }
});

test('usage near midnight is attributed to the account-local month', context => {
  const userId = owner();
  context.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-30T16:05:00Z') });
  recordAiUsage({ userId, model: 'mock', usageSource: 'home' }, 'chatgpt', { input_tokens: 5, output_tokens: 3 });
  assert.equal(getAiUsage(userId)[0].token_reports, 1);
  assert.equal(getAiUsage(userId, '2026-12')[0].cost_reports, 0);
  assert.deepEqual(getAiUsage(userId, '2026-11'), []);
});
