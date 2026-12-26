import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { type TestContext } from 'node:test';
import { createTemporaryFixture } from '../scripts/temporary-fixture.js';
import type { ProviderRequest } from './ai-provider-contract.js';

Object.assign(process.env, {
  DATA_DIR: createTemporaryFixture('orbit-manual-ai-'), NODE_ENV: 'test', APP_ENV: 'development', APP_TIMEZONE: 'Asia/Shanghai',
  BACKGROUND_JOBS_ENABLED: 'false', ORBIT_PROACTIVE_ENABLED: 'false', ORBIT_CHATGPT_OWNER_ID: '',
  SMTP_PASS: '', IMAP_PASS: '', BACKUP_ENCRYPTION_KEY: 'synthetic-only',
});
const db = await import('./db.js');
const schedules = await import('./schedule-store.js');
const { queryAll, run } = await import('./database/connection.js');
const { saveSecret } = await import('./orbit-credential-vault.js');
const { chatGPTStatus } = await import('./chatgpt-connection.js');
const { chatGPTProvider } = await import('./ai-provider-chatgpt.js');
const { workBuddyProvider } = await import('./ai-provider-workbuddy.js');
const { invokeAi, getAiRouting, saveAiRouting, resolveAiTarget } = await import('./ai-service.js');
const { setHomePreferences, setAiSelection } = await import('./orbit-store.js');
const { getHomeSnapshot, recommendHome } = await import('./home.js');
const { parseAiImport } = await import('./ai-import-service.js');
const { setProactivePreference, runOrbitProactiveTick } = await import('./orbit-proactive.js');
const reports = await import('./activity-reports.js');
await db.initDb();
await schedules.initScheduleDb();
await (await import('./reminder-store.js')).initReminderDb();
await (await import('./activity-store.js')).initActivityDb();

const subscription = { connectionId: 'chatgpt', modelId: 'manual' };
const work = { connectionId: 'workbuddy', modelId: 'work' };
const stamp = new Date().toISOString();
const now = new Date('2026-12-07T09:46:00Z');
const request = { input: [{ type: 'text' as const, text: 'synthetic' }], instructions: 'fixture' };

function setup(t: TestContext, legacy = false) {
  const userId = randomUUID(), id = randomUUID();
  process.env.ORBIT_CHATGPT_OWNER_ID = userId;
  db.createUser({ id: userId, email: userId + '@example.invalid', password_hash: 'synthetic', role: 'admin',
    disabled: 0, created_at: stamp, updated_at: stamp });
  db.upsertUserApiKey({ id: randomUUID(), user_id: userId, api_key: randomUUID(), base_url: null, created_at: stamp, updated_at: stamp });
  saveSecret('chatgpt', userId, { access_token: randomUUID(), expires_at: Date.now() + 3_600_000, status: 'connected' });
  assert.equal(chatGPTStatus(userId).manualOnly, true);
  if (legacy) setAiSelection(userId, { provider: 'chatgpt', models: { chatgpt: 'manual' } });
  else saveAiRouting(userId, { default: subscription, overrides: {} });
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected HTTP'); });
  for (const provider of [chatGPTProvider, workBuddyProvider]) {
    t.mock.method(provider, 'generate', async (r: ProviderRequest) => {
      calls.push(provider.id + '/' + r.feature);
      if (r.feature === 'home') return JSON.stringify({ items: [{ id: 'schedule:' + id, explanation: '合成提醒' }] });
      if (r.feature === 'weekly_insights') return JSON.stringify({ insights: [{ text: '本期事实已整理。', metrics: ['created'], objects: [] }] });
      if (r.feature === 'proactive') return JSON.stringify({ tip: '合成建议' });
      if (r.feature === 'email_import' || r.feature === 'ai_import') return JSON.stringify({
        title: '合成待确认', dueDate: '2026-12-09', kind: 'schedule', confidence: { title: 1, dueDate: 1 },
      });
      return 'ok';
    });
  }
  function schedule() {
    const at = '2026-12-07T18:00:00';
    schedules.createSchedule({ id, user_id: userId, calendar_id: 'personal', title: '合成提醒', type: 'event',
      start_time: at, end_time: at, all_day: false, category: 'work', priority: 'medium', is_completed: false,
      is_repeated: false, reminders: ['15'], is_high_risk: false });
  }
  return { userId, calls, schedule };
}

