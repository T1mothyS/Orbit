import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import cron from 'node-cron';
import https from 'node:https';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { createTemporaryFixture } from '../scripts/temporary-fixture.js';

const root = createTemporaryFixture('orbit-oss-timeouts-');
Object.assign(process.env, {
  DATA_DIR: root, ORBIT_OPERATIONS_DIR: path.join(root, 'operations'), NODE_ENV: 'test', APP_ENV: 'development',
  PORT: '0', BACKGROUND_JOBS_ENABLED: 'false', MAINTENANCE_MODE: 'false', CALDAV_BRIDGE_ENABLED: 'false',
  ANDROID_PUSH_ENABLED: 'false', ORBIT_PROACTIVE_ENABLED: 'false', BACKUP_ENCRYPTION_KEY: 'fixture-backups-only',
  ORBIT_CREDENTIALS_ENCRYPTION_KEY: 'fixture-only-orbit', SMTP_PASS: 'fixture-no-smtp',
  OSS_BUCKET: 'synthetic', OSS_ENDPOINT: 'oss.example.invalid',
  OSS_ACCESS_KEY_ID: 'fixture-id', OSS_ACCESS_KEY_SECRET: 'fixture-only',
});
const { uploadPendingSystemSnapshots: upload } = await import('./backup-service.js');
const bytes = Buffer.from('synthetic legacy snapshot');
const directory = path.join(root, 'backups');
const snapshot = path.join(directory, 'system-test.aicalendar-backup');
const marker = snapshot + '.oss-uploaded';

type Response = EventEmitter & { statusCode: number; complete: boolean; resume(): void; destroy(): void };
function fixture(t: TestContext, day = '2031-05-02') {
  fs.mkdirSync(directory, { recursive: true });
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  fs.writeFileSync(snapshot, bytes);
  const modified = new Date(day + 'T12:00:00Z');
  fs.utimesSync(snapshot, modified, modified);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  return mockOss(t);
}

function mockOss(t: TestContext) {
  const requests: Array<{
    emit(event: string, ...args: unknown[]): boolean;
    command: string; destroyed: boolean; body?: Buffer; reply(status: number, complete?: boolean): Response;
  }> = [];
  t.mock.method(https, 'request', (options: https.RequestOptions, callback: (response: Response) => void) => {
    assert.equal(options.hostname, 'synthetic.oss.example.invalid');
    const request = Object.assign(new EventEmitter(), {
      command: options.method + ' ' + options.path, destroyed: false, body: undefined as Buffer | undefined,
      end(data?: Buffer) { this.body = data; },
      destroy() { this.destroyed = true; },
      reply(status: number, complete = true) {
        const response = Object.assign(new EventEmitter(), {
          statusCode: status, complete, resume() {}, destroy() {},
        });
        callback(response);
        if (complete) response.emit('end');
        return response;
      },
    });
    requests.push(request);
    return request;
  });
  t.mock.method(console, 'error', () => {});
  return requests;
}

test('OSS disabled or unconfigured never starts remote work', async t => {
  const requests = fixture(t);
  const keys = ['OSS_BUCKET', 'OSS_ENDPOINT', 'OSS_ACCESS_KEY_ID', 'OSS_ACCESS_KEY_SECRET'];
  const saved = keys.map(key => process.env[key]!);
  try {
    for (const key of keys) delete process.env[key];
    assert.deepEqual(await upload(), { uploaded: 0, failed: 0 });
    for (const key of keys) process.env[key] = '';
    assert.deepEqual(await upload(), { uploaded: 0, failed: 0 });
  } finally { keys.forEach((key, i) => { process.env[key] = saved[i]; }); }
  assert.equal(requests.length, 0);
  assert.equal(fs.existsSync(marker), false);
});

test('a partial OSS configuration is degraded and does not contact a remote host', async t => {
  const requests = fixture(t);
  const endpoint = process.env.OSS_ENDPOINT!;
  try {
    for (const missing of [undefined, '', '   ']) {
      if (missing === undefined) delete process.env.OSS_ENDPOINT;
      else process.env.OSS_ENDPOINT = missing;
      const pending = upload();
      requests.at(-1)?.reply(503);
      assert.deepEqual(await pending, { uploaded: 0, failed: 1, configurationIncomplete: true });
    }
  } finally { process.env.OSS_ENDPOINT = endpoint; }
  assert.equal(requests.length, 0);
  assert.equal(fs.existsSync(marker), false);
});

