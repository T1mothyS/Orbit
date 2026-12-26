import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { createTemporaryFixture } from '../scripts/temporary-fixture.js';

const root = createTemporaryFixture('orbit-in-app-observations-');
Object.assign(process.env, {
  DATA_DIR: root, NODE_ENV: 'test', APP_ENV: 'development', APP_TIMEZONE: 'UTC',
  BACKGROUND_JOBS_ENABLED: 'false', ORBIT_PROACTIVE_ENABLED: 'false',
  SMTP_PASS: '', IMAP_PASS: '', BACKUP_ENCRYPTION_KEY: 'synthetic-only',
});
const api = await import('./index.js');
await api.initializeServer();
const db = await import('./db.js');
const store = await import('./activity-store.js');
const chat = await import('./notification-chat.js');
const { queryOne, run } = await import('./database/connection.js');
const { withPersistenceTransaction } = await import('./persistence.js');
const server = api.app.listen(0, '127.0.0.1');
await new Promise<void>(resolve => server.once('listening', resolve));
const address = server.address();
assert.ok(address && typeof address !== 'string');
const base = `http://127.0.0.1:${address.port}/api/`;
test.after(async () => {
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
});

const now = () => new Date().toISOString();
function account() {
  const id = randomUUID();
  const user = db.createUser({ id, email: id + '@example.invalid', password_hash: 'synthetic',
    role: 'user', disabled: 0, created_at: now(), updated_at: now() });
  chat.setInAppEnabled(id, true);
  return user;
}
type Account = ReturnType<typeof account>;

async function request(actor: Account | null, path: string, body?: unknown) {
  const response = await fetch(base + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { ...(actor ? { Authorization: 'Bearer ' + api.signUserToken(actor) } : {}),
      'Content-Type': 'application/json', Connection: 'close' },
    body: JSON.stringify(body),
  });
  const data = await response.json() as any;
  return { status: response.status, cache: response.headers.get('Cache-Control'), data };
}
const post = (actor: Account | null, observations: unknown) => request(actor, 'notifications/in-app', { observations });

function delivery(owner = account(), sourceType = 'notice') {
  const { id } = store.enqueueNotification({ userId: owner.id, channel: 'in_app', sourceType,
    sourceId: randomUUID(), kind: 'regular', scheduledAt: now(), dedupeKey: randomUUID(),
    title: 'fixture title', body: 'fixture body' });
  chat.processInAppNotifications();
  const mapping = queryOne<{ message_id: string }>('SELECT message_id FROM orbit_notification_messages WHERE notification_id=? AND user_id=?', [id, owner.id]);
  assert.ok(mapping);
  const messageId = mapping.message_id;
  const history = async () => {
    const result = await request(owner, 'ai-schedule/history');
    assert.equal(result.status, 200);
    return result.data.messages.find((m: { id: string }) => m.id === messageId)?.orbitMeta;
  };
  const report = (...events: string[]) => ({ id, messageId, events });
  const item = () => store.getNotification(id, owner.id)!;
  const read = () => store.notificationReceipt(id, owner.id)!;
  assert.equal(item().status, 'sent');
  return { id, messageId, owner, report, read, item, history };
}

test('history and transport are not card observations, each new event retains its first time', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const x = delivery();
  const initial = x.read();
  assert.equal(initial.acceptedBy, 'in_app');
  assert.deepEqual((await x.history()).inAppReceipt, { messageId: x.messageId, received: false, displayed: false, viewed: false });
  assert.deepEqual(x.read(), initial);
  assert.equal(x.item().readAt, null);
  t.mock.timers.tick(500);
  const received = now();
  const reply = await post(x.owner, [x.report('received')]);
  assert.equal(reply.status, 200);
  assert.equal(reply.cache, 'private, no-store');
  assert.deepEqual(reply.data, { recorded: 1 });
  assert.equal(x.read().deviceReceiptAt, received);
  assert.equal(x.read().displayedAt, null);
  assert.equal(x.read().viewedAt, null);
  assert.equal(x.item().readAt, null);
  t.mock.timers.tick(500);
  const displayed = now();
  assert.equal((await post(x.owner, [x.report('displayed')])).data.recorded, 1);
  assert.equal(x.item().readAt, displayed);
  assert.equal(x.read().displayedAt, displayed);
  assert.equal(x.read().viewedAt, null);
  t.mock.timers.tick(500);
  const viewed = now();
  assert.equal((await post(x.owner, [{ ...x.report('viewed'), at: '2040-01-01' }])).data.recorded, 1);
  const saved = x.read(), updated = x.item().updatedAt;
  assert.equal(saved.viewedAt, viewed);
  assert.equal(saved.deviceReceiptAt, received);
  assert.equal(saved.displayedAt, displayed);
  assert.equal(saved.attempts.length, 1);
  t.mock.timers.tick(60_000);
  assert.equal((await post(x.owner, [x.report('received', 'displayed', 'viewed')])).data.recorded, 1);
  assert.deepEqual(x.read(), saved);
  assert.equal(x.item().updatedAt, updated);
  assert.equal(x.item().readAt, displayed);
  assert.deepEqual((await x.history()).inAppReceipt, { messageId: x.messageId, received: true, displayed: true, viewed: true });
  await store.initActivityDb();
  assert.deepEqual(x.read(), saved);
});

