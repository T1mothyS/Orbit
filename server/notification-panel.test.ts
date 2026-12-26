import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createTemporaryFixture } from '../scripts/temporary-fixture.js';
import type { NotificationChannel } from './activity-store.js';

const root = createTemporaryFixture('orbit-receipt-list-');
Object.assign(process.env, {
  DATA_DIR: root, NODE_ENV: 'test', APP_ENV: 'development', APP_TIMEZONE: 'UTC',
  BACKGROUND_JOBS_ENABLED: 'false', ORBIT_PROACTIVE_ENABLED: 'false',
  SMTP_PASS: '', IMAP_PASS: '', BACKUP_ENCRYPTION_KEY: 'synthetic-only',
});
const api = await import('./index.js');
await api.initializeServer();
const db = await import('./db.js');
const store = await import('./activity-store.js');
const server = api.app.listen(0, '127.0.0.1');
await new Promise<void>(resolve => server.once('listening', resolve));
const address = server.address();
assert.ok(address && typeof address !== 'string');
const base = `http://127.0.0.1:${address.port}/api/notifications`;
test.after(async () => {
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
});

const now = () => new Date().toISOString();
function account(role: 'user' | 'admin' = 'user') {
  const id = randomUUID();
  return db.createUser({ id, email: id + '@example.invalid', password_hash: 'synthetic',
    role, disabled: 0, created_at: now(), updated_at: now() });
}
type Account = ReturnType<typeof account>;
async function request(actor: Account | null, path = '/receipts', body?: object) {
  const response = await fetch(base + path, { method: body ? 'POST' : 'GET',
    headers: { ...(actor && { Authorization: 'Bearer ' + api.signUserToken(actor) }),
      'Content-Type': 'application/json', Connection: 'close' }, body: JSON.stringify(body) });
  const data = response.headers.get('content-type')?.includes('application/json') ? await response.json() : {};
  return { status: response.status, cache: response.headers.get('cache-control'), data: data as any };
}
function enqueue(owner: Account, channel: NotificationChannel = 'email', sourceType = 'reminder') {
  return store.enqueueNotification({ userId: owner.id, sourceType, sourceId: randomUUID(), channel,
    kind: 'regular', scheduledAt: now(), dedupeKey: 'internal-key-' + randomUUID(),
    title: '合成标题 ' + randomUUID(), body: 'private text never returned' });
}

test('same-time receipt pages only contain the current account, never repeat an anchor or load push data', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const owner = account(), other = account();
  const otherItem = enqueue(other);
  const push = enqueue(owner, 'push');
  const items = Array.from({ length: 23 }, (_, i) => enqueue(owner, i % 3 === 1 ? 'in_app' : i % 3 === 2 ? 'browser' : 'email'));
  assert.equal((await request(null)).status, 401);
  const first = await request(owner, '/receipts?userId=' + other.id);
  assert.equal(first.status, 200);
  assert.equal(first.cache, 'private, no-store');
  const seen: string[] = [];
  let page = first.data;
  for (const size of [10, 10, 3]) {
    assert.equal(page.items.length, size);
    assert.equal(page.nextBefore, size === 10 ? page.items.at(-1).receipt.deliveryId : null);
    for (const { title, scheduledAt, receipt } of page.items) {
      const item = items.find(x => x.id === receipt.deliveryId)!;
      seen.push(receipt.deliveryId);
      assert.equal(title, item.title);
      assert.equal(scheduledAt, item.scheduledAt);
      assert.deepEqual(receipt, store.notificationReceipt(item.id, owner.id));
    }
    const raw = JSON.stringify(page);
    for (const value of [owner.id, owner.email, otherItem.title, other.id, push.title, 'internal-key-', 'private text', 'lastError', 'attemptId']) {
      assert.equal(raw.includes(value), false);
    }
    if (page.nextBefore) {
      t.mock.timers.tick(1000);
      enqueue(owner);
      page = (await request(owner, '/receipts?before=' + page.nextBefore)).data;
    }
  }
  assert.deepEqual(seen, items.map(x => x.id).sort().reverse());
  for (const anchor of [otherItem.id, push.id, randomUUID()]) {
    assert.equal((await request(owner, '/receipts?before=' + anchor)).status, 409);
  }
  for (const query of ['before=', 'before=' + 'a'.repeat(201), 'before=a&before=b', 'attention=maybe', 'attention=1&attention=1']) {
    assert.equal((await request(owner, '/receipts?' + query)).status, 400);
  }
});