test('an unresponsive OSS PUT releases the uploader without authorizing cleanup or losing the retry', async t => {
  const requests = fixture(t);
  const pending = upload();
  assert.equal(requests[0].command, 'PUT /daily/2031-05-02.aicalendar-backup');
  assert.deepEqual(requests[0].body, bytes);
  assert.deepEqual(await upload(), { uploaded: 0, failed: 0, busy: true });
  t.mock.timers.tick(120_000);
  assert.deepEqual(await Promise.race([pending, nextTurn().then(() => 'still pending')]), { uploaded: 0, failed: 1 });
  assert.equal(requests[0].destroyed, true);
  assert.equal(fs.existsSync(marker), false);
  assert.deepEqual(fs.readFileSync(snapshot), bytes);
  const retry = upload();
  assert.equal(requests[1].command, requests[0].command);
  requests[0].reply(200);
  await nextTurn();
  assert.equal(requests.length, 2);
  assert.equal(fs.existsSync(marker), false);
  requests[1].reply(200);
  await nextTurn();
  assert.equal(requests[2].command, 'DELETE /daily/2031-04-02.aicalendar-backup');
  requests[2].reply(404);
  assert.deepEqual(await retry, { uploaded: 1, failed: 0 });
  assert.equal(fs.existsSync(marker), true);
  assert.deepEqual(fs.readFileSync(snapshot), bytes);
});

test('an interrupted PUT body is not a completed backup even after 200 headers', async t => {
  const requests = fixture(t, '2031-05-01');
  const pending = upload();
  const response = requests[0].reply(200, false);
  await nextTurn();
  assert.equal(requests.length, 1);
  assert.equal(fs.existsSync(marker), false);
  response.emit('aborted');
  response.emit('error', new Error('fixture response aborted'));
  response.emit('close');
  assert.deepEqual(await pending, { uploaded: 0, failed: 1 });
  assert.equal(requests.length, 1);
  assert.equal(fs.existsSync(marker), false);
  assert.deepEqual(fs.readFileSync(snapshot), bytes);
});

test('an OSS cleanup timeout stops retention, and a later retry keeps monthly order', async t => {
  const requests = fixture(t, '2031-05-01');
  const pending = upload();
  t.mock.timers.tick(45_000);
  requests[0].reply(200);
  await nextTurn();
  t.mock.timers.tick(60_000);
  requests[1].reply(200);
  await nextTurn();
  t.mock.timers.tick(15_000);
  assert.deepEqual(await Promise.race([pending, nextTurn().then(() => 'still pending')]), { uploaded: 0, failed: 1 });
  assert.equal(requests[2].destroyed, true);
  requests[2].reply(204);
  await nextTurn();
  assert.equal(requests.length, 3);
  assert.equal(fs.existsSync(marker), false);
  const retry = upload();
  for (const [offset, status] of [201, 200, 404, 204].entries()) {
    requests[3 + offset].reply(status);
    await nextTurn();
  }
  assert.deepEqual(await retry, { uploaded: 1, failed: 0 });
  const sequence = [
    'PUT /daily/2031-05-01.aicalendar-backup', 'PUT /monthly/2031-05.aicalendar-backup',
    'DELETE /monthly/2030-05.aicalendar-backup', 'DELETE /daily/2031-04-01.aicalendar-backup',
  ];
  assert.deepEqual(requests.map(item => item.command), [...sequence.slice(0, 3), ...sequence]);
  assert.equal(fs.existsSync(marker), true);
  assert.deepEqual(await upload(), { uploaded: 0, failed: 0 });
  assert.equal(requests.length, 7);
});

test('an OSS batch cancellation stops the current response and leaves all snapshots unmarked', async t => {
  const requests = fixture(t);
  const other = path.join(directory, 'system-test2.aicalendar-backup');
  fs.writeFileSync(other, bytes);
  const controller = new AbortController();
  const pending = upload(controller.signal);
  const response = requests[0].reply(200, false);
  controller.abort();
  assert.deepEqual(await pending, { uploaded: 0, failed: 1 });
  response.complete = true;
  response.emit('end');
  await nextTurn();
  assert.equal(requests[0].destroyed, true);
  assert.equal(requests.length, 1);
  assert.equal(fs.existsSync(marker), false);
  assert.equal(fs.existsSync(other + '.oss-uploaded'), false);
  assert.deepEqual(fs.readFileSync(snapshot), bytes);
  assert.deepEqual(fs.readFileSync(other), bytes);
  assert.deepEqual(await upload(controller.signal), { uploaded: 0, failed: 1 });
  assert.equal(requests.length, 1);
});