test('an explicit card interaction or an old read cannot imply a measured display or device receipt', async () => {
  const x = delivery(), y = delivery(x.owner);
  assert.equal((await request(x.owner, 'notifications/' + x.id + '/read', {})).status, 200);
  assert.ok(x.item().readAt);
  assert.equal(x.read().deviceReceiptAt, null);
  assert.equal(x.read().displayedAt, null);
  assert.equal(x.read().viewedAt, null);
  assert.equal((await post(y.owner, [y.report('viewed')])).data.recorded, 1);
  assert.ok(y.read().viewedAt);
  assert.equal(y.item().readAt, y.read().viewedAt);
  assert.equal(y.read().displayedAt, null);
  assert.equal(y.read().deviceReceiptAt, null);
});

test('a bounded batch checks both the signed-in owner and the original chat message', async () => {
  const x = delivery(), other = delivery(), y = delivery(x.owner);
  const before = x.read();
  const received = x.report('received');
  assert.equal((await request(x.owner, 'notifications/' + x.id + '/read', { inAppReadOnlyMessageId: x.messageId })).status, 409);
  assert.equal(x.item().readAt, null);
  assert.equal((await post(null, [received])).status, 401);
  for (const invalid of [null, [], Array(51).fill(received), [received, { ...received, events: ['read'] }],
    [x.report()], [x.report('toString')], [x.report('received', 'received')], [{ ...received, messageId: '' }]]) {
    assert.equal((await post(x.owner, invalid)).status, 400);
  }
  assert.deepEqual(x.read(), before);
  assert.equal((await post(other.owner, [{ ...received, userId: x.owner.id }])).data.recorded, 0);
  const mixed = await post(x.owner, [
    { ...received, messageId: y.messageId }, { ...received, messageId: other.messageId },
    other.report('viewed'), y.report('received', 'displayed'),
  ]);
  assert.deepEqual(mixed.data, { recorded: 1 });
  assert.deepEqual(x.read(), before);
  assert.equal(other.read().viewedAt, null);
  assert.ok(y.read().displayedAt);
  assert.equal(y.read().viewedAt, null);
  run('DELETE FROM ai_schedule_messages WHERE user_id=? AND id=?', [x.owner.id, x.messageId]);
  assert.equal((await post(x.owner, [received])).data.recorded, 0);
  assert.deepEqual(x.read(), before);
});

test('personal replacement cannot confer observations or revive a linked callback', async () => {
  const x = delivery();
  assert.equal((await post(x.owner, [x.report('received')])).data.recorded, 1);
  const backup = store.exportUserActivity(x.owner.id);
  const row = backup.notifications[0] as any;
  assert.equal(row.attempt_control, undefined);
  row.attempt_control = JSON.stringify({ inApp: { viewedAt: now() } });
  withPersistenceTransaction(() => store.restoreUserActivity(x.owner.id, backup, 'replace'));
  assert.equal(x.read().state, 'imported');
  assert.equal(x.read().deviceReceiptAt, null);
  assert.equal(x.read().viewedAt, null);
  const history = await x.history();
  assert.equal(history.inAppReceipt, null);
  assert.equal(history.inAppReadOnlyMessageId, x.messageId);
  assert.equal((await post(x.owner, [x.report('displayed', 'viewed')])).data.recorded, 0);
  assert.equal(x.item().readAt, null);
  const ack = (messageId: string) => request(x.owner, 'notifications/' + x.id + '/read', { inAppReadOnlyMessageId: messageId });
  assert.equal((await ack('different')).status, 409);
  assert.equal(store.listNotifications(x.owner.id, { unreadOnly: true }).length, 1);
  assert.equal((await ack(x.messageId)).status, 200);
  const readAt = x.item().readAt;
  assert.ok(readAt);
  assert.equal((await ack(x.messageId)).status, 200);
  assert.equal(x.item().readAt, readAt);
  assert.equal(store.listNotifications(x.owner.id, { unreadOnly: true }).length, 0);
  assert.equal(x.read().deviceReceiptAt, null);
  assert.equal(x.read().displayedAt, null);
  assert.equal(x.read().viewedAt, null);
});

