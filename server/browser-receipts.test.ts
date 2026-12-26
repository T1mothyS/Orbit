import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import initSqlJs from 'sql.js';
import test, { type TestContext } from 'node:test';
import { createTemporaryFixture } from '../scripts/temporary-fixture.js';

const root = createTemporaryFixture('orbit-browser-receipts-');
Object.assign(process.env, { DATA_DIR: root, NODE_ENV: 'test', APP_ENV: 'development', APP_TIMEZONE: 'UTC',
  BACKGROUND_JOBS_ENABLED: 'false', ORBIT_PROACTIVE_ENABLED: 'false', BACKUP_ENCRYPTION_KEY: 'synthetic-only',
  SMTP_PASS: '', IMAP_PASS: '' });
const api = await import('./index.js');
await api.initializeServer();
const db = await import('./db.js');
const store = await import('./activity-store.js');
const { processNotificationQueue } = await import('./notification-service.js');
const { withPersistenceTransaction } = await import('./persistence.js');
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
const SQL = await initSqlJs();

function legacyOffers(id: string) {
  const disk = new SQL.Database(fs.readFileSync(path.join(root, 'activity.db')));
  try {
    const select = disk.prepare(`SELECT id FROM notification_deliveries WHERE id=? AND
      (status IN ('pending','failed','sending') OR (channel='browser' AND status='sent' AND read_at IS NULL))`);
    try { select.bind([id]); return select.step(); }
    finally { select.free(); }
  } finally { disk.close(); }
}
function account() {
  const id = randomUUID();
  const user = db.createUser({ id, email: id + '@example.invalid', password_hash: 'synthetic', role: 'user',
    disabled: 0, created_at: now(), updated_at: now() });
  const pref = db.upsertReminder({ id, user_id: id, enabled: 1, hour: 9, minute: 0, timezone: 'UTC',
    email_enabled: 0, browser_enabled: 1, created_at: now(), updated_at: now() });
  return { id, user, pref };
}
type Account = ReturnType<typeof account>;
let day = 0;
async function fixture(t: TestContext, quiet = false) {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2032-01-01T09:00:00Z') + day++ * 86_400_000 });
  const owner = account(), other = account();
  if (quiet) db.upsertReminder({ ...owner.pref, quiet_hours_enabled: 1, quiet_start: '08:00', quiet_end: '10:00' });
  const submit = (channel: 'email' | 'browser' = 'browser') => store.enqueueNotification({
    userId: owner.id, sourceType: 'reminder', sourceId: 'demo', kind: 'regular', channel, title: 'private fixture',
    body: 'private content', scheduledAt: now(), dedupeKey: randomUUID(),
  }).id;
  const id = submit();
  if (quiet) {
    await processNotificationQueue();
    assert.equal(store.getNotification(id, owner.id)?.attempts, 0);
    t.mock.timers.tick(60 * 60_000);
  }
  await processNotificationQueue();
  assert.equal(store.getNotification(id, owner.id)?.status, 'sent');
  const request = async (path: string, actor: Account | null, body?: unknown) => {
    const response = await fetch(base + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { ...(actor ? { Authorization: 'Bearer ' + api.signUserToken(actor.user) } : {}),
        'Content-Type': 'application/json', Connection: 'close' },
      body: JSON.stringify(body),
    });
    const data = await response.json() as any;
    return { status: response.status, cache: response.headers.get('Cache-Control'), data };
  };
  const read = () => store.notificationReceipt(id, owner.id)!;
  const item = () => store.getNotification(id, owner.id)!;
  const popups = async () => (await request('?popup=1', owner)).data.popups as { id: string; browserRevision: string }[];
  const post = (body: object, actor: Account | null = owner, target = id) =>
    request('/' + target + '/browser?userId=' + owner.id, actor, { ...body, userId: owner.id });
  const receive = async () => {
    const [candidate] = await popups();
    assert.ok(candidate && candidate.id === id);
    const reply = await post({ event: 'received', revision: candidate.browserRevision });
    assert.equal(reply.status, 200);
    assert.equal(reply.cache, 'private, no-store');
    assert.equal(typeof reply.data.observationId, 'string');
    return reply.data.observationId as string;
  };
  return { owner, other, id, request, post, popups, read, item, receive, submit };
}