for (const legacy of [true, false]) {
  test('a personal subscription cannot be inherited by background jobs or silently fall back — legacy ' + legacy, async t => {
    const { userId, calls, schedule } = setup(t, legacy);
    const before = getAiRouting(userId);
    schedule();
    setProactivePreference(userId, true);
    assert.equal((await runOrbitProactiveTick(now)).sent, 1);
    setProactivePreference(userId, false);
    assert.deepEqual(calls, []);
    await assert.rejects(parseAiImport({ userId, feature: 'email_import', text: '合成邮件' }), /ChatGPT/);
    assert.deepEqual(calls, []);
    assert.deepEqual(getAiRouting(userId), before);
    assert.equal((await parseAiImport({ userId, text: '手动输入' })).title, '合成待确认');
    assert.equal(schedules.getAllSchedules(userId).length, 1);
    assert.equal(await invokeAi({ userId, ...request, feature: 'chat' }), 'ok');
    assert.deepEqual(calls, ['chatgpt/ai_import', 'chatgpt/chat']);
  });
}

test('explicit and pre-resolved requests cannot bypass the feature rule', async t => {
  const { userId, calls } = setup(t);
  const target = resolveAiTarget(userId, 'chat', subscription);
  for (const feature of ['proactive', 'email_import', 'home', 'weekly_insights'] as const) {
    for (const selected of [subscription, target]) {
      await assert.rejects(invokeAi({ userId, ...request, feature, target: selected }), /ChatGPT/);
    }
  }
  assert.deepEqual(calls, []);
  for (const feature of ['capability_probe', 'connection_test', 'experience', 'prompt_optimize'] as const)
    assert.equal(await invokeAi({ userId, ...request, feature, target }), 'ok');
  assert.equal(calls.length, 4);
});

test('legacy background overrides remain readable and repairable but never dispatch or replace another route', async t => {
  const { userId, calls } = setup(t);
  const prior = getAiRouting(userId);
  for (const feature of ['email_import', 'proactive']) {
    assert.throws(() => saveAiRouting(userId, { ...prior, overrides: { [feature]: subscription } }), /ChatGPT/);
    assert.deepEqual(getAiRouting(userId), prior);
  }
  const old = { default: work, overrides: { email_import: subscription, proactive: subscription } };
  run('UPDATE orbit_preferences SET ai_routing=? WHERE user_id=?', [JSON.stringify(old), userId]);
  await db.initDb();
  const loaded = getAiRouting(userId);
  assert.deepEqual(loaded.overrides, old.overrides);
  saveAiRouting(userId, { ...loaded, overrides: { ...loaded.overrides, prompt_optimize: work } });
  await assert.rejects(parseAiImport({ userId, feature: 'email_import', text: '合成邮件' }), /ChatGPT/);
  assert.deepEqual(calls, []);
  saveAiRouting(userId, { ...getAiRouting(userId), overrides: { proactive: work, email_import: work, prompt_optimize: work } });
  assert.equal((await parseAiImport({ userId, feature: 'email_import', text: '合成邮件' })).title, '合成待确认');
  assert.match(await invokeAi({ userId, ...request, feature: 'proactive' }), /合成建议/);
  assert.deepEqual(calls, ['workbuddy/email_import', 'workbuddy/proactive']);
});

test('email automation keeps failed inputs available instead of requesting either provider', async t => {
  const { userId, calls } = setup(t);
  await assert.rejects(parseAiImport({ userId, feature: 'email_import', text: '合成邮件' }), /ChatGPT/);
  assert.deepEqual(calls, []);
  assert.equal(queryAll('SELECT * FROM orbit_ai_usage_events WHERE user_id=?', [userId]).length, 0);
  assert.deepEqual(schedules.getAllSchedules(userId), []);
});