test('a system card checks the live role before recording observations', async () => {
  const user = account();
  db.updateUserRole(user.id, 'admin');
  const x = delivery(db.getUserById(user.id)!, 'system_event');
  assert.equal((await post(x.owner, [x.report('received')])).data.recorded, 1);
  db.updateUserRole(user.id, 'user');
  const current = db.getUserById(user.id)!;
  assert.equal((await post(current, [x.report('displayed')])).data.recorded, 0);
  assert.equal(x.read().displayedAt, null);
  assert.equal(x.item().readAt, null);
  const history = (await request(current, 'ai-schedule/history')).data.messages;
  assert.equal(history.find((m: any) => m.id === x.messageId).orbitMeta.inAppReceipt, null);
});

for (const count of [1, 3]) {
  test('one durable update per new page, no duplicate write and rollback on failure, cards=' + count, async t => {
    const owner = account();
    const cards = Array.from({ length: count }, () => delivery(owner));
    const events = cards.map(({ id, messageId }) => ({ id, messageId, events: ['displayed' as const] }));
    const before = cards.map(card => card.read());
    const rename = fs.renameSync;
    const target = path.join(root, 'activity.db');
    let inject = true, writes = 0;
    t.mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
      if (String(to) === target) {
        if (inject) {
          inject = false;
          throw Object.assign(new Error('synthetic persistence failure'), { code: 'EIO' });
        }
        writes++;
      }
      rename(from, to);
    });
    const commit = () => chat.observeInAppCards(owner.id, events);
    assert.throws(commit);
    assert.equal(inject, false);
    assert.deepEqual(cards.map(card => card.read()), before);
    await store.initActivityDb();
    assert.deepEqual(cards.map(card => card.read()), before);
    writes = 0;
    assert.equal(commit(), count);
    assert.equal(writes, 1);
    assert.equal(commit(), count);
    assert.equal(writes, 1);
    for (const card of cards) {
      assert.ok(card.read().displayedAt);
      assert.equal(card.read().displayedAt, card.item().readAt);
      assert.equal(card.read().viewedAt, null);
    }
  });
}

test('the client groups card events and only retries the original observations within the same login', async t => {
  const { inAppReporter } = await import('../src/services/in-app-receipts.js');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls: { id: string; messageId: string; events: string[] }[][] = [];
  let active = true, status = 503;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, '/api/notifications/in-app');
    assert.equal(init.method, 'POST');
    calls.push(JSON.parse(String(init.body)).observations);
    return new Response('{}', { status });
  });
  const report = inAppReporter(() => active ? { 'X-Example': 'synthetic' } : null);
  const flush = () => new Promise<void>(resolve => setImmediate(resolve));
  for (let i = 0; i < 51; i++) {
    report('id-' + i, 'message-' + i, 'received');
    report('id-' + i, 'message-' + i, 'received');
    report('id-' + i, 'message-' + i, 'displayed');
  }
  await flush();
  assert.deepEqual(calls.map(c => c.length), [50, 1]);
  assert.ok(calls.flat().every(c => c.events.join(',') === 'received,displayed'));
  t.mock.timers.tick(999);
  assert.equal(calls.length, 2);
  t.mock.timers.tick(1);
  await flush();
  assert.deepEqual(calls.slice(0, 2), calls.slice(2));
  status = 429;
  t.mock.timers.tick(5000);
  await flush();
  assert.equal(calls.length, 6);
  t.mock.timers.tick(60_000);
  assert.equal(calls.length, 6);
  status = 400;
  report('new', 'message', 'viewed');
  await flush();
  t.mock.timers.tick(60_000);
  assert.equal(calls.length, 7);
  status = 503;
  report('last', 'message', 'viewed');
  await flush();
  assert.equal(calls.length, 8);
  assert.deepEqual(calls.at(-1)?.[0].events, ['viewed']);
  active = false;
  t.mock.timers.tick(60_000);
  report('old', 'message', 'received');
  await flush();
  assert.equal(calls.length, 8);
});