for (const change of ['reconfigured', 'replaced', 'quarantined'] as const) {
  test(`a ${change} OSS batch cannot authorize retention or a success marker`, async t => {
    const requests = fixture(t);
    const pending = upload();
    const previous = process.env.OSS_ACCESS_KEY_ID!;
    t.after(() => { process.env.OSS_ACCESS_KEY_ID = previous; });
    if (change === 'reconfigured') process.env.OSS_ACCESS_KEY_ID = 'second-fixture';
    if (change === 'replaced') {
      fs.renameSync(snapshot, snapshot + '.saved');
      fs.writeFileSync(snapshot, Buffer.from('replacement legacy fixture'));
    }
    if (change === 'quarantined') fs.writeFileSync(snapshot + '.unverified', 'synthetic');
    requests[0].reply(200);
    await nextTurn();
    if (requests[1]) requests[1].reply(204);
    assert.deepEqual(await pending, { uploaded: 0, failed: 1 });
    assert.equal(requests.length, 1);
    assert.equal(fs.existsSync(marker), false);
    assert.equal(fs.existsSync(snapshot), true);
  });
}

test('missing PUT, truncated response and unsuccessful retention all remain retriable', async t => {
  const requests = fixture(t);
  const missing = upload();
  requests[0].reply(404);
  assert.deepEqual(await missing, { uploaded: 0, failed: 1 });
  const truncated = upload();
  requests[1].reply(200, false).emit('end');
  assert.deepEqual(await truncated, { uploaded: 0, failed: 1 });
  const failedDelete = upload();
  requests[2].reply(200);
  await nextTurn();
  requests[3].reply(503);
  assert.deepEqual(await failedDelete, { uploaded: 0, failed: 1 });
  assert.equal(requests.length, 4);
  assert.equal(fs.existsSync(marker), false);
  assert.deepEqual(fs.readFileSync(snapshot), bytes);
});

test('an OSS transport error is redacted and a late second error cannot change its outcome', async t => {
  const requests = fixture(t);
  const log: unknown[] = [];
  t.mock.method(console, 'error', (...args: unknown[]) => log.push(...args));
  const result = upload();
  requests[0].emit('error', new Error('fixture-private-detail'));
  assert.deepEqual(await result, { uploaded: 0, failed: 1 });
  requests[0].emit('error', new Error('late-fixture-private-detail'));
  assert.equal(requests[0].destroyed, true);
  assert.equal(requests.length, 1);
  assert.equal(fs.existsSync(marker), false);
  assert.match(String(log), /OSS/);
  assert.doesNotMatch(String(log), /fixture-private-detail/);
});

test('two slow but successful monthly PUTs still allow the next day to upload', async t => {
  const requests = fixture(t, '2031-05-01');
  const another = snapshot.replace('-test.', '-test2.');
  fs.writeFileSync(another, 'next-day');
  const day = new Date('2031-05-02T12:00:00Z');
  fs.utimesSync(another, day, day);
  const pending = upload();
  for (const i of [0, 1]) {
    t.mock.timers.tick(65_000);
    requests[i].reply(200);
    await nextTurn();
  }
  for (const i of [2, 3, 4, 5]) {
    if (!requests[i]) break;
    requests[i].reply(204);
    await nextTurn();
  }
  assert.deepEqual(await pending, { uploaded: 2, failed: 0 });
  assert.equal(fs.existsSync(marker), true);
  assert.equal(fs.existsSync(another + '.oss-uploaded'), true);
  assert.equal(requests[4].command, 'PUT /daily/2031-05-02.aicalendar-backup');
});