test('Home uses rules on automatic loads, including during a manual request, with no cross-mode cache hit', async t => {
  const { userId, calls, schedule } = setup(t);
  schedule();
  setHomePreferences(userId, { enabled: true, useContext: true, selection: null });
  const before = getAiRouting(userId);
  const snapshot = getHomeSnapshot(userId, now);
  assert.equal(snapshot.aiAvailable, true);
  const automatic = await recommendHome(userId, false, now);
  assert.deepEqual(calls, []);
  assert.equal(automatic.status, 'rules');
  assert.deepEqual(automatic.items, snapshot.items);
  assert.equal(snapshot.aiManualOnly, true);
  const [manual, parallel] = await Promise.all([recommendHome(userId, true, now), recommendHome(userId, false, now)]);
  assert.equal(manual.status, 'ready');
  assert.equal(parallel.status, 'rules');
  assert.equal((await recommendHome(userId, false, now)).status, 'rules');
  assert.deepEqual(calls, ['chatgpt/home']);
  assert.deepEqual(getAiRouting(userId), before);
  saveAiRouting(userId, { ...before, overrides: { home: work } });
  assert.equal(getHomeSnapshot(userId, now).aiManualOnly, undefined);
  assert.equal((await recommendHome(userId, false, new Date(now.getTime() + 62_000))).status, 'ready');
  assert.deepEqual(calls, ['chatgpt/home', 'workbuddy/home']);
});

test('a scheduled week keeps the factual snapshot while a manual insight request can use the subscription', async t => {
  const { userId, calls } = setup(t);
  setProactivePreference(userId, true);
  reports.setWeeklyPreferences(userId, { enabled: true, weekday: 0, hour: 20, minute: 0 }, new Date('2026-10-05T00:00:00Z'));
  const cutoff = new Date('2026-10-11T14:00:00Z');
  await reports.runWeeklyReports(cutoff);
  const list = reports.listActivityReports(userId);
  assert.equal(list.length, 1);
  const report = reports.getActivityReport(userId, list[0].id);
  assert.deepEqual(calls, []);
  assert.equal(report.insights.length, 0);
  assert.match(report.insightError || '', /ChatGPT/);
  await reports.runWeeklyReports(cutoff);
  assert.equal(reports.listActivityReports(userId).length, 1);
  assert.deepEqual(calls, []);
  const explicit = await reports.generateReportInsights(userId, report.id, 'manual');
  assert.equal(explicit.insights.length, 1);
  assert.deepEqual(explicit.snapshot, report.snapshot);
  assert.deepEqual(calls, ['chatgpt/weekly_insights']);
});

test('a downgrade would re-enable inherited and explicit scheduled use even while disconnected', async t => {
  const { inspectAiRoutingRollback } = await import('./ai-routing-rollback.js');
  const count = () => inspectAiRoutingRollback().automaticSubscription;
  const before = count();
  const { userId } = setup(t);
  const current = getAiRouting(userId);
  const report = inspectAiRoutingRollback();
  assert.equal(report.compatible, false);
  assert.ok(!JSON.stringify(report).includes(userId));
  assert.equal(report.automaticSubscription, before + 4);
  assert.deepEqual(getAiRouting(userId), current);

  const routed = { home: work, weekly_insights: work, proactive: work, email_import: work };
  saveAiRouting(userId, { ...current, overrides: routed });
  assert.equal(count(), before);
  saveAiRouting(userId, { default: work, overrides: { ...routed, weekly_insights: subscription } });
  assert.equal(count(), before + 1);
  process.env.ORBIT_CHATGPT_OWNER_ID = randomUUID();
  assert.equal(count(), before + 1);
  saveAiRouting(userId, { default: work, overrides: routed });
  assert.equal(count(), before);
});

test('a legacy personal choice is also detected before opening in the former scheduler', async t => {
  const { inspectAiRoutingRollback } = await import('./ai-routing-rollback.js');
  const before = inspectAiRoutingRollback().automaticSubscription;
  const { userId } = setup(t, true);
  const original = queryAll('SELECT * FROM orbit_preferences WHERE user_id=?', [userId]);
  assert.equal(inspectAiRoutingRollback().automaticSubscription, before + 4);
  assert.deepEqual(queryAll('SELECT * FROM orbit_preferences WHERE user_id=?', [userId]), original);
  setHomePreferences(userId, { enabled: true, useContext: true, selection: { provider: 'workbuddy', models: { workbuddy: 'work' } } });
  assert.equal(inspectAiRoutingRollback().automaticSubscription, before + 3);
});