test('only distinct measured portions count on a tall card and a changed layout resets the measurement', async () => {
  const { visibleSections } = await import('../src/services/in-app-visibility.js');
  const enough = visibleSections();
  const measure = (top: number, height: number, clipWidth = 100, cardHeight = 1100) =>
    enough({ top: -top, height: cardHeight, width: 100 }, { top: 0, height, width: clipWidth });
  assert.equal(measure(0, 400), false);
  for (let i = 0; i < 100; i++) assert.equal(measure(0, 400), false);
  assert.equal(measure(149, 400), false);
  assert.equal(measure(150, 400), true);
  assert.equal(measure(0, 450, 100, 2000), false);
  assert.equal(measure(1600, 400, 100, 2000), false);
  assert.equal(measure(451, 149, 100, 2000), false);
  assert.equal(measure(450, 150, 100, 2000), true);
  assert.equal(measure(0, 600, 50, 1200), false);
  assert.equal(measure(0, 600, 75, 1200), false);
  assert.equal(measure(600, 200, 100, 1200), true);
});

test('missing send times only permit the original read, and damaged card data cannot acknowledge it', async () => {
  const x = delivery();
  const SQL = await (await import('sql.js')).default();
  const file = path.join(root, 'activity.db');
  const disk = new SQL.Database(store.exportActivityDb());
  try {
    disk.run('UPDATE notification_deliveries SET sent_at=NULL,attempt_log=NULL WHERE id=?', [x.id]);
    fs.writeFileSync(file, disk.export());
  } finally { disk.close(); }
  await store.initActivityDb();
  assert.equal(x.item().sentAt, null);
  assert.equal(x.read().state, 'sent');
  const history = await x.history();
  assert.equal(history.inAppReceipt, null);
  assert.equal(history.inAppReadOnlyMessageId, x.messageId);
  const ack = (id: unknown) => request(x.owner, 'notifications/' + x.id + '/read', { inAppReadOnlyMessageId: id });
  assert.equal((await ack({})).status, 400);
  assert.equal((await post(x.owner, [x.report('received', 'displayed')])).data.recorded, 0);
  const old = queryOne<{ orbit_meta: string }>('SELECT orbit_meta FROM ai_schedule_messages WHERE id=?', [x.messageId])!;
  for (const value of ['{', 'null', '[]', '"text"']) {
    run('UPDATE ai_schedule_messages SET orbit_meta=? WHERE id=?', [value, x.messageId]);
    assert.equal((await ack(x.messageId)).status, 409);
    assert.equal(x.item().readAt, null);
    assert.equal((await post(x.owner, [x.report('viewed')])).data.recorded, 0);
  }
  run('UPDATE ai_schedule_messages SET orbit_meta=? WHERE id=?', [old.orbit_meta, x.messageId]);
  assert.equal((await ack(x.messageId)).status, 200);
  assert.ok(x.item().readAt);
  assert.deepEqual([x.read().deviceReceiptAt, x.read().displayedAt, x.read().viewedAt], [null, null, null]);
});

test('side clipping in one section cannot erase the measured width of a different section', async () => {
  const { visibleSections } = await import('../src/services/in-app-visibility.js');
  const run = (spans: number[][]) => {
    const enough = visibleSections();
    return spans.map(([top, height, width]) =>
      enough({ top: -top, height: 1100, width: 100 }, { top: 0, height, width }));
  };
  assert.deepEqual(run([[0, 400, 60], [610, 400, 100]]), [false, true]);
  assert.deepEqual(run([[0, 400, 60], [610, 309, 100], [0, 400, 55], [100, 100, 61]]),
    [false, false, false, true]);
  assert.deepEqual(run([[0, 400, 100], [200, 449, 60], [650, 1, 60]]), [false, false, true]);
});