test('attention surfaces holds and unresolved attempts, respects each new revision, and never records a view', async () => {
  const owner = account(), queued = enqueue(owner), open = enqueue(owner), imported = enqueue(owner, 'browser');
  const requestAttention = async () => {
    const response = await request(owner, '/receipts?attention=1');
    assert.equal(response.status, 200);
    return response.data.items.map((r: any) => r.receipt);
  };
  assert.deepEqual(await requestAttention(), []);
  const before = store.notificationReceipt(queued.id, owner.id)!;
  const pause = { revision: before.revision, action: 'pause', confirm: true };
  assert.equal((await request(owner, '/' + queued.id + '/control', pause)).status, 200);
  const lease = store.leaseNotification(open.id, owner.id);
  assert.ok(lease && store.startNotificationSubmission(lease, 'private-linkage'));
  assert.ok(store.finishNotification(lease, 'unknown'));
  const captures = await requestAttention();
  assert.equal(captures.length, 2);
  const held = captures.find((r: any) => r.deliveryId === queued.id);
  assert.equal(held.state, 'paused');
  assert.deepEqual(held.actions, ['resume']);
  const unknown = captures.find((r: any) => r.deliveryId === open.id);
  assert.equal(unknown.state, 'uncertain');
  assert.deepEqual(unknown.actions, ['pause', 'review']);
  const live = store.notificationReceipt(open.id, owner.id);
  assert.ok(live);
  assert.deepEqual(unknown, live);
  assert.equal(JSON.stringify(captures).includes('private-linkage'), false);
  assert.equal((await request(owner, '/' + queued.id + '/control', pause)).status, 409);
  assert.equal((await request(owner, '/' + queued.id + '/control', { ...pause, action: 'resume', revision: held.revision })).status, 200);
  assert.equal((await request(owner, '/' + open.id + '/control', {
    revision: unknown.revision, action: 'review', result: 'stop', confirm: true,
  })).status, 200);
  assert.deepEqual(await requestAttention(), []);
  for (const id of [queued.id, open.id, imported.id]) {
    assert.equal(store.getNotification(id, owner.id)?.readAt, null);
    assert.equal(store.notificationReceipt(id, owner.id)?.viewedAt, null);
  }
  const file = store.exportUserActivity(owner.id);
  const { withPersistenceTransaction } = await import('./persistence.js');
  withPersistenceTransaction(() => store.restoreUserActivity(owner.id, file, 'replace'));
  assert.deepEqual(await requestAttention(), []);
  const restored = (await request(owner)).data.items;
  assert.equal(restored.length, 3);
  assert.ok(restored.every((row: any) => row.receipt.state === 'imported' && !row.receipt.actions.length));
  const history = restored.find((r: any) => r.receipt.deliveryId === open.id).receipt;
  assert.equal(history.importedHistory[0].outcome, 'unknown');
  assert.equal(history.queuedAt, null);
});

