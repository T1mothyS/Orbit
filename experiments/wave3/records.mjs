import assert from 'node:assert/strict';
import * as accounts from '../../server/db.ts';
import { exportChatDb, queryAll, queryOne, run } from '../../server/database/connection.ts';
import { withPersistenceTransaction } from '../../server/persistence.ts';
import * as checkin from '../../server/checkin-store.ts';
import { CHECKIN_DEFAULT } from '../../src/utils/checkin.ts';
import { dateInZone, resolveQueryDates } from '../../server/orbit-time.ts';

const owner = 'alpha', other = 'beta';
const stamp = '2026-11-01T05:30:00.000Z';
const session = { id: 'chat-one', user_id: owner, title: 'Fixture', model: 'fake',
  sdk_session_id: null, created_at: stamp, updated_at: stamp };
const message = { session_id: session.id, role: 'user', content: '你好 🌱', model: null, tool_calls: null };
const entry = {
  id: 'book', user_id: owner, kind: 'fragment', type: 'knowledge', source_id: null, slug: null,
  title: 'Fixture', content: 'Text', summary: '', tags_json: '[]', status: 'active', source_type: 'manual',
  source_ref: null, source_url: null, metadata_json: '{}', relations_json: '[]', content_hash: 'sample',
  created_at: stamp, updated_at: stamp, published_at: null, archived_at: null,
};
const child = { user_id: owner, entry_id: entry.id, content: 'Sample', created_at: stamp, updated_at: stamp };
const version = { ...entry, ...child, id: 'v1' };

export function storageContract(native) {
  const transaction = native?.withPersistenceTransaction ?? withPersistenceTransaction;
  const find = "SELECT id,metadata FROM orbit_activity_events WHERE id='contract'";
  const insert = `INSERT INTO orbit_activity_events(rowid,id,user_id,kind,source_id,occurred_at,metadata)
    VALUES(9876543210,'contract','alpha','fixture','test','2026-01-01',?)`;
  const checkEmpty = () => {
    assert.equal(queryOne(find), undefined);
    assert.deepEqual(queryAll(find), []);
  };
  checkEmpty();
  assert.throws(() => transaction(() => {
    assert.deepEqual(run(insert, ['line one\n🌱']), { changes: 1 });
    assert.equal(queryOne('SELECT last_insert_rowid() AS id').id, 9876543210);
    assert.throws(() => run(insert, ['duplicate']), /UNIQUE constraint failed/);
    assert.deepEqual(run("DELETE FROM orbit_activity_events WHERE id='contract' AND user_id='beta'"), { changes: 0 });
    assert.throws(() => transaction(() => {
      run("DELETE FROM orbit_activity_events WHERE id='contract'");
      checkEmpty();
      throw new Error('inner rollback');
    }), /inner rollback/);
    assert.deepEqual(queryOne(find), { id: 'contract', metadata: 'line one\n🌱' });
    transaction(() => {
      run("UPDATE orbit_activity_events SET metadata=? WHERE id='contract'", [Uint8Array.of(255, 0, 128)]);
    });
    assert.deepEqual(queryOne(find).metadata, Uint8Array.of(255, 0, 128));
    const values = queryOne('SELECT ? AS empty, ? AS absent, ? AS flag, ? AS fraction, ? AS bytes',
      ['', null, false, 0.5, Buffer.from([255, 0])]);
    assert.deepEqual(values, { empty: '', absent: null, flag: 0, fraction: 0.5, bytes: Uint8Array.of(255, 0) });
    throw new Error('outer rollback');
  }), /outer rollback/);
  checkEmpty();
  if (native) assert.throws(exportChatDb, /exclusive online snapshot/);
}