test('one stuck PUT and a busy batch cannot starve a later day', async t => {
  const requests = fixture(t);
  for (const day of ['03', '04', '05']) {
    const file = snapshot.replace('-test.', '-test' + day + '.');
    fs.writeFileSync(file, day);
    const modified = new Date('2031-05-' + day + 'T12:00:00Z');
    fs.utimesSync(file, modified, modified);
  }
  const work = upload();
  for (let i = 0; i < 3; i++) {
    t.mock.timers.tick(120_000);
    await nextTurn();
  }
  assert.deepEqual(await work, { uploaded: 0, failed: 3 });
  assert.equal(requests.length, 3);
  assert.ok(requests.every(request => request.destroyed));
  assert.deepEqual(await upload(AbortSignal.abort()), { uploaded: 0, failed: 1 });
  assert.equal(requests.length, 3);
  const next = upload();
  assert.equal(requests[3].command, 'PUT /daily/2031-05-04.aicalendar-backup');
  for (const i of [3, 4, 5, 6]) {
    requests[i].reply(204);
    await nextTurn();
  }
  for (const i of [7, 8]) {
    requests[i].reply(503);
    await nextTurn();
  }
  assert.deepEqual(await next, { uploaded: 2, failed: 2 });
  assert.equal(requests[5].command, 'PUT /daily/2031-05-05.aicalendar-backup');
});

test('retrying an earlier failed file cannot overwrite a newer daily backup', async t => {
  const requests = fixture(t);
  const next = snapshot.replace('-test.', '-test2.');
  fs.writeFileSync(next, 'later');
  const day = new Date('2031-05-02T13:00:00Z');
  fs.utimesSync(next, day, day);
  const first = upload();
  requests[0].reply(503);
  await nextTurn();
  requests[1].reply(200);
  await nextTurn();
  requests[2].reply(204);
  assert.deepEqual(await first, { uploaded: 1, failed: 1 });
  assert.equal(requests[1].body?.toString(), 'later');
  const retry = upload();
  if (requests[3]) requests[3].reply(503);
  assert.deepEqual(await retry, { uploaded: 0, failed: 1, reviewRequired: true });
  assert.equal(requests.length, 3);
  assert.equal(fs.existsSync(marker), false);
  assert.equal(fs.existsSync(next + '.oss-uploaded'), true);
  assert.deepEqual(fs.readFileSync(snapshot), bytes);
});

test('marking distinguishes pre-publication failure from uncertain directory sync', async t => {
  const requests = fixture(t);
  const messages: string[] = [];
  t.mock.method(console, 'error', (...args: unknown[]) => messages.push(args.join(' ')));
  const sync = fs.fsyncSync;
  let fault: 'file' | 'directory' | undefined = 'file';
  t.mock.method(fs, 'fsyncSync', (fd: number) => {
    if (fault && fs.fstatSync(fd).isDirectory() === (fault === 'directory')) {
      fault = undefined;
      throw Object.assign(new Error('synthetic sync failure'), { code: 'EIO' });
    }
    sync(fd);
  });
  const run = async () => {
    const start = requests.length;
    const pending = upload();
    requests[start].reply(200);
    await nextTurn();
    requests[start + 1].reply(204);
    return pending;
  };
  assert.deepEqual(await run(), { uploaded: 0, failed: 1 });
  assert.equal(fault, undefined);
  assert.equal(fs.existsSync(marker), false);
  fault = 'directory';
  const result = await run();
  if (process.platform === 'win32') {
    // Directory sync is not attempted on Windows.
    assert.deepEqual(result, { uploaded: 1, failed: 0 });
  } else {
    assert.equal(fault, undefined);
    assert.deepEqual(result, { uploaded: 0, failed: 1, markerUncertain: true });
    assert.match(messages.at(-1)!, /标记持久化结果未知/);
    assert.doesNotMatch(messages.at(-1)!, /重试/);
  }
  assert.equal(fs.existsSync(marker), true);
  assert.deepEqual(await upload(), { uploaded: 0, failed: 0 });
  assert.equal(requests.length, 4);
  assert.deepEqual(fs.readFileSync(snapshot), bytes);
});

test('an unknown marker sync keeps an earlier review warning in the same batch', async t => {
  const requests = fixture(t);
  const damaged = snapshot.replace('-test.', '-earlier.');
  fs.writeFileSync(damaged, bytes);
  fs.writeFileSync(damaged + '.oss-uploaded', '');
  const sync = fs.fsyncSync;
  t.mock.method(fs, 'fsyncSync', (fd: number) => {
    if (fs.fstatSync(fd).isDirectory()) throw Object.assign(new Error('synthetic sync failure'), { code: 'EIO' });
    sync(fd);
  });
  const work = upload();
  requests[0].reply(200);
  await nextTurn();
  requests[1].reply(204);
  const outcome = await work;
  if (process.platform === 'win32') assert.deepEqual(outcome, { uploaded: 1, failed: 1, reviewRequired: true });
  else assert.deepEqual(outcome, { uploaded: 0, failed: 2, markerUncertain: true, reviewRequired: true });
  assert.ok(fs.existsSync(marker));
  assert.equal(fs.statSync(damaged + '.oss-uploaded').size, 0);
});