test('admin-only notices are omitted after a role change, including old read and retry entry points', async () => {
  const admin = account('admin');
  const event = enqueue(admin, 'in_app', 'system_event'), regular = enqueue(admin, 'in_app');
  const initial = await request(admin);
  assert.equal(initial.status, 200);
  const receipt = initial.data.items.find((r: any) => r.receipt.deliveryId === event.id).receipt;
  assert.equal(receipt.state, 'pending');
  db.updateUserRole(admin.id, 'user');
  const current = db.getUserById(admin.id)!;
  const list = await request(current);
  assert.deepEqual(list.data.items.map((r: any) => r.receipt.deliveryId), [regular.id]);
  assert.equal((await request(current, '/receipts?before=' + event.id)).status, 409);
  assert.equal((await request(current, '/' + event.id + '/receipt')).status, 404);
  assert.equal((await request(current, '/' + event.id + '/control', {
    confirm: true, revision: receipt.revision, action: 'pause',
  })).status, 404);
  assert.equal((await request(current, '/' + event.id + '/retry', {})).status, 404);
  assert.equal(store.notificationReceipt(event.id, admin.id)?.state, 'pending');
  store.markNotificationSent(event.id);
  const legacy = await request(current, '');
  assert.equal(legacy.data.unread, 0);
  assert.deepEqual(legacy.data.notifications.map((n: any) => n.id), [regular.id]);
  assert.equal((await request(current, '/' + event.id + '/read', {})).status, 404);
  assert.equal(store.getNotification(event.id, admin.id)?.readAt, null);
});

test('the original notification feed respects current visibility before limiting and counting', async () => {
  const admin = account('admin');
  const event = enqueue(admin, 'in_app', 'system_event');
  store.markNotificationSent(event.id);
  assert.equal((await request(admin, '')).data.unread, 1);
  db.updateUserRole(admin.id, 'user');
  const current = db.getUserById(admin.id)!;
  const legacy = await request(current, '?limit=1');
  const read = await request(current, '/' + event.id + '/read', {});
  const receipt = await request(current, '/' + event.id + '/receipt');
  assert.deepEqual([legacy.data.notifications.length, legacy.data.unread, read.status, receipt.status], [0, 0, 404, 404]);
  assert.equal(store.getNotification(event.id, admin.id)?.readAt, null);
});

test('receipt labels distinguish an exhausted budget from a due-now retry without a date', async t => {
  const { receiptLabel } = await import('../src/features/settings/sections/receiptPresentation.js');
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  for (const [outcome, limit] of [['rejected', 1], ['not_submitted', 4]] as const) {
    const owner = account();
    const { notification: { id } } = store.enqueueNotificationDetailed({ userId: owner.id, sourceType: 'reminder', sourceId: randomUUID(),
      kind: 'regular', channel: 'email', scheduledAt: now(), dedupeKey: randomUUID(), maxAttempts: limit,
      title: '合成提醒', body: 'budget' });
    for (let number = 1; number <= limit; number++) {
      const lease = store.leaseNotification(id, owner.id)!;
      assert.ok(lease);
      if (outcome === 'rejected') assert.ok(store.startNotificationSubmission(lease, 'synthetic'));
      assert.ok(store.finishNotification(lease, outcome));
      const current = store.notificationReceipt(id, owner.id)!;
      if (number < limit) {
        assert.equal(receiptLabel(current), '等待重试');
        t.mock.timers.tick(Date.parse(current.nextRetryAt!) - Date.now() + 1);
      }
    }
    await store.initActivityDb();
    const item = (await request(owner)).data.items[0];
    assert.equal(item.receipt.state, 'retry');
    assert.equal(item.receipt.nextRetryAt, null);
    assert.deepEqual(item.receipt.actions, []);
    assert.equal(store.leaseNotification(id, owner.id), null);
    assert.equal(receiptLabel(item.receipt), '已停止自动重试');
  }
  const owner = account(), job = enqueue(owner);
  assert.ok(store.leaseNotification(job.id, owner.id));
  await store.initActivityDb();
  const interrupted = store.notificationReceipt(job.id, owner.id)!;
  assert.equal(interrupted.state, 'retry');
  assert.equal(interrupted.nextRetryAt, null);
  assert.equal(receiptLabel(interrupted), '等待重试');
  assert.ok(store.leaseNotification(job.id, owner.id));
});

