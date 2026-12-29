import { createTemporaryFixture } from '../scripts/temporary-fixture.js';
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';

const tempDir = createTemporaryFixture('aicalendar-search-test-');
process.env.DATA_DIR = tempDir;

const db = await import('./db.js');
const activity = await import('./activity-store.js');
const scheduleStore = await import('./schedule-store.js');
const library = await import('./library-service.js');
const { searchAll, searchLibraryForAi } = await import('./search-service.js');

await db.initDb();
await activity.initActivityDb();
await scheduleStore.initScheduleDb();
await (await import('./reminder-store.js')).initReminderDb();

const userId = 'search-user';
const otherUserId = 'search-other-user';
const now = new Date().toISOString();
for (const [id, email] of [[userId, 'search@example.com'], [otherUserId, 'other-search@example.com']] as const) {
  db.createUser({
    id,
    email,
    password_hash: 'not-a-real-password',
    role: 'user',
    disabled: 0,
    created_at: now,
    updated_at: now,
  });
}

scheduleStore.createSchedule({
  id: 'search-schedule',
  user_id: userId,
  calendar_id: 'personal',
  type: 'event',
  title: '和产品团队讨论搜索设计',
  description: '确认统一搜索和日程直达',
  start_time: '2026-09-08T10:00:00+08:00',
  end_time: '2026-09-08T11:00:00+08:00',
  all_day: false,
  is_unscheduled: false,
  location: '会议室',
  notes: '记录搜索验收标准',
  category: 'work',
  priority: 'high',
  is_completed: false,
  is_repeated: false,
  reminders: [],
  is_high_risk: false,
});
db.createNoteItem({
  id: 'search-note',
  user_id: userId,
  content: '记下搜索页面需要在手机端可用',
  is_optimized: 0,
  optimization_count: 0,
  optimization_previous_content: null,
  content_revision: 0,
  completed: 0,
  completed_at: null,
  color: 'neutral',
  linked_schedule_ids: '[]',
  created_at: now,
  updated_at: now,
});
activity.createDailyReport({
  userId,
  reportDate: '2026-09-07',
  markdown: '# 日报\n\n今天验证了统一搜索发布流程。',
  contentHash: 'search-report-hash',
});
library.createLibraryEntry(userId, {
  kind: 'article',
  type: 'knowledge',
  title: '搜索系统设计原则',
  content: '统一搜索需要保留权限边界和可解释的结果排序。',
  summary: '记录搜索设计原则',
  tags: ['搜索', '权限'],
  status: 'active',
  sourceType: 'manual',
});
library.createLibraryEntry(otherUserId, {
  kind: 'article',
  type: 'knowledge',
  title: '其他用户的知识原则',
  content: '统一搜索需要保留权限边界和可解释的结果排序。',
  summary: '其他用户的私有资料',
  tags: ['搜索'],
  status: 'active',
  sourceType: 'manual',
});
scheduleStore.createSchedule({
  id: 'other-search-schedule',
  user_id: otherUserId,
  calendar_id: 'personal',
  type: 'event',
  title: '其他用户的搜索日程',
  start_time: '2026-09-08T12:00:00+08:00',
  end_time: '2026-09-08T13:00:00+08:00',
  all_day: false,
  is_unscheduled: false,
  category: 'work',
  priority: 'medium',
  is_completed: false,
  is_repeated: false,
  reminders: [],
  is_high_risk: false,
});

test('统一搜索覆盖日程、记事、日报和知识库，并返回日程直达地址', () => {
  const result = searchAll(userId, { query: '搜索', scope: 'all' });
  assert.deepEqual(Object.keys(result.counts).sort(), ['activity-report','conversation','library','note','reminder','report','schedule','setting','tool']);
  assert.ok(result.results.some(item => item.type === 'schedule'));
  assert.ok(result.results.some(item => item.type === 'note'));
  assert.ok(result.results.some(item => item.type === 'report'));
  assert.ok(result.results.some(item => item.type === 'library'));
  const schedule = result.results.find(item => item.type === 'schedule');
  assert.match(schedule?.target.path || '', /\/schedule\?date=2026-09-08&schedule=search-schedule/);
});

test('统一搜索按 scope 过滤，并隔离其他账号数据', () => {
  const scheduleOnly = searchAll(userId, { query: '搜索', scope: 'schedule' });
  assert.ok(scheduleOnly.results.every(item => item.type === 'schedule'));
  assert.equal(searchAll(userId, { query: '其他用户', scope: 'all' }).results.length, 0);
});

test('AI 知识检索使用有效内容的词法匹配、返回来源卡片元数据并隔离账号', () => {
  const matches = searchLibraryForAi(userId, '请解释历史知识库里的搜索权限边界', 5);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].title, '搜索系统设计原则');
  assert.match(matches[0].snippet, /权限边界/);
  assert.equal(matches[0].sourceId, null);
  assert.equal('content' in matches[0], false);
  assert.equal(searchLibraryForAi(otherUserId, '搜索权限边界', 5).length, 1);
  assert.equal(searchLibraryForAi(userId, '其他用户的私有资料', 5).length, 0);
});

test('knowledge recall excludes YAML source metadata and prefers an honest content summary', () => {
  const item=library.createLibraryEntry(userId,{kind:'article',type:'knowledge',title:'复习方法',content:'---\nsourceId: unique_metadata_only_123\nsourceType: pasted\n---\n\n使用间隔复习巩固记忆。',summary:'介绍间隔复习和主动回忆',tags:['复习'],status:'active',sourceType:'manual'});
  assert.equal(searchLibraryForAi(userId,'unique_metadata_only_123').length,0);
  const result=searchLibraryForAi(userId,'复习').find(match=>match.id===item.entry.id)!;
  assert.ok(result);assert.ok(!result.snippet.includes('sourceId'));assert.equal(result.summary,'介绍间隔复习和主动回忆');
});

test('全局与首页读取都能展示实际搜索服务返回的多类结果、设置与空列表', async () => {
  const { readSearch } = await import('../src/services/search.js');
  for (const limit of [8, 40] as const) {
    for (const query of ['  搜索  ', '设置', '没有这个搜索词-2031', 'qxvznocontent701472']) {
      const expected = searchAll(userId, { query, scope: 'all', limit });
      const actual = await readSearch(async path => {
        const params = new URL(path, 'http://localhost').searchParams;
        return Response.json(searchAll(userId, {
          query: params.get('q'), scope: params.get('scope'), limit: params.get('limit'),
        }));
      }, query, limit, new AbortController().signal);
      assert.deepEqual(actual, JSON.parse(JSON.stringify(expected)));
      if (query.trim() === '搜索') assert.ok(actual.results.length >= 4);
      if (query === '设置') assert.ok(actual.results.some(item => item.type === 'setting'));
      // An embedded settings keyword can itself match the search settings.
      if (query.startsWith('没有')) assert.ok(actual.results.some(item => item.type === 'setting'));
      if (query === 'qxvznocontent701472') assert.deepEqual(actual.results, []);
    }
  }
});