test('one device observation at a time, owner-bound, with independent first receipt times', async t => {
  const x = await fixture(t);
  const initial = x.read();
  const visibility = await x.request('?popup=1', x.owner);
  assert.equal(visibility.cache, 'private, no-store');
  assert.deepEqual(initial, x.read());
  assert.equal(initial.acceptedBy, 'browser');
  assert.equal(initial.deviceReceiptAt, null);
  const command = { event: 'received', revision: visibility.data.popups[0].browserRevision };
  assert.equal(command.revision, initial.revision);
  assert.equal((await x.post(command, null)).status, 401);
  assert.equal((await x.post(command, x.other)).status, 404);
  assert.equal((await x.post({ event: 'received', revision: 1 })).status, 400);
  assert.equal((await x.post({ event: 'sent', observationId: randomUUID() })).status, 400);
  const race = await Promise.all([x.post(command), x.post(command)]);
  assert.deepEqual(race.map(r => r.status).sort(), [200, 409]);
  const observationId = race.find(r => r.status === 200)!.data.observationId;
  const received = now();
  assert.equal(x.read().deviceReceiptAt, received);
  assert.equal(x.read().displayedAt, null);
  assert.equal(x.read().viewedAt, null);
  assert.equal(x.item().status, 'sent');
  assert.equal(x.item().readAt, null);
  assert.deepEqual(await x.popups(), []);
  assert.equal((await x.post({ event: 'issued', observationId }, x.other)).status, 404);
  assert.equal((await x.post({ event: 'issued', observationId: randomUUID() })).status, 409);
  t.mock.timers.tick(500);
  const issued = now();
  assert.equal((await x.post({ event: 'issued', observationId, at: '2045-01-01' })).status, 200);
  assert.equal(x.item().readAt, issued);
  assert.equal(x.read().displayedAt, null);
  t.mock.timers.tick(1000);
  const shown = now();
  assert.equal((await x.post({ event: 'displayed', observationId })).status, 200);
  assert.equal(x.read().displayedAt, shown);
  assert.equal(x.read().viewedAt, null);
  t.mock.timers.tick(500);
  assert.equal((await x.post({ event: 'viewed', observationId })).status, 200);
  const saved = x.read();
  assert.equal(saved.viewedAt, now());
  t.mock.timers.tick(90_000);
  for (const event of ['issued', 'displayed', 'viewed']) assert.equal((await x.post({ event, observationId })).status, 200);
  assert.equal(x.item().readAt, issued);
  assert.deepEqual(x.read(), saved);
  const external = await x.request('/' + x.id + '/receipt', x.owner);
  assert.ok(!JSON.stringify(external.data).includes(observationId));
  assert.ok(!JSON.stringify(external.data).includes('private'));
  assert.deepEqual(await x.popups(), []);
});

test('current popup policy is rechecked before accepting a received event', async t => {
  const x = await fixture(t);
  const [popup] = await x.popups();
  const command = { event: 'received', revision: popup.browserRevision };
  assert.equal((await x.post(command, x.owner, x.submit('email'))).status, 404);
  db.upsertReminder({ ...x.owner.pref, browser_enabled: 0 });
  assert.equal((await x.post(command)).status, 409);
  assert.equal(x.read().deviceReceiptAt, null);
  db.upsertReminder(x.owner.pref);
  t.mock.timers.tick(900_001);
  assert.equal((await x.post(command)).status, 409);
  assert.equal(x.read().deviceReceiptAt, null);
  assert.equal(x.item().readAt, null);
});

test('abandoned browser deliveries allow one further receipt within the original window', async t => {
  const x = await fixture(t);
  const original = (await x.popups())[0];
  const first = await x.receive();
  const initial = now();
  assert.equal((await x.post({ event: 'error', observationId: first })).status, 200);
  assert.equal(x.item().readAt, null);
  assert.equal(x.read().displayedAt, null);
  assert.equal(x.read().viewedAt, null);
  assert.equal(store.listNotifications(x.owner.id, { unreadOnly: true })[0].id, x.id);
  t.mock.timers.tick(59_999);
  assert.deepEqual(await x.popups(), []);
  t.mock.timers.tick(1);
  assert.equal((await x.post({ event: 'received', revision: original.browserRevision })).status, 409);
  const second = await x.receive();
  assert.notEqual(first, second);
  assert.equal(x.read().deviceReceiptAt, initial);
  t.mock.timers.tick(120_000);
  assert.deepEqual(await x.popups(), []);
  assert.equal(x.item().readAt, null);
  assert.equal((await processNotificationQueue()).claimed, 0);
  assert.equal(x.item().attempts, 1);
  assert.equal((await x.post({ event: 'viewed', observationId: first })).status, 200);
  const clicked = now();
  assert.equal(x.item().readAt, clicked);
  assert.equal(x.read().viewedAt, clicked);
  assert.equal(x.read().displayedAt, null);
  t.mock.timers.tick(200);
  assert.equal((await x.post({ event: 'displayed', observationId: second })).status, 200);
  assert.equal(x.read().displayedAt, now());
  assert.equal(x.read().viewedAt, clicked);
  assert.equal(x.item().readAt, clicked);
  assert.equal(x.read().attempts.length, 1);
});