test('an administrator-only browser alert disappears before a later page can claim it', async () => {
  const admin = account('admin');
  const item = enqueue(admin, 'browser', 'system_event');
  store.markNotificationSent(item.id);
  const visible = await request(admin, '?popup=1');
  assert.deepEqual(visible.data.popups.map((n: any) => n.id), [item.id]);
  db.updateUserRole(admin.id, 'user');
  const current = db.getUserById(admin.id)!;
  assert.deepEqual((await request(current, '?popup=1')).data.popups, []);
  const response = await request(current, '/' + item.id + '/browser', {
    event: 'received', revision: visible.data.popups[0].browserRevision,
  });
  assert.equal(response.status, 404);
  assert.equal(store.notificationReceipt(item.id, admin.id)?.deviceReceiptAt, null);
});

test('a long personal history identifier can always be followed without copying it into the cursor', async () => {
  const owner = account();
  enqueue(owner);
  const file = store.exportUserActivity(owner.id);
  const sample = file.notifications[0] as Record<string, unknown>;
  for (const at of [now(), '2020-01-02T02:00:00+0800']) {
    const deliveries = Array.from({ length: 22 }, (_, i) => ({
      ...sample, id: '合成旧档/' + String(i).padStart(2, '0') + 'a'.repeat(201), created_at: at,
      dedupe_key: randomUUID(),
    }));
    store.restoreUserActivity(owner.id, { ...file, notifications: deliveries }, 'replace');
    const seen: string[] = [];
    let path = '/receipts';
    let cursor = '';
    for (const count of [10, 10, 2]) {
      const response = await request(owner, path);
      assert.equal(response.status, 200);
      assert.equal(response.data.items.length, count);
      seen.push(...response.data.items.map((row: any) => row.receipt.deliveryId));
      const next = response.data.nextBefore;
      if (count === 2) { assert.equal(next, null); break; }
      assert.ok(typeof next === 'string' && next.length <= 200);
      assert.ok(!next.includes('合成旧档') && !next.includes('a'.repeat(40)));
      cursor = next;
      const wrongRank = next.replace(/^~\d+\./, '~0.');
      assert.notEqual(wrongRank, next);
      assert.equal((await request(owner, '/receipts?before=' + encodeURIComponent(wrongRank))).status, 409);
      path = '/receipts?before=' + encodeURIComponent(next);
      assert.equal((await request(account(), path)).status, 409);
    }
    assert.deepEqual(seen, deliveries.map(r => r.id).reverse());
    store.restoreUserActivity(owner.id, { ...file, notifications: [] }, 'replace');
    assert.equal((await request(owner, '/receipts?before=' + encodeURIComponent(cursor))).status, 409);
  }
});

test('client observation dates require a real instant, while old scheduling offsets remain readable', async () => {
  const { fetchReceipts, receiptTime } = await import('../src/features/settings/sections/receiptPresentation.js');
  const owner = account(), item = enqueue(owner, 'in_app');
  store.markNotificationSent(item.id);
  const page = (await request(owner)).data;
  const receipt = page.items[0].receipt;
  page.items[0].scheduledAt = receipt.createdAt = '2020-01-02T02:00:00+0800';
  const load = () => fetchReceipts(async () => Response.json(page), false, null, new AbortController().signal);
  const original = (await load()).items[0];
  assert.equal(receiptTime(original.scheduledAt), receiptTime('2020-01-01T18:00:00.000Z'));
  for (const bad of ['2030-02-30T08:30:00.000Z', '2030-03-01T24:00:00.000Z', '2030-01-01T10:00:00']) {
    receipt.viewedAt = bad;
    await assert.rejects(load(), /格式不完整/);
  }
  receipt.viewedAt = '2032-02-29T08:30:00.000Z';
  assert.equal((await load()).items[0].receipt.viewedAt, receipt.viewedAt);
});
