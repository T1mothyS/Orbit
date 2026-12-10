import { withExclusiveStorage } from './runtime/maintenance.js';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import type { AddressInfo } from 'node:net';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-request-body-'));
Object.assign(process.env, { DATA_DIR: dataDir, NODE_ENV: 'test', APP_ENV: 'development',
  BACKGROUND_JOBS_ENABLED: 'false', ORBIT_PROACTIVE_ENABLED: 'false' });
const api = await import('./index.js');
await api.initializeServer();
const db = await import('./db.js');
const activity = await import('./activity-store.js');
const attachments = await import('./attachment-service.js');
const backups = await import('./backup-service.js');
const conversations = await import('./orbit-store.js');
const now = new Date().toISOString();
const users = ['body-owner', 'body-other'].map(id => db.createUser({
  id, email: id + '@example.invalid', password_hash: 'synthetic', role: 'user', disabled: 0, created_at: now, updated_at: now,
}));
const auth = users.map(user => 'Bearer ' + api.signUserToken(user));
const listener = api.app.listen(0, '127.0.0.1');
await new Promise<void>(resolve => listener.once('listening', resolve));
const base = 'http://127.0.0.1:' + (listener.address() as AddressInfo).port;
test.after(async () => {
  listener.closeAllConnections();
  await new Promise<void>(resolve => listener.close(() => resolve()));
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('owner and role checks run before large body parsing', async () => {
  const completion = activity.createCompletion({ userId: users[0].id, sourceType: 'schedule', sourceId: 'synthetic' });
  const url = base + '/api/completions/' + completion.id + '/attachments';
  const post = (target: string, bearer?: string) => fetch(target, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(bearer && { Authorization: bearer }) },
    body: '{invalid JSON used only to observe middleware order',
  });
  assert.equal((await post(url)).status, 401);
  assert.equal((await post(url, auth[1])).status, 404);
  assert.equal((await post(url, auth[0])).status, 400);
  assert.equal((await post(base + '/api/admin/backups/restore', auth[1])).status, 403);
  assert.equal((await post(base + '/mcp', auth[0])).status, 401);
  assert.equal(activity.listAttachments(users[0].id, completion.id).length, 0);
});

test('authenticated binary backup above ordinary JSON limits is inspected and staging is cleaned', async () => {
  const completion = activity.createCompletion({ userId: users[0].id, sourceType: 'schedule', sourceId: 'large fixture' });
  const secret = 'synthetic-backup-password';
  const payload = randomBytes(2 * 1024 * 1024).toString('base64');
  attachments.saveBase64Attachment({ userId: users[0].id, completionId: completion.id,
    originalName: 'fixture.txt', mimeType: 'text/plain', base64: Buffer.from(payload, 'utf8').toString('base64'),
    allowDocuments: true,
  });
  const buffer = await withExclusiveStorage(() => backups.createUserBackup(users[0].id, secret));
  assert.ok(buffer.length > 1024 * 1024);
  const before = fs.readdirSync(os.tmpdir()).filter(name => name.startsWith('orbit-backup-upload-')).sort();
  const inspect = (password: string) => fetch(base + '/api/backups/inspect', {
    method: 'POST', headers: { Authorization: auth[0], 'Content-Type': 'application/octet-stream',
      'X-Backup-Password': Buffer.from(password).toString('base64') },
    body: new Uint8Array(buffer),
  });
  const valid = await inspect(secret);
  assert.equal(valid.status, 200);
  assert.equal((await valid.json()).backup.counts.attachments, 1);
  assert.equal((await inspect('wrong-password')).status, 400);
  assert.deepEqual(fs.readdirSync(os.tmpdir()).filter(name => name.startsWith('orbit-backup-upload-')).sort(), before);
});

test('owned chat attachment above the ordinary JSON limit is still accepted', async () => {
  const session = conversations.createConversation(users[0].id, 'Upload fixture');
  const source = Buffer.from('A synthetic note.\n'.repeat(70_000), 'utf8');
  const body = JSON.stringify({ name: 'fixture.txt', mime: 'text/plain', base64: source.toString('base64') });
  assert.ok(Buffer.byteLength(body) > 1024 * 1024);
  const response = await fetch(base + '/api/orbit/conversations/' + session.id + '/attachments', {
    method: 'POST', headers: { Authorization: auth[0], 'Content-Type': 'application/json' }, body,
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).attachment.state, 'ready');
});

test('one backup upload holds the staging slot and disconnect releases both disk and slot', async () => {
  const staged = () => fs.readdirSync(os.tmpdir()).filter(name => name.startsWith('orbit-backup-upload-')).sort();
  const before = staged();
  const url = base + '/api/backups/inspect';
  const headers = { Authorization: auth[0], 'Content-Type': 'application/octet-stream' };
  const upload = http.request(url, { method: 'POST', headers });
  upload.on('error', () => {}); // This fixture closes its own connection.
  const waitFor = async (check: () => boolean) => {
    for (let attempt = 0; attempt < 100 && !check(); attempt++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.ok(check());
  };
  try {
    upload.write(Buffer.from('synthetic partial backup'));
    await waitFor(() => staged().length === before.length + 1);
    assert.equal((await fetch(url, { method: 'POST', headers, body: 'synthetic second request' })).status, 429);
  } finally {
    upload.destroy();
  }
  await waitFor(() => staged().length === before.length);
  const after = await fetch(url, { method: 'POST', headers, body: 'synthetic invalid backup' });
  assert.equal(after.status, 400);
  assert.deepEqual(staged(), before);
});