test('a matched email stays unread and unclaimed until another connection is selected, then produces just one draft', async t => {
  const { userId, calls } = setup(t);
  const { ImapFlow } = await import('imapflow');
  const { updateEmailImportSetting, isEmailProcessed, listAiImports } = await import('./activity-store.js');
  const { pollEmailImports } = await import('./email-import-service.js');
  const subject = '[AI-IMPORT ' + updateEmailImportSetting(userId, true).importToken + ']';
  const messageId = '<' + randomUUID() + '@example.invalid>';
  const source = Buffer.from(['Subject: ' + subject, 'Message-ID: ' + messageId, '', 'Example', ''].join('\r\n'));
  const marks: number[] = [];
  let released = 0, closed = 0;
  t.mock.method(ImapFlow.prototype, 'connect', async () => {});
  t.mock.method(ImapFlow.prototype, 'getMailboxLock', async () => ({ release() { released++; } }));
  t.mock.method(ImapFlow.prototype, 'fetchAll', async () => [{ uid: 4, envelope: { subject }, source }]);
  t.mock.method(ImapFlow.prototype, 'messageFlagsAdd', async (id: number, flags: string[]) => {
    assert.deepEqual(flags, ['\\Seen']);
    marks.push(id); return true;
  });
  t.mock.method(ImapFlow.prototype, 'logout', async () => { closed++; });
  const env = { IMAP_HOST: 'example.invalid', IMAP_USER: 'fixture@example.invalid', IMAP_PASS: 'synthetic' };
  const before = Object.entries(env).map(([key]) => [key, process.env[key]] as const);
  t.after(() => { for (const [key, old] of before) { if (old === undefined) delete process.env[key]; else process.env[key] = old; } });
  Object.assign(process.env, env);

  const blocked = await pollEmailImports({});
  assert.equal(blocked.status, 'error');
  assert.match(blocked.message, /ChatGPT/);
  assert.equal(blocked.failed, 1);
  assert.equal(isEmailProcessed(messageId, userId), false);
  assert.deepEqual(listAiImports(userId), []);
  assert.deepEqual(calls, []);
  assert.deepEqual(marks, []);
  saveAiRouting(userId, { ...getAiRouting(userId), overrides: { email_import: work } });
  assert.equal((await pollEmailImports({ onlyUserId: userId })).processed, 1);
  assert.deepEqual(marks, [4]);
  assert.equal(isEmailProcessed(messageId, userId), true);
  assert.equal((await pollEmailImports({})).processed, 0);
  assert.deepEqual(calls, ['workbuddy/email_import']);
  assert.equal(listAiImports(userId).length, 1);
  assert.deepEqual(schedules.getAllSchedules(userId), []);
  assert.equal(released, 3);
  assert.equal(closed, 3);
});

const activityStore = await import('./activity-store.js');
const { notificationView, notificationMessageContent, processInAppNotifications } = await import('./notification-chat.js');

function weeklyCase(t: TestContext) {
  const fixture = setup(t);
  const { userId } = fixture;
  const at = new Date('2026-10-11T14:00:00Z');
  setProactivePreference(userId, true);
  db.upsertReminder({ ...db.getReminder(userId)!, in_app_enabled: 1, email_enabled: 0 });
  reports.setWeeklyPreferences(userId, { enabled: true, weekday: 0, hour: 20, minute: 0 }, new Date('2026-10-05T00:00:00Z'));
  const report = reports.createActivityReport(userId, {
    period: 'custom', from: '2026-10-04T12:00:00.000Z', to: '2026-10-11T12:00:00.000Z',
  }, new Date(at.getTime() - 1000));
  const read = () => activityStore.listNotifications(userId, { sourceType: 'activity_report', sourceId: report.id });
  const manual = () => reports.generateReportInsights(userId, report.id, 'manual');
  return { ...fixture, report, read, manual, at };
}