test('late compatibility read and browser callback do not manufacture a click', async t => {
  const x = await fixture(t);
  const observationId = await x.receive();
  const recorded = now();
  assert.equal((await x.request('/' + x.id + '/read', x.owner, {})).status, 200);
  t.mock.timers.tick(90_000);
  assert.deepEqual(await x.popups(), []);
  assert.equal(x.read().displayedAt, null);
  assert.equal(x.read().viewedAt, null);
  assert.equal((await x.post({ event: 'displayed', observationId })).status, 200);
  assert.equal(x.item().readAt, recorded);
  assert.equal(x.read().displayedAt, now());
  assert.equal(x.read().viewedAt, null);
});

test('an old client read and an expired offer do not provide browser observation evidence', async t => {
  const x = await fixture(t);
  const [candidate] = await x.popups();
  store.markNotificationRead(x.id, x.owner.id);
  assert.equal((await x.post({ event: 'received', revision: candidate.browserRevision })).status, 409);
  assert.equal(x.read().deviceReceiptAt, null);
  assert.equal(x.read().displayedAt, null);
  assert.equal(x.read().viewedAt, null);
  assert.equal(x.item().readAt, now());
});

test('personal restore never admits a late browser callback or creates a fresh popup', async t => {
  const x = await fixture(t);
  const observationId = await x.receive();
  const backup = store.exportUserActivity(x.owner.id);
  const row = backup.notifications[0] as any;
  assert.equal(row.status, 'suppressed');
  assert.equal(row.archived_status, 'sent');
  assert.ok(!JSON.stringify(row).includes(observationId));
  assert.equal(row.read_at, null);
  row.attempt_control = JSON.stringify({ browserObservations: [{ hash: observationId, receivedAt: now(), viewedAt: now() }] });
  row.lease_until = now();
  row.attempt_gate = 'browser_held';
  withPersistenceTransaction(() => store.restoreUserActivity(x.owner.id, backup, 'replace'));
  assert.equal(x.read().state, 'imported');
  assert.equal(x.read().deviceReceiptAt, null);
  assert.equal(x.read().viewedAt, null);
  assert.equal(x.item().status, 'sent');
  assert.equal(x.item().readAt, null);
  t.mock.timers.tick(60_001);
  assert.equal((await x.post({ event: 'displayed', observationId })).status, 409);
  assert.deepEqual(await x.popups(), []);
});

test('the original popup window wins over a second opportunity, including across restart', async t => {
  const x = await fixture(t);
  assert.equal(legacyOffers(x.id), true);
  t.mock.timers.tick(895_000);
  const observationId = await x.receive();
  assert.equal(legacyOffers(x.id), false);
  await store.initActivityDb();
  assert.equal(legacyOffers(x.id), false);
  assert.equal(x.read().deviceReceiptAt, now());
  t.mock.timers.tick(60_000);
  assert.deepEqual(await x.popups(), []);
  assert.equal((await x.post({ event: 'received', revision: x.read().revision })).status, 409);
  assert.equal((await x.post({ event: 'issued', observationId })).status, 200);
  assert.equal(legacyOffers(x.id), false);
  assert.equal(x.read().displayedAt, null);
  assert.equal(x.read().viewedAt, null);
});

test('a rolled-back or unrelated observation cannot supply evidence for a different attempt', async t => {
  const x = await fixture(t);
  const { availableBrowserPopups } = await import('./notification-policy.js');
  const initial = x.read();
  let discarded: unknown;
  assert.throws(() => withPersistenceTransaction(() => {
    discarded = store.observeBrowserNotification(x.id, x.owner.id, {
      event: 'received', revision: initial.revision,
    }, availableBrowserPopups)?.observationId;
    assert.ok(discarded);
    throw new Error('rollback');
  }), /rollback/);
  assert.deepEqual(x.read(), initial);
  const observationId = await x.receive();
  assert.notEqual(observationId, discarded);
  assert.equal((await x.post({ event: 'displayed', observationId: discarded })).status, 409);
  const otherDelivery = x.submit();
  await processNotificationQueue();
  assert.equal((await x.post({ event: 'displayed', observationId }, x.owner, otherDelivery)).status, 409);
  assert.equal(store.notificationReceipt(otherDelivery, x.owner.id)!.displayedAt, null);
  assert.equal(x.item().readAt, null);
  db.updateUserDisabled(x.owner.id, 1);
  db.updateUserDisabled(x.owner.id, 0);
  assert.equal((await x.post({ event: 'viewed', observationId })).status, 401);
  assert.equal(x.read().viewedAt, null);
  assert.equal(x.item().readAt, null);
});

