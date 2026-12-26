import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as accounts from '../../server/db.ts';
import * as activity from '../../server/activity-store.ts';
import * as reminder from '../../server/reminder-store.ts';
import * as schedules from '../../server/schedule-store.ts';
import { saveSecret, loadSecret } from '../../server/orbit-credential-vault.ts';
import { storeProvidedDailyReportMedia } from '../../server/daily-report-media-service.ts';
import { confirmation, digest, mockMail, queue, receipt } from './domain.mjs';
import { copyAssets } from './move.mjs';
import { checkinHistory, conversationsAndLibrary, precision, storageContract } from './records.mjs';

const owner = 'alpha', other = 'beta';
const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const checksum = bytes => createHash('sha256').update(bytes).digest('hex');
const date = '2031-05-02';
const config = { templateKey: 'custom', rule: { frequency: 'interval', interval: 1, unit: 'month',
  anchorDate: date, advancePolicy: 'calendar' }, reminderTime: '12:00', reminderOffsets: [0], actionGuide: 'Fixture', priority: 'medium' };

export function client(api, base) {
  const auth = Object.fromEntries([owner, other].map(id => [id, 'Bearer ' + api.signUserToken(accounts.getUserById(id))]));
  async function request(method, route, body, status = 200, id = owner, binary = false) {
    const response = await fetch(base + '/api/' + route, {
      method, headers: { Authorization: auth[id], 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error', signal: AbortSignal.timeout(30000),
    });
    const result = binary ? Buffer.from(await response.arrayBuffer()) : await response.json();
    assert.equal(response.status, status, [method, route, status, response.status, result?.error].join(' '));
    return result;
  }
  return request;
}

function assets(directory, revision) {
  const id = revision === 1 ? owner : other;
  saveSecret('w3', id, { revision });
  const bytes = Buffer.concat([image, Buffer.from([revision])]);
  const hash = checksum(bytes);
  storeProvidedDailyReportMedia(hash + '.png', bytes, 'image/png');
  mkdirSync(join(directory, 'caldav-bridge'), { recursive: true });
  writeFileSync(join(directory, 'caldav-bridge/control.json'), JSON.stringify({ globalEnabled: false, revision }));
  return hash;
}

export async function execute(ctx) {
  const { api, task, payload, native, directory, root, base, maintenance } = ctx;
  const f = payload.fixture ?? {};
  if (task === 'seed') {
    const now = new Date().toISOString();
    for (const id of [owner, other]) accounts.createUser({ id, email: id + '@example.invalid', role: 'user',
      disabled: 0, password_hash: 'synthetic', created_at: now, updated_at: now });
  }
  if (task !== 'resume') storageContract(native);
  const request = client(api, base);
  const addSchedule = async (title, id) => (await request('POST', 'schedules', {
    title, type: 'todo', start_time: date + 'T09:00:00', category: 'other',
  }, 200, id)).schedule.id;
  const attach = async (id, bytes) => (await request('POST', 'completions/' + id + '/attachments', {
    files: [{ name: 'work.png', mimeType: 'image/png', base64: bytes.toString('base64') }],
  })).attachments[0].id;
  const complete = sourceId => request('POST', 'completions', { sourceType: 'schedule', sourceId, note: 'sample' });

  if (task === 'seed') {
    const keep = await addSchedule('Original');
    const remove = await addSchedule('To delete');
    const neighbor = await addSchedule('Other owner', other);
    const { task: cycle } = await request('POST', 'cycle-reminders', { name: 'Sample cycle', type: 'generic', config });
    const { completion } = await complete(keep);
    const file = await attach(completion.id, image);
    const note = (await request('POST', 'note-items', { content: 'Before' }, 201)).items[0].id;
    const media = assets(directory, 1);
    conversationsAndLibrary(task);
    return { fixture: { keep, remove, neighbor, task: cycle.id, cycle: cycle.currentCycle.id, proof: completion.id, file, note, media } };
  }

  if (task === 'write') {
    assert.equal((await request('GET', 'schedules/' + f.keep)).schedule.title, 'Original');
    await request('GET', 'schedules/' + f.keep, undefined, 403, other);
    await request('PATCH', 'schedules/' + f.keep, { title: 'After' });
    await request('DELETE', 'schedules/' + f.remove);
    const created = await addSchedule('New');
    // Ordinary schedule mail must be consumed before completion. Recovery reuses its accepted identity.
    const sent = await mockMail(created);
    const [one, two] = await Promise.all([complete(created), complete(created)]);
    assert.equal(one.completion.id, two.completion.id);
    const bytes = Buffer.concat([image, Buffer.from('after')]);
    const file = await attach(one.completion.id, bytes);
    const finish = () => request('POST', 'cycle-reminders/' + f.task + '/complete', { cycleId: f.cycle, completedDate: date });
    const { completion: cycle } = await finish();
    assert.equal((await finish()).completion.id, cycle.id);
    await request('PATCH', 'note-items/' + f.note, { content: 'Edited', expectedContent: 'Before' });
    await request('PATCH', 'note-items/' + f.note, { content: 'Stale', expectedContent: 'Before' }, 409);
    await request('PATCH', 'note-items/' + f.note, { content: 'Intruder' }, 404, other);
    await request('DELETE', 'note-items/' + f.note, undefined, 404, other);
    assert.ok(!(await request('GET', 'note-items', undefined, 200, other)).items.some(item => item.id === f.note));
    await request('POST', 'note-items', { content: 'New note 苏州🌱 e\u0301' }, 201);
    const newMedia = assets(directory, 2);
    receipt(native);
    digest(native);
    const ai = await confirmation(request, native);
    const requestKey = await queue();
    conversationsAndLibrary(task);
    checkinHistory(true);
    const decode = precision(native);
    await maintenance.withExclusiveStorage(async () => {
      const destination = join(root, 'snapshot');
      mkdirSync(destination, { mode: 0o700 });
      await native.onlineSnapshot(join(destination, 'orbit.db'));
      copyAssets(directory, destination, 'native', true);
    });
    return { decode, fixture: { ...f, created, after: one.completion.id, cycleProof: cycle.id, newFile: file, newHash: checksum(bytes), newMedia, ai, requestKey, sent } };
  }

  if (task === 'verify') {
    if (payload.restored) {
      assert.equal((await request('GET', 'schedules/' + payload.resumeId)).schedule.title, 'After recovery');
      await request('GET', 'schedules/' + payload.resumeId, undefined, 403, other);
    }
    assert.equal((await request('GET', 'schedules/' + f.keep)).schedule.title, 'After');
    await request('GET', 'schedules/' + f.remove, undefined, 404);
    assert.equal((await request('GET', 'schedules/' + f.created)).schedule.title, 'New');
    assert.equal((await request('GET', 'schedules/' + f.neighbor, undefined, 200, other)).schedule.title, 'Other owner');
    assert.equal(activity.listCompletions(owner, { sourceId: f.created }).filter(c => c.id === f.after).length, 1);
    const { completions } = await request('GET', 'history?sourceType=reminder&sourceId=' + f.task);
    assert.deepEqual(completions.map(c => c.id), [f.cycleProof]);
    assert.equal(reminder.getReminderHistory(f.task, owner).find(c => c.id === f.cycle).status, 'completed');
    for (const [id, hash] of [[f.file, checksum(image)], [f.newFile, f.newHash]]) {
      assert.equal(checksum(await request('GET', 'attachments/' + id, undefined, 200, owner, true)), hash);
      await request('GET', 'attachments/' + id, undefined, 404, other, true);
    }
    const notes = (await request('GET', 'note-items')).items;
    assert.ok(notes.some(note => note.content === 'New note 苏州🌱 e\u0301'));
    assert.equal(notes.find(note => note.id === f.note).content, 'Edited');
    for (const hash of [f.media, f.newMedia]) assert.equal(checksum(readFileSync(join(directory, 'daily-report-media', hash + '.png'))), hash);
    const control = JSON.parse(readFileSync(join(directory, 'caldav-bridge/control.json'), 'utf8'));
    if (payload.restored) {
      assert.equal(control.enabled, false);
      assert.equal(control.lastError, 'RESTORE_REVIEW_REQUIRED');
    } else assert.equal(control.revision, 2);
    assert.deepEqual(loadSecret('w3', owner), { revision: 1 });
    assert.deepEqual(loadSecret('w3', other), { revision: 2 });
    receipt();
    digest();
    await confirmation(request, null, f.ai);
    await queue(f.requestKey);
    await mockMail(f.created, f.sent);
    conversationsAndLibrary(task);
    checkinHistory(false);
    return { recovered: true, decode: precision(false) };
  }
  if (task === 'resume') {
    const id = await addSchedule('After recovery');
    assert.equal(schedules.getAllSchedules(owner).filter(s => s.id === id).length, 1);
    return { writable: true, id };
  }
  assert.fail('unknown experiment task');
}