for (const order of ['before', 'concurrent', 'after', 'schedule-first'] as const) {
  test('a manual insight never enters an automatic notification or rewrites the card — ' + order, async t => {
    const { userId, calls, manual, report, read, at } = weeklyCase(t);
    const scheduled = () => reports.generateReportInsights(userId, report.id, 'scheduled');
    if (order === 'before') await manual();
    if (order === 'schedule-first') {
      const [automatic, selected] = await Promise.all([scheduled(), manual()]);
      assert.deepEqual(automatic.insights, []);
      assert.equal(selected.insights.length, 1);
    }
    const active = order === 'concurrent' ? manual() : undefined;
    const joined = active && scheduled();
    await reports.runWeeklyReports(at);
    if (active) { await active; assert.deepEqual((await joined)?.insights, []); }
    if (order === 'after') await manual();
    await reports.runWeeklyReports(at);
    assert.deepEqual(calls, ['chatgpt/weekly_insights']);
    const latest = reports.getActivityReport(userId, report.id);
    assert.equal(latest.insights.length, 1);
    assert.deepEqual(latest.snapshot, report.snapshot);
    assert.equal(read().length, 1);
    processInAppNotifications(new Date(Date.parse(read()[0].scheduledAt) + 1));
    const item = read()[0];
    assert.equal(item.status, 'sent');
    assert.ok(!item.body.includes(latest.insights[0].text));
    assert.ok(!notificationMessageContent(item).body.includes(latest.insights[0].text));
    assert.deepEqual(notificationView(userId, item.id).weeklyReport?.insights, []);
    assert.equal(notificationView(randomUUID(), item.id).weeklyReport, undefined);
  });
}

for (const mode of ['manual', 'scheduled'] as const) {
  test('a published ' + mode + ' result keeps its own text after a manual edit, restart and same-account restore', async t => {
    const { userId, calls, manual, report, read, at } = weeklyCase(t);
    if (mode === 'scheduled') {
      saveAiRouting(userId, { ...getAiRouting(userId), overrides: { weekly_insights: work } });
      await reports.runWeeklyReports(at);
    } else {
      await manual();
      reports.deliverActivityReport(userId, report.id);
    }
    const first = '本期事实已整理。';
    assert.deepEqual(calls, [(mode === 'scheduled' ? 'workbuddy' : 'chatgpt') + '/weekly_insights']);
    const old = reports.setReportInsightGenerator(async () => JSON.stringify({
      insights: [{ text: '稍后手动补充。', metrics: ['created'], objects: [] }],
    }));
    try { assert.equal((await manual()).insights[0].text, '稍后手动补充。'); }
    finally { reports.setReportInsightGenerator(old); }
    const verify = () => {
      assert.equal(read().length, 1);
      const notification = read()[0];
      assert.ok(notification.body.includes(first));
      const body = notificationMessageContent(notification).body;
      assert.ok(body.includes('本期事实已整理'));
      assert.ok(!body.includes('稍后手动补充'));
      assert.deepEqual(notificationView(userId, notification.id).weeklyReport?.insights, [first]);
    };
    verify();
    assert.equal(reports.deliverActivityReport(userId, report.id)[0].created, false);
    await activityStore.initActivityDb();
    verify();
    const backup = activityStore.exportUserActivity(userId);
    activityStore.restoreUserActivity(userId, backup, 'replace');
    verify();
    assert.ok(['sent', 'suppressed'].includes(read()[0].status));
  });
}