test('a pre-observation export of a held browser row keeps unread history without callback authority', async t => {
  const x = await fixture(t);
  const observationId = await x.receive();
  assert.equal((await x.post({ event: 'error', observationId })).status, 200);
  const disk = new SQL.Database(fs.readFileSync(path.join(root, 'activity.db')));
  const select = disk.prepare('SELECT * FROM notification_deliveries WHERE id=? AND user_id=?');
  let raw;
  try {
    select.bind([x.id, x.owner.id]);
    assert.ok(select.step());
    raw = select.getAsObject();
  } finally { select.free(); disk.close(); }
  // The previous exporter kept unknown columns when it did not recognize the gate.
  const { attempt_log, attempt_control, attempt_gate, retry_requested_at, lease_until, attempt_deadline,
    receipt_archive, ...historical } = raw;
  assert.equal(attempt_gate, 'browser_held');
  assert.equal(historical.status, 'suppressed');
  assert.equal(historical.read_at, null);
  assert.equal(JSON.stringify(historical).includes(observationId), false);
  assert.equal(JSON.stringify(raw).includes(observationId), false);
  assert.equal(historical.archived_status, 'sent');
  const backup = store.exportUserActivity(x.owner.id);
  backup.notifications[0] = { ...historical, receipt_archive: '[]' } as typeof backup.notifications[number];
  withPersistenceTransaction(() => store.restoreUserActivity(x.owner.id, backup, 'replace'));
  assert.equal(x.item().status, 'sent');
  assert.equal(x.item().readAt, null);
  assert.deepEqual(store.listNotifications(x.owner.id, { unreadOnly: true }).map(row => row.id), [x.id]);
  assert.equal(x.read().deviceReceiptAt, null);
  assert.equal((await x.post({ event: 'displayed', observationId })).status, 409);
  t.mock.timers.tick(60_000);
  assert.deepEqual(await x.popups(), []);
});

for (const quiet of [false, true]) {
  test('the grant ends at the earlier of one minute and the original display deadline, quiet=' + quiet, async t => {
    const x = await fixture(t, quiet);
    const grant = () => x.post({ event: 'received', revision: x.read().revision });
    const first = await grant();
    assert.equal(first.status, 200);
    assert.equal(first.data.validForMs, 60_000);
    t.mock.timers.tick(899_000);
    const last = await grant();
    assert.equal(last.status, 200);
    assert.equal(last.data.validForMs, 1_000);
    t.mock.timers.tick(2_000);
    assert.equal((await grant()).status, 409);
    assert.equal((await x.post({ event: 'issued', observationId: last.data.observationId })).status, 200);
    assert.equal(x.read().displayedAt, null);
    assert.equal(x.read().viewedAt, null);
  });
}

test('the inclusive legacy list edge cannot issue a zero-length browser grant', async t => {
  const x = await fixture(t);
  t.mock.timers.tick(900_000);
  const [edge] = await x.popups();
  assert.equal(edge.id, x.id);
  assert.equal((await x.post({ event: 'received', revision: edge.browserRevision })).status, 409);
  assert.equal(x.read().deviceReceiptAt, null);
});

test('receiving a browser popup preserves control history without returning a private identifier', async t => {
  const x = await fixture(t);
  const id = x.submit();
  const receipt = () => store.notificationReceipt(id, x.owner.id)!;
  const control = (action: 'pause' | 'resume') =>
    store.controlNotification(id, x.owner.id, { action, revision: receipt().revision, confirm: true });
  const paused = control('pause')!;
  assert.equal(paused.pausedAt, now());
  t.mock.timers.tick(300);
  const resumed = control('resume')!;
  assert.equal(resumed.resumedAt, now());
  await processNotificationQueue();
  const response = await x.post({ event: 'received', revision: receipt().revision }, x.owner, id);
  assert.equal(response.status, 200);
  const { observationId } = response.data;
  for (const event of ['error', 'displayed', 'viewed']) {
    assert.equal((await x.post({ event, observationId }, x.owner, id)).status, 200);
    const latest = receipt();
    assert.equal(latest.pausedAt, paused.pausedAt);
    assert.equal(latest.resumedAt, resumed.resumedAt);
    assert.deepEqual(latest.actions, []);
    assert.equal(JSON.stringify(latest).includes(observationId), false);
  }
  assert.equal(receipt().browserObservations.length, 1);
  assert.equal(receipt().attempts.length, 1);
});