test('wrapping the cursor never sends older bytes after a newer monthly PUT with failed retention', async t => {
  const requests = fixture(t, '2032-03-30');
  for (const [n, date] of [[2, '2032-03-31'], [3, '2032-04-01'], [4, '2032-04-01']] as const) {
    const name = snapshot.replace('-test.', '-test' + n + '.');
    fs.writeFileSync(name, 'generation-' + n);
    const time = new Date(date + 'T12:00:00Z');
    fs.utimesSync(name, time, time);
  }
  const first = upload();
  for (const ms of [120_000, 120_000]) { t.mock.timers.tick(ms); await nextTurn(); }
  requests[2].reply(503);
  await nextTurn();
  t.mock.timers.tick(50_000);
  assert.deepEqual(await first, { uploaded: 0, failed: 4 });
  for (const pass of [1, 2]) {
    const start = requests.length;
    const work = upload();
    for (let i = start; i < requests.length; i++) {
      requests[i].reply(requests[i].command.startsWith('DELETE /monthly') ? 503 : 200);
      await nextTurn();
    }
    const outcome = await work;
    const month = requests.slice(start).filter(r => r.command.startsWith('PUT') && r.command.includes('2032-04'));
    assert.deepEqual(month.map(item => item.body?.toString()), ['generation-4', 'generation-4']);
    assert.deepEqual(outcome, { uploaded: pass === 1 ? 2 : 0, failed: 2, reviewRequired: true });
  }
});

test('malformed OSS completion markers never qualify for automatic rotation or hide an outstanding file', async t => {
  const requests = fixture(t);
  for (const kind of ['empty', 'directory', 'invalid', 'linked']) {
    if (kind === 'directory') fs.mkdirSync(marker);
    else if (kind === 'linked') fs.linkSync(snapshot, marker);
    else fs.writeFileSync(marker, kind === 'invalid' ? 'x'.repeat(24) : '');
    try {
      assert.deepEqual(await upload(), { uploaded: 0, failed: 1, reviewRequired: true });
      assert.equal(requests.length, 0);
      assert.ok(fs.existsSync(marker));
    } finally { fs.rmSync(marker, { recursive: true }); }
    assert.deepEqual(fs.readFileSync(snapshot), bytes);
  }
});

test('a marker that appears during a PUT remains untouched and cannot authorize retention', async t => {
  const requests = fixture(t);
  const pending = upload();
  fs.writeFileSync(marker, 'concurrent change');
  requests[0].reply(200);
  await nextTurn();
  if (requests[1]) requests[1].reply(204);
  assert.deepEqual(await pending, { uploaded: 0, failed: 1, reviewRequired: true });
  assert.equal(requests.length, 1);
  assert.equal(fs.readFileSync(marker, 'utf8'), 'concurrent change');
});

test('an unnumbered export cannot overwrite a completed generation of the same key', async t => {
  const requests = fixture(t);
  const file = path.join(directory,
    'system-g000000000001-2031-05-02T13-00-00-000Z-11111111-1111-1111-1111-111111111111-' +
    (await import('node:crypto')).createHash('sha256').update('fresh').digest('hex') + '.aicalendar-backup');
  fs.writeFileSync(file, 'fresh');
  const modified = new Date('2031-05-02T13:00:00Z');
  fs.utimesSync(file, modified, modified);
  fs.writeFileSync(file + '.oss-uploaded', modified.toISOString());
  const pending = upload();
  requests.at(0)?.reply(503);
  assert.deepEqual(await pending, { uploaded: 0, failed: 1, reviewRequired: true });
  assert.equal(requests.length, 0);
  assert.deepEqual(fs.readFileSync(snapshot), bytes);
  assert.equal(fs.existsSync(marker), false);
});

