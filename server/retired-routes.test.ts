import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import test from 'node:test';
import { createTemporaryFixture } from '../scripts/temporary-fixture.js';

test('retired HTTP endpoints require authentication and cannot write through the old clients', async t => {
  const root = createTemporaryFixture('orbit-retired-http-');
  Object.assign(process.env, {
    NODE_ENV: 'test', APP_ENV: 'development', PORT: '0', DATA_DIR: root, JWT_SECRET: randomUUID(),
    ORBIT_OPERATIONS_DIR: path.join(root, 'operations'), BACKGROUND_JOBS_ENABLED: 'false',
    ORBIT_PROACTIVE_ENABLED: 'false', ANDROID_PUSH_ENABLED: 'false', CALDAV_BRIDGE_ENABLED: 'false',
    MAINTENANCE_MODE: 'false', ORBIT_SYSTEM_ALERTS_ENABLED: 'false', ORBIT_PERFORMANCE_ENABLED: 'false',
  });
  const application = await import('./application.js');
  const { createRuntime } = await import('./runtime/bootstrap.js');
  const { createUser } = await import('./db.js');
  const { exportChatDb } = await import('./database/connection.js');
  const { exportScheduleDb } = await import('./schedule-store.js');
  const { exportReminderDb } = await import('./reminder-store.js');
  const { exportActivityDb } = await import('./activity-store.js');
  const { setOrbitWorker } = await import('./orbit-queue.js');
  const { setEmailTransportForTests } = await import('./email-service.js');
  let dispatched = 0;
  setOrbitWorker(async () => { dispatched++; throw new Error('Unexpected work'); });
  setEmailTransportForTests({ async sendMail() { dispatched++; throw new Error('Unexpected mail'); } });
  const runtime = createRuntime({
    ...application, loopbackOnly: true, managedStorage: true, logServiceStarted: () => {},
  });
  const server = await runtime.start();
  t.after(() => runtime.stop());
  const address = server.address();
  assert.ok(address && typeof address !== 'string' && address.address === '127.0.0.1');
  const base = 'http://127.0.0.1:' + address.port;
  const now = new Date().toISOString();
  const accounts = ['first', 'second'].map(id => createUser({
    id, email: id + '@example.invalid', password_hash: 'fixture', role: 'user', disabled: 0,
    created_at: now, updated_at: now,
  }));
  const token = (i: number) => 'Bearer ' + application.signUserToken(accounts[i]);
  const snapshot = () => [exportChatDb, exportScheduleDb, exportReminderDb, exportActivityDb]
    .map(read => createHash('sha256').update(read()).digest('hex'));
  const before = snapshot();
  const methods = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];
  const chat = '旧聊天接口已停用，请使用 /api/ai-chat';
  const cases = [
    { route: '/api/chat', methods, error: chat },
    { route: '/api/permission-response', methods, error: chat },
    { route: '/api/ai-schedule', methods: ['POST'], error: '旧自动写入接口已停用，请使用 /api/ai-chat 并确认计划' },
    { route: '/api/reminders', methods, error: '旧提醒设置接口已停用，请使用 /api/notification-preferences' },
  ];
  for (const { route, methods: supported, error } of cases) {
    for (const method of supported) {
      const body = ['GET', 'HEAD'].includes(method) ? undefined : JSON.stringify({
        text: '明天上午十点提醒我检查草稿', enabled: true, userId: accounts[1].id, confirmed: true,
      });
      const request = (authorization?: string) => fetch(base + route + '?userId=second', {
        method, body, redirect: 'error',
        headers: { 'Content-Type': 'application/json', ...(authorization && { Authorization: authorization }) },
      });
      const label = method + ' ' + route;
      for (const header of [undefined, 'Bearer invalid-fixture']) {
        const denied = await request(header);
        assert.equal(denied.status, 401, label);
        await denied.text();
      }
      for (const i of [0, 1]) {
        const retired = await request(token(i));
        assert.equal(retired.status, 410, label);
        assert.match(retired.headers.get('content-type') || '', /^application\/json\b/, label);
        if (method === 'HEAD') assert.equal(await retired.text(), '', label);
        else assert.deepEqual(await retired.json(), { error }, label);
      }
    }
    assert.deepEqual(snapshot(), before, route);
    assert.equal(dispatched, 0, route);
  }

  // Live endpoints with related names must still serve their own contracts.
  const get = (route: string) => fetch(base + route, { headers: { Authorization: token(0) } });
  const history = await get('/api/ai-schedule/history');
  assert.equal(history.status, 200);
  assert.deepEqual((await history.json()).messages, []);
  const notifications = await get('/api/notification-preferences');
  assert.equal(notifications.status, 200);
  assert.equal(typeof (await notifications.json()).preference.enabled, 'boolean');
});