export function conversationsAndLibrary(stage) {
  if (stage === 'seed') {
    accounts.createSession(session);
    accounts.createMessage({ ...message, id: 'msg2', created_at: '2026-11-01T06:30:00.000Z' }, owner);
    accounts.createLibraryEntry(entry);
    accounts.createLibraryEntryVersion(version);
    accounts.createLibraryComment({ ...child, id: 'z' });
    accounts.upsertLibraryPreference({ user_id: owner, sort: 'title_asc', updated_at: stamp });
    return;
  }
  if (stage === 'write') {
    const first = { ...message, id: 'msg1', created_at: stamp };
    assert.throws(() => accounts.createMessage(first, other), /无权/);
    accounts.createMessage(first, owner);
    assert.throws(() => accounts.createMessage({ ...first, content: 'duplicate' }, owner), /UNIQUE/);
    accounts.createLibraryEntryVersion({ ...version, id: 'v2' });
    accounts.createLibraryComment({ ...child, id: 'a' });
    for (const table of ['library_comments', 'library_entry_versions']) {
      assert.throws(() => run('UPDATE ' + table + ' SET user_id=?', [other]), /conflicting library owner/);
    }
    assert.throws(() => accounts.createLibraryComment({ ...child, id: 'foreign', user_id: other }), /conflicting library owner/);
    assert.throws(() => accounts.createLibraryEntryVersion({ ...version, id: 'bad', user_id: other }), /conflicting library owner/);
    assert.throws(() => run('UPDATE library_entries SET user_id=?', [other]), /conflicting library owner/);
    assert.throws(() => run('DELETE FROM sessions'), /unreviewed legacy cascade/);
    assert.throws(() => run('INSERT OR REPLACE INTO sessions SELECT * FROM sessions'), /unreviewed legacy cascade/);
    assert.throws(() => run("DELETE FROM daily_report_media_assets WHERE id='historical'"), /reserved historical row/);
    assert.throws(() => run("UPDATE daily_report_media_assets SET status='READY' WHERE id='historical'"), /reserved historical row/);
    const batch = `INSERT INTO daily_report_media_batches(id,user_id,report_date,run_id,status,created_at,updated_at,expires_at)
      VALUES(?,'beta','2026-12-10','run','FAILED','2026-12-10','2026-12-10','2026-12-10')`;
    assert.throws(() => run(batch, ['not-present']), /reserved historical parent/);
    run(batch, ['other-batch']);
    assert.throws(() => run("UPDATE daily_report_media_batches SET id='not-present'"), /reserved historical parent/);
    run("DELETE FROM daily_report_media_batches WHERE id='other-batch'");
  }
  const ids = rows => rows.map(row => row.id);
  const messages = accounts.getMessagesBySession(session.id, owner);
  assert.deepEqual(ids(messages), ['msg1', 'msg2']);
  assert.deepEqual(messages.map(m => m.content), [message.content, message.content]);
  assert.deepEqual(accounts.getMessagesBySession(session.id, other), []);
  assert.equal(accounts.getSession(session.id, other), undefined);
  assert.equal(accounts.getLibraryEntry(entry.id, owner).content, 'Text');
  assert.equal(accounts.getLibraryEntry(entry.id, other), undefined);
  assert.equal(accounts.getLibraryPreference(owner).sort, 'title_asc');
  assert.deepEqual(ids(accounts.listLibraryEntryVersions(entry.id, owner)), ['v2', 'v1']);
  assert.deepEqual(ids(accounts.listLibraryComments(entry.id, owner)), ['a', 'z']);
  assert.deepEqual(accounts.listLibraryEntryVersions(entry.id, other), []);
  assert.deepEqual(accounts.listLibraryComments(entry.id, other), []);
  const zone = accounts.getReminder(owner).timezone;
  assert.equal(zone, 'America/New_York');
  const utc = new Date('2026-11-01T03:30:00.000Z');
  assert.equal(dateInZone(utc, zone), '2026-10-31');
  assert.equal(dateInZone(utc, 'Asia/Shanghai'), '2026-11-01');
  assert.deepEqual(resolveQueryDates('明天', dateInZone(utc, zone)), ['2026-11-01']);
  assert.deepEqual(messages.map(m => dateInZone(new Date(m.created_at), zone)), ['2026-11-01', '2026-11-01']);
}

export function checkinHistory(write) {
  const now = new Date('2026-12-05T01:00:00Z');
  const day = '2026-12-05';
  if (write) {
    const fields = { ...CHECKIN_DEFAULT, name: '合成打卡', fields: ['number', 'note'], required: ['number'], unit: '份' };
    const p = checkin.writeCheckinProject(owner, fields, undefined, new Date('2026-11-24T00:00:00Z'));
    const input = { projectId: p.projectId, instanceId: checkin.checkinInstanceId(p.id, day, '08:00'),
      outcome: 'completed', numberValue: 2.5, note: 'Synthetic' };
    const first = checkin.saveCheckinRecord(owner, input, undefined, now);
    const retry = checkin.saveCheckinRecord(owner, input, undefined, now);
    assert.ok(first.created && !retry.created && first.record.id === retry.record.id);
    assert.throws(() => checkin.saveCheckinRecord(other, input, undefined, now));
  }
  const [item] = checkin.readCheckinRange(owner, day, day, now).instances;
  assert.equal(item.opensAt, '2026-12-05T01:00:00.000Z');
  assert.equal(item.startsAt, '2026-12-05T13:00:00.000Z');
  assert.equal(item.endsAt, '2026-12-06T01:00:00.000Z');
  assert.equal(item.record.numberValue, 2.5);
  assert.deepEqual(checkin.readCheckinRange(other, day, day, now).instances, []);
}

export function precision(native) {
  const suffix = " FROM orbit_ai_usage_events WHERE id='precision'";
  const row = queryOne(`SELECT CAST(input_tokens AS TEXT) AS i, CAST(output_tokens AS TEXT) AS j,
    hex(CAST(model_id AS BLOB)) AS bytes, provider_reported_cost AS cost,
    provider_reported_currency AS currency, estimated_currency AS empty` + suffix);
  assert.equal(row.i, '9007199254740993');
  assert.equal(row.j, '-9223372036854775808');
  assert.equal(row.cost, 0.125);
  assert.equal(row.bytes, Buffer.from('unicode 🌱\u0000tail').toString('hex').toUpperCase());
  assert.deepEqual(Array.from(row.currency), [0, 255]);
  assert.equal(row.empty, '');
  if (native) assert.throws(() => queryOne('SELECT input_tokens' + suffix), /unsafe integer/);
  // Observe the application API independently of byte-for-byte migration.
  const decoded = queryOne('SELECT model_id' + suffix).model_id;
  assert.ok(['unicode 🌱', 'unicode 🌱\u0000tail'].includes(decoded));
  return { embeddedNul: decoded.endsWith('tail') ? 'retained' : 'truncated', largeInt: native ? 'rejected' : 'text-only' };
}