test('upgrading an existing sent weekly card preserves the previous presentation during a later manual change', async t => {
  const { userId, report, manual } = weeklyCase(t);
  const legacy = [{ text: '上次归纳。', metrics: ['created'], objects: [] }];
  run('UPDATE orbit_activity_reports SET insights=? WHERE id=? AND user_id=?', [JSON.stringify(legacy), report.id, userId]);
  const notice = activityStore.enqueueNotification({
    userId, sourceType: 'activity_report', sourceId: report.id, channel: 'in_app', kind: 'weekly_report', title: 'Orbit Weekly',
    body: reports.renderActivityReport(reports.getActivityReport(userId, report.id)), scheduledAt: stamp,
    dedupeKey: 'weekly:' + userId + ':' + report.id + ':in_app',
  });
  assert.equal(activityStore.notificationWeeklyInsights(notice), null);
  processInAppNotifications(new Date(Date.parse(notice.scheduledAt) + 1));
  const saved = activityStore.getNotification(notice.id, userId)!;
  assert.equal(saved.status, 'sent');
  const previous = notificationView(userId, notice.id).weeklyReport!;
  assert.deepEqual(previous.insights, ['上次归纳。']);
  const changed = await manual();
  assert.notDeepEqual(changed.insights, legacy);
  assert.deepEqual(notificationView(userId, notice.id).weeklyReport, previous);
  assert.ok(notificationMessageContent(saved).body.includes('上次归纳'));
  assert.deepEqual(activityStore.getNotification(notice.id, userId), saved);
  await activityStore.initActivityDb();
  assert.deepEqual(notificationView(userId, notice.id).weeklyReport, previous);
});

test('unmarked text stays on the original report without being used in a new scheduled publication', async t => {
  const { userId, report, read, calls, at } = weeklyCase(t);
  const legacy = [{ text: '之前生成。', metrics: ['created'], objects: [] }];
  run('UPDATE orbit_activity_reports SET insights=? WHERE id=? AND user_id=?', [JSON.stringify(legacy), report.id, userId]);
  await reports.runWeeklyReports(at);
  assert.deepEqual(calls, []);
  assert.deepEqual(reports.getActivityReport(userId, report.id).insights, legacy);
  assert.ok(!read()[0].body.includes(legacy[0].text));
  assert.deepEqual(notificationView(userId, read()[0].id).weeklyReport?.insights, []);
});

test('a manual result stays intact when an independently configured scheduled model succeeds', async t => {
  const { userId, manual, report, read, calls, at } = weeklyCase(t);
  const clicked = await manual();
  assert.equal(clicked.insights[0].text, '本期事实已整理。');
  saveAiRouting(userId, { default: work, overrides: {} });
  const old = reports.setReportInsightGenerator(async provider => {
    assert.equal(provider, 'workbuddy');
    return JSON.stringify({ insights: [{ text: '定时生成。', metrics: ['created'], objects: [], origin: 'manual' }] });
  });
  try { await reports.runWeeklyReports(at); }
  finally { reports.setReportInsightGenerator(old); }
  assert.deepEqual(calls, ['chatgpt/weekly_insights']);
  assert.deepEqual(reports.getActivityReport(userId, report.id), clicked);
  assert.deepEqual(notificationView(userId, read()[0].id).weeklyReport?.insights, ['定时生成。']);
  assert.equal(reports.getActivityReport(userId, report.id, 'scheduled').insights[0].text, '定时生成。');
  assert.ok(!read()[0].body.includes(clicked.insights[0].text));
  const { clearConnected, exportConnected, restoreConnected } = await import('./connected-backup.js');
  const archive = exportConnected(userId);
  clearConnected(userId);
  restoreConnected(userId, archive, false, new Map());
  assert.equal(reports.getWeeklyPreferences(userId).enabled, false);
  assert.deepEqual(reports.getActivityReport(userId, report.id), clicked);
  assert.equal(reports.getActivityReport(userId, report.id, 'scheduled').insights[0].text, '定时生成。');
});

test('manual and scheduled failures do not replace each other or clear an independent success', async t => {
  const { userId, report, manual, at } = weeklyCase(t);
  const clicked = await manual();
  const auto = await reports.generateReportInsights(userId, report.id, 'scheduled');
  assert.equal(auto.insights.length, 0);
  assert.match(auto.insightError || '', /ChatGPT/);
  assert.deepEqual(reports.getActivityReport(userId, report.id), clicked);
  const old = reports.setReportInsightGenerator(async () => { throw new Error('手动失败'); });
  try { assert.equal((await manual()).insightError, '手动失败'); }
  finally { reports.setReportInsightGenerator(old); }
  await reports.runWeeklyReports(at);
  assert.equal(reports.getActivityReport(userId, report.id).insightError, '手动失败');
  assert.match(reports.getActivityReport(userId, report.id, 'scheduled').insightError || '', /ChatGPT/);
  assert.deepEqual(reports.getActivityReport(userId, report.id).insights, clicked.insights);
});