test('near midnight the daily object keeps the same UTC date as the old uploader and list', async t => {
  const requests = fixture(t);
  const nearMidnight = Date.parse('2031-06-01T00:00:00Z') / 1000 - 0.0001;
  fs.utimesSync(snapshot, nearMidnight, nearMidnight);
  const oldDay = fs.statSync(snapshot).mtime.toISOString().slice(0, 10);
  const pending = upload();
  requests[0].reply(503);
  assert.deepEqual(await pending, { uploaded: 0, failed: 1 });
  assert.equal(requests[0].command, 'PUT /daily/' + oldDay + '.aicalendar-backup');
  assert.equal(fs.existsSync(marker), false);
});

test('admin disconnect and daily OSS failures release exclusive storage and leave verifiable snapshots', async t => {
  const requests = mockOss(t);
  let daily: (() => Promise<void>) | undefined;
  let retry: (() => Promise<void>) | undefined;
  t.mock.method(cron, 'schedule', (expression: string, run: () => Promise<void>) => {
    if (expression === '30 3 * * *') daily = run;
    if (expression === '*/30 * * * *') retry = run;
    return { stop() {}, destroy() {} };
  });
  const app = await import('./application.js');
  const db = await import('./db.js');
  const { createRuntime } = await import('./runtime/bootstrap.js');
  const { canStartWriter } = await import('./runtime/maintenance.js');
  const { readOperations } = await import('./operations-state.js');
  const { listSystemSnapshots, readSystemSnapshot } = await import('./backup-service.js');
  const runtime = createRuntime({ ...app, managedStorage: true, loopbackOnly: true,
    runtimeConfig: { PORT: 0, backgroundJobsEnabled: true }, runtimeProactiveEnabled: false, runtimeAndroidPushEnabled: false });
  const server = await runtime.start();
  const controller = new AbortController();
  t.after(async () => {
    controller.abort();
    for (const request of requests) if (!request.destroyed) request.reply(503);
    await runtime.stop();
  });
  assert.equal(cron.getTasks().size, 0);
  const address = server.address();
  assert(address && typeof address === 'object' && address.address === '127.0.0.1');
  const now = new Date().toISOString();
  const admin = db.createUser({ id: 'operator', email: 'operator@example.invalid', password_hash: 'fixture', role: 'admin',
    disabled: 0, created_at: now, updated_at: now });
  const waitFor = async (check: () => boolean) => {
    const deadline = performance.now() + 10_000;
    while (!check() && performance.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
    assert.ok(check());
  };
  const pending = fetch('http://127.0.0.1:' + address.port + '/api/admin/backups', {
    method: 'POST', headers: { Authorization: 'Bearer ' + app.signUserToken(admin), 'Content-Type': 'application/json' },
    body: '{}', signal: controller.signal,
  });
  await waitFor(() => requests.length > 0);
  assert.equal(canStartWriter(), false);
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  await waitFor(() => requests[0].destroyed && canStartWriter());
  requests[0].reply(200);
  await nextTurn();
  assert.equal(requests.length, 1);
  assert.equal(listSystemSnapshots().length, 1);
  assert(daily);
  const scheduled = daily();
  for (const i of [1, 2]) {
    await waitFor(() => requests.length > i);
    assert.match(requests[i].command, /^PUT /);
    requests[i].reply(503);
  }
  await scheduled;
  assert.equal(canStartWriter(), true);
  assert.equal(requests.length, 3);
  const status = readOperations<Record<string, { status: string; reason: string }>>('jobs.json', {})['daily-backup'];
  assert.equal(status.status, 'failed');
  assert.equal(status.reason, 'BACKUP_UPLOAD_FAILED');
  const backups = listSystemSnapshots();
  assert.equal(backups.length, 2);
  for (const { filename } of backups) {
    assert.ok(requests.some(request => request.body?.equals(readSystemSnapshot(filename))));
    assert.equal(fs.existsSync(path.join(directory, filename + '.oss-uploaded')), false);
  }

  // After more than seven days the marker for a newer upload must still
  // protect its object from a failed, older snapshot of the same day.
  const { withExclusiveStorage } = await import('./runtime/maintenance.js');
  assert(retry);
  await withExclusiveStorage(() => {
    for (const { filename } of backups) fs.writeFileSync(path.join(directory, filename + '.oss-uploaded'), '', { flag: 'wx' });
  });
  await retry();
  assert.equal(requests.length, 3);
  const held = readOperations<Record<string, { status: string; reason: string }>>('jobs.json', {})['backup-upload'];
  assert.equal(held.status, 'failed');
  assert.equal(held.reason, 'BACKUP_UPLOAD_REVIEW');
  assert.equal(canStartWriter(), true);
  const { createSystemSnapshot } = await import('./backup-service.js');
  const legacy = (id: number) => path.join(directory, 'system-legacy-' + id + '.aicalendar-backup');
  await withExclusiveStorage(() => {
    for (let i = 1; i <= 9; i++) {
      fs.writeFileSync(legacy(i), 'fixture-' + i);
      const day = new Date('2020-01-0' + Math.max(i, 2) + 'T12:00:00Z');
      fs.utimesSync(legacy(i), day, day);
      if (i > 1) fs.writeFileSync(legacy(i) + '.oss-uploaded', i === 4 ? '' : day.toISOString());
    }
    createSystemSnapshot(false);
  });
  assert.ok(fs.existsSync(legacy(1)));
  assert.ok(fs.existsSync(legacy(2)));
  assert.ok(fs.existsSync(legacy(2) + '.oss-uploaded'));
  assert.equal(fs.existsSync(legacy(3)), false);
  assert.equal(fs.existsSync(legacy(4)), true);

  // Losing one setting must not silently downgrade to local-only rotation.
  const endpoint = process.env.OSS_ENDPOINT!;
  delete process.env.OSS_ENDPOINT;
  try {
    const receipt = await withExclusiveStorage(() => createSystemSnapshot(true));
    assert.ok(fs.existsSync(legacy(1)));
    assert.ok(fs.existsSync(legacy(2)));
    assert.equal(receipt.ossStatus, 'degraded');
    await daily();
    await retry();
    const jobs = readOperations<Record<string, { status: string; reason: string }>>('jobs.json', {});
    for (const job of ['daily-backup', 'backup-upload']) {
      assert.equal(jobs[job].status, 'failed');
      assert.equal(jobs[job].reason, 'BACKUP_OSS_CONFIGURATION');
    }
    assert.equal(requests.length, 3);
    assert.ok(fs.existsSync(legacy(1)));
    assert.ok(fs.existsSync(legacy(2)));
    assert.equal(canStartWriter(), true);
  } finally { process.env.OSS_ENDPOINT = endpoint; }

  // A newer invalid marker must not hide the latest valid one. Simulate
  // an operator quarantining just the damaged marker after rotation.
  await withExclusiveStorage(() => {
    const day = new Date('2020-01-02T14:00:00Z');
    fs.utimesSync(legacy(4), day, day);
    assert.equal(fs.statSync(legacy(4) + '.oss-uploaded').size, 0);
    createSystemSnapshot(false);
    assert.equal(fs.statSync(legacy(4) + '.oss-uploaded').size, 0);
    fs.renameSync(legacy(4) + '.oss-uploaded', legacy(4) + '.review');
  });
  const start = requests.length;
  const resume = upload();
  for (let i = start; i < requests.length; ++i) {
    requests[i].reply(503);
    await nextTurn();
  }
  const outcome = await resume;
  assert.ok(requests.slice(start).some(r => r.body?.toString() === 'fixture-4'));
  assert.ok(!requests.slice(start).some(r => r.body?.toString() === 'fixture-1'));
  assert.ok(outcome.reviewRequired);
  assert.ok(fs.existsSync(legacy(1)));
  assert.ok(fs.existsSync(legacy(2)));
  assert.ok(fs.existsSync(legacy(2) + '.oss-uploaded'));

  // Registered jobs drain before an exclusive backup. Force the busy
  // branch with a separate direct call and check both outcome layers.
  const cancel = new AbortController();
  const busy = upload(cancel.signal);
  const count = requests.length;
  try {
    const before = listSystemSnapshots().map(item => item.filename);
    await daily();
    const entry = readOperations<Record<string, { status: string; reason: string }>>('jobs.json', {})['daily-backup'];
    assert.equal(requests.length, count);
    assert.equal(entry.status, 'failed');
    assert.equal(entry.reason, 'BACKUP_UPLOAD_BUSY');
    assert.ok(listSystemSnapshots().some(item => !before.includes(item.filename)));
    assert.equal(canStartWriter(), true);
  } finally {
    cancel.abort();
    await busy;
  }
});
