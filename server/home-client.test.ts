import assert from 'node:assert/strict';
import test from 'node:test';
import { rankHome, readHome } from '../src/services/home.js';
import { latestReport } from '../src/features/home/home-cards.js';
import { CHECKIN_DEFAULT } from '../src/utils/checkin.js';
import { isDisplayTimezone } from '../src/utils/display-timezone.js';

const signal = new AbortController().signal;
const send = (body: unknown, status = 200) => async () => Response.json(body, { status });
const item = { id: 'one', source: 'schedule', href: '/today', title: '整理照片', explanation: '下班前' };
const rules = { date: '2032-02-29', timezone: 'Asia/Shanghai', items: [item], aiAvailable: false };
const report = { id: 'issue', date: rules.date, headline: '合成日报', deliveryStatus: 'RECEIVED', source: 'local' };

test('Home keeps legacy snapshots without kind, greeting or clock and checks rendering inputs', async () => {
  const read = (patch: object) => readHome(send({ ...rules, ...patch }), signal);
  assert.deepEqual((await read({})).items, [item]);
  assert.deepEqual((await read({ items: [] })).items, []);
  assert.equal((await read({ aiAvailable: true, aiManualOnly: true })).aiManualOnly, true);
  for (const zone of ['Asia/Kathmandu', 'Australia/Lord_Howe', 'UTC']) {
    assert.ok(isDisplayTimezone(zone));
    assert.equal((await read({ timezone: zone })).timezone, zone);
  }
  for (const timezone of ['', 'Invalid/Clock', true, null, undefined]) {
    assert.equal(isDisplayTimezone(timezone), false);
    await assert.rejects(read({ timezone }), /首页事项不完整/);
  }
  for (const patch of [
    { aiManualOnly: 'no' }, { aiAvailable: 1 }, { date: '2031-02-29' }, { items: [item, item] },
    { items: [{ ...item, title: [] }] }, { items: [{ ...item, source: 'unknown' }] },
    { items: [{ ...item, explanation: {} }] }, { success: false },
  ]) await assert.rejects(read(patch), /首页事项不完整/);
  await assert.rejects(readHome(send(rules, 206), signal), /首页事项不完整/);
});

test('Home checks the open check-in fields used by its subtitle and record controls', async () => {
  const config = { ...CHECKIN_DEFAULT, name: '阅读' };
  const checkin = { instanceId: 'at-12', projectId: 'read', config, state: 'open', day: rules.date,
    opensAt: rules.date + 'T03:00Z', startsAt: rules.date + 'T04:00Z', endsAt: rules.date + 'T05:00Z' };
  const read = (changes: object) => readHome(send({ ...rules,
    items: [{ ...item, source: 'checkin', href: '/checkin', checkin: { ...checkin, ...changes } }],
  }), signal);
  assert.equal((await read({})).items[0].checkin?.config.name, '阅读');
  for (const changes of [{ projectId: '' }, { startsAt: 'invalid' },
    { startsAt: '2032-02-30T04:00Z' }, { opensAt: '2032-02-29T04:01Z' }, { endsAt: checkin.startsAt },
    { startsAt: '2032-02-29T04:00' }, { config: { ...config, options: {} } },
    { config: { ...config, required: null } }, { config: { ...config, fields: ['missing'] } }]) {
    await assert.rejects(read(changes), /首页事项不完整/);
  }
});

test('recommendations keep manual intent and require a complete, known result', async () => {
  for (const status of ['ready', 'cooldown', 'rules']) {
    const result = await rankHome(async (url, init) => {
      assert.equal(url, '/api/home/recommendations');
      assert.equal(init.method, 'POST');
      assert.deepEqual(JSON.parse(String(init.body)), { refresh: true });
      return Response.json({ status, items: [item] });
    }, signal, true);
    assert.equal(result.status, status);
  }
  for (const data of [{ status: 'ready', items: [item, item] }, { status: 'unknown', items: [] },
    { status: 'error', error: '暂时不可用', items: [] }]) {
    await assert.rejects(rankHome(send(data), signal, false), /首页推荐暂不可用/);
  }
  await assert.rejects(rankHome(send({ status: 'ready', items: [item] }, 202), signal, false), /首页推荐暂不可用/);
});

test('latest report distinguishes missing metadata from no unread issue and preserves edition links', async () => {
  const read = (reports: unknown[], status = 200) => latestReport('example', send({ reports }, status), signal);
  assert.equal(await read([]), undefined);
  assert.equal(await read([{ ...report, shadow: true }]), undefined);
  assert.equal(await read([{ ...report, deliveryStatus: 'CANDIDATE' }]), undefined);
  assert.equal((await read([report]))?.href, '/reports/2032-02-29?source=local');
  const hash = '8'.repeat(64);
  assert.equal((await read([{ ...report, dotUpdate: 0, contentHash: hash }]))?.href, '/reports/2032-02-29?edition=' + hash);
  for (const patch of [{ date: 'tomorrow' }, { headline: {} }, { contentHash: [] }, { source: null }]) {
    await assert.rejects(read([{ ...report, ...patch }]), /日报列表不完整/);
  }
  await assert.rejects(read([], 206), /日报列表不完整/);
});

test('an empty ranking is meaningful for rules, never for a successful model choice', async () => {
  await assert.rejects(rankHome(send({ status: 'ready', items: [] }), signal, true), /首页推荐暂不可用/);
  assert.deepEqual((await rankHome(send({ status: 'rules', items: [] }), signal, false)).items, []);
});

test('an unread edition must keep its exact version and a known status', async () => {
  for (const patch of [{ deliveryStatus: 'unknown' }, { dotUpdate: 0 }, { dotUpdate: 2, contentHash: '' },
    { dotUpdate: 1, contentHash: 'missing' }, { dotUpdate: -1, contentHash: 'a'.repeat(64) }]) {
    await assert.rejects(latestReport('example', send({ reports: [{ ...report, ...patch }] }), signal), /日报列表不完整/);
  }
});