test('an offline rollback check still blocks reused manual text and divergent messages after a route change', async t => {
  const { userId, report, read, at, manual } = weeklyCase(t);
  const { inspectWeeklyRollback } = await import('./weekly-rollback.js');
  const before = inspectWeeklyRollback();
  await reports.runWeeklyReports(at);
  assert.equal(read().length, 1);
  await manual();
  saveAiRouting(userId, { default: work, overrides: {} });
  const saved = reports.getActivityReport(userId, report.id);
  const notices = activityStore.exportUserActivity(userId).notifications;
  const after = inspectWeeklyRollback();
  assert.equal(after.compatible, false);
  assert.equal(after.manualReports, before.manualReports + 1);
  assert.equal(after.divergentCards, before.divergentCards + 1);
  assert.equal(after.scheduledStates, before.scheduledStates + 1);
  for (const value of [userId, report.id, read()[0].id, saved.insights[0].text]) assert.ok(!JSON.stringify(after).includes(value));
  assert.deepEqual(reports.getActivityReport(userId, report.id), saved);
  assert.deepEqual(activityStore.exportUserActivity(userId).notifications, notices);
});

test('rollback refuses legacy or unknown origins and the error left by an unsuccessful manual request', async t => {
  const { userId, report, manual } = weeklyCase(t);
  const { inspectWeeklyRollback } = await import('./weekly-rollback.js');
  const before = inspectWeeklyRollback();
  const save = (text: string | null) => run('UPDATE orbit_activity_reports SET insights=? WHERE id=? AND user_id=?',
    [text, report.id, userId]);
  for (const origin of [undefined, 'scheduled', 'unknown']) {
    save(JSON.stringify([{ text: '历史归纳。', metrics: ['created'], objects: [], origin }]));
    const after = inspectWeeklyRollback();
    assert.equal(after.unmarkedReports, before.unmarkedReports + 1);
    assert.equal(after.compatible, false);
    assert.ok(!JSON.stringify(after).includes('历史归纳'));
  }
  for (const invalid of ['', 'null', '[null]', '{}', 'bad']) {
    save(invalid);
    assert.equal(inspectWeeklyRollback().unreadableReports, before.unreadableReports + 1);
  }
  save('[]');
  assert.deepEqual(inspectWeeklyRollback(), before);
  save(null);
  const old = reports.setReportInsightGenerator(async () => { throw new Error('手动失败'); });
  try { assert.equal((await manual()).insightError, '手动失败'); }
  finally { reports.setReportInsightGenerator(old); }
  const after = inspectWeeklyRollback();
  assert.deepEqual(after, { ...before, manualErrors: before.manualErrors + 1, compatible: false });
  assert.equal(reports.getActivityReport(userId, report.id).insightError, '手动失败');
});

test('foreign restore keeps authorized report text but never copies either account execution error', async t => {
  const { userId, report, manual } = weeklyCase(t);
  const first = await manual();
  const old = reports.setReportInsightGenerator(async () => { throw new Error('手动失败'); });
  try { assert.equal((await manual()).insightError, '手动失败'); }
  finally { reports.setReportInsightGenerator(old); }
  assert.match((await reports.generateReportInsights(userId, report.id, 'scheduled')).insightError || '', /ChatGPT/);
  const { exportConnected, restoreConnected } = await import('./connected-backup.js');
  const other = randomUUID();
  db.createUser({ id: other, email: other + '@example.invalid', password_hash: 'synthetic', role: 'user',
    disabled: 0, created_at: stamp, updated_at: stamp });
  const backup = exportConnected(userId);
  restoreConnected(other, backup, true, new Map());
  const [copy] = exportConnected(other).reports;
  assert.notEqual(copy.id, report.id);
  assert.equal(copy.insight_error, null);
  assert.equal(copy.scheduled_insight_error, null);
  assert.deepEqual(reports.getActivityReport(other, copy.id).insights, first.insights);
  assert.equal(reports.getWeeklyPreferences(other).enabled, false);
  assert.deepEqual(exportConnected(userId), backup);
});
