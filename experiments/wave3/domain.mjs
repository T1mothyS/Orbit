import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import * as accounts from '../../server/db.ts';
import * as activity from '../../server/activity-store.ts';
import * as schedules from '../../server/schedule-store.ts';
import { queryOne, run } from '../../server/database/connection.ts';
import { executeOnce, lookupOperation, prepareOperation, operationDigest, OperationConflict } from '../../server/operation-service.ts';
import { setEmailTransportForTests } from '../../server/email-service.ts';
import { enqueueUserEmailNotificationDetailed, processNotificationQueue } from '../../server/notification-service.ts';
import { createConversation, getRequest } from '../../server/orbit-store.ts';
import { setOrbitWorker, submitOrbitRequest } from '../../server/orbit-queue.ts';
import { finishChatReply } from '../../server/ai-chat-state.ts';
import { frozenCitationHash } from '../../server/digest-v3-store.ts';

const owner = 'alpha', other = 'beta';
const now = '2026-12-10T10:00:00.000Z';

export async function mockMail(sourceId, existing) {
  const event = schedules.getSchedule(sourceId);
  assert.equal(event?.user_id, owner);
  assert.equal(!!event.is_completed, !!existing);
  const address = owner + '@example.invalid';
  let calls = 0;
  setEmailTransportForTests({ async sendMail(options) {
    assert.equal(options.to, address);
    calls++;
    return { accepted: [options.to] };
  } });
  if (!existing) accounts.upsertReminder({
    id: 'sample-email', user_id: owner, enabled: 1, hour: 8, minute: 0,
    reminder_email: address, email_enabled: 1, in_app_enabled: 0, browser_enabled: 0,
    timezone: 'America/New_York', quiet_hours_enabled: 0, quiet_start: '22:00', quiet_end: '08:00',
    created_at: now, updated_at: now,
  });
  const delivery = enqueueUserEmailNotificationDetailed({
    userId: owner, sourceType: 'schedule', sourceId, kind: 'synthetic', title: 'Synthetic', body: 'Fixture',
    scheduledAt: '2026-01-01T00:00:00Z', dedupeKey: 'synthetic:' + sourceId,
  });
  assert.equal(delivery.created, !existing);
  if (existing) assert.equal(delivery.notification.id, existing);
  const result = await processNotificationQueue();
  assert.equal(calls, existing ? 0 : 1);
  assert.equal(result.sent, calls);
  const stored = activity.getNotification(delivery.notification.id);
  assert.equal(stored.status, 'sent');
  assert.equal(stored.attempts, 1);
  return stored.id;
}

export async function confirmation(request, native, prior) {
  if (prior) {
    assert.deepEqual(await request('POST', 'ai/imports/' + prior.draft + '/confirm', {}), prior.confirmed);
    assert.deepEqual(await request('POST', 'ai-chat/confirm', { planId: prior.planId }), prior.plan);
    return;
  }
  const count = () => schedules.getAllSchedules(owner).length;
  const start = count();
  const draft = activity.createAiImport({ userId: owner, sourceType: 'text', inputText: 'synthetic',
    draft: { kind: 'once', title: 'AI import', dueDate: '2031-05-04', reminderOffsets: [] } });
  const path = 'ai/imports/' + draft.id + '/confirm';
  await request('POST', path, {}, 404, other);
  assert.equal(count(), start);
  const status = () => request('GET', 'operations/ai-import/' + draft.id);
  assert.equal((await status()).state, 'durability_unknown');
  prepareOperation(owner, 'ai-import', draft.id, operationDigest({}));
  const eventCount = () => queryOne("SELECT count(*) AS n FROM orbit_activity_events WHERE user_id=? AND kind='ai_confirmed' AND source_id=?", [owner, draft.id]).n;
  assert.equal((await status()).state, 'uncommitted');
  assert.equal(eventCount(), 0);
  native.interruptNextCommit(draft.id);
  const failed = await request('POST', path, {}, 400);
  assert.equal(failed.error, 'synthetic failure before commit');
  assert.equal((await status()).state, 'uncommitted');
  assert.equal(eventCount(), 0);
  assert.equal(activity.getAiImport(draft.id, owner).status, 'draft');
  assert.equal(count(), start);
  const confirmed = await request('POST', path, {});
  assert.equal((await status()).state, 'committed');
  assert.equal(eventCount(), 1);
  assert.equal((await request('GET', 'operations/ai-import/' + draft.id, undefined, 200, other)).state, 'durability_unknown');
  assert.deepEqual(await request('POST', path, {}), confirmed);
  assert.equal(count(), start + 1);
  const planId = randomUUID();
  accounts.createAiScheduleMessage({ id: randomUUID(), user_id: owner, role: 'assistant', type: 'plan', content: 'pending',
    intent: 'create', schedule_items: null, created_at: new Date().toISOString(),
    plan: JSON.stringify({ id: planId, expiresAt: new Date(Date.now() + 3600000).toISOString(), rawOperations: [
      { type: 'create', data: { title: 'Plan schedule', type: 'todo', start_time: '2031-05-03T09:00:00' } },
      { type: 'update', scheduleId: 'missing-target', data: { title: 'must fail' } },
    ], targetCalendarId: 'personal', today: '2031-05-02' }) });
  await request('GET', 'ai-schedule/history');
  assert.equal(count(), start + 1);
  const plan = await request('POST', 'ai-chat/confirm', { planId });
  assert.equal(plan.partial, true);
  assert.equal(plan.changedDetails.created.length, 1);
  assert.equal(plan.changedDetails.failures.length, 1);
  assert.deepEqual(await request('POST', 'ai-chat/confirm', { planId }), plan);
  assert.equal(count(), start + 2);
  return { draft: draft.id, confirmed, planId, plan };
}

export function receipt(native) {
  const id = 'isolated-operation';
  const key = [owner, 'wave3', id];
  const digest = operationDigest({ value: 'only once' });
  const receipt = () => lookupOperation(...key, digest);
  let count = 0;
  const execute = () => executeOnce(...key, () => {
    count++;
    run("INSERT INTO orbit_model_capabilities(user_id,provider,model,credential_version,capability,verified_at) VALUES('alpha','test','fixture','sample','vision','2026-01-01')");
    return { saved: true };
  }, digest);
  if (native) {
    assert.equal(receipt().state, 'durability_unknown');
    prepareOperation(...key, digest);
    assert.equal(receipt().state, 'uncommitted');
    native.interruptNextCommit(id);
    assert.throws(execute, /synthetic failure/);
    assert.equal(receipt().state, 'uncommitted');
    assert.equal(queryOne("SELECT * FROM orbit_model_capabilities WHERE model='fixture'"), undefined);
    assert.deepEqual(execute(), { saved: true });
  }
  assert.equal(receipt().state, 'committed');
  assert.equal(queryOne("SELECT capability FROM orbit_model_capabilities WHERE model='fixture' AND user_id='alpha'").capability, 'vision');
  assert.deepEqual(execute(), { saved: true });
  assert.equal(count, native ? 2 : 0);
  assert.equal(lookupOperation(other, 'wave3', id).recorded, false);
  assert.throws(() => lookupOperation(...key, operationDigest({ value: 'changed' })), OperationConflict);
}

export async function queue(prior) {
  const conversationId = prior?.conversationId ?? createConversation(owner).id;
  const requestId = prior?.requestId ?? randomUUID();
  const input = { conversationId, requestId, text: 'Fixture', targetDate: '2031-05-03' };
  let calls = 0;
  const previous = setOrbitWorker(async () => {
    calls++;
    return () => finishChatReply(owner, { success: true, intent: 'chat', reply: 'isolated' });
  });
  try {
    submitOrbitRequest(owner, input);
    submitOrbitRequest(owner, input);
    for (let i = 0; i < 200 && getRequest(owner, requestId)?.state !== 'completed'; ++i) await delay(10);
    assert.equal(getRequest(owner, requestId).state, 'completed');
    assert.equal(getRequest(other, requestId), undefined);
    assert.equal(calls, prior ? 0 : 1);
    assert.throws(() => submitOrbitRequest(owner, { ...input, text: 'changed' }), /其他内容/);
    return { conversationId, requestId };
  } finally { setOrbitWorker(previous); }
}

export function digest(native) {
  const v3 = activity.digestV3Store, research = activity.digestResearchStore;
  if (native) {
    const shared = { userId: owner };
    const evidence = { ...shared, id: 'evidence', url: 'https://example.org/sample', publisherKey: 'example',
      documentType: 'release', language: 'en', sourceFact: 'Fixture', publishedAt: '2026-12-10',
      publishedPrecision: 'date', retrievedAt: now, independenceKey: 'evidence', reviewState: 'verified' };
    const event = { ...shared, id: 'event', eventType: 'release', subjectKey: 'fixture', occurrenceKey: 'first',
      title: 'Synthetic event', lifecycle: 'active', currentRevisionId: 'r1', createdAt: now };
    const revision = { ...shared, id: 'r1', eventId: 'event', revisionNo: 1,
      previousRevisionId: null, changeKind: 'initial', facts: [{ factKey: 'status', value: 'ready',
        unit: null, scope: 'fixture', evidenceIds: ['evidence'] }], evidenceIds: ['evidence'], recordedAt: now };
    const next = { ...revision, id: 'r2', revisionNo: 2, previousRevisionId: 'r1', changeKind: 'progress' };
    const analysis = { ...shared, id: 'assessment', eventRevisionId: 'r2', evidenceIds: ['evidence'],
      comparedRevisionIds: ['r1'], analysisKind: 'change_assessment', body: 'Sample changed.', authorKind: 'ai',
      recordedAt: now, factKey: 'status', scope: 'fixture', check: 'complete', assessment: 'material' };
    v3.addEvidence(evidence);
    v3.createEvent(event, revision);
    v3.appendRevision(next);
    v3.addAnalysis(analysis);
    const facts = [{ factKey: 'status', scope: 'fixture', evidenceIndexes: [0] }];
    const snapshot = { schemaVersion: 1, event, revision: { ...next, facts }, previousRevision: { ...revision, facts },
      analysis, evidence: [evidence] };
    v3.saveFrozenCitation({ ...shared, id: 'frozen', reportDate: '2026-12-10', reportVersionKey: 'report',
      citationKey: 'citation', cutoff: now, eventId: 'event', revisionId: 'r2', analysisId: 'assessment',
      previousRevisionId: 'r1', evidenceIds: ['evidence'], snapshot, snapshotSha256: frozenCitationHash(JSON.stringify(snapshot)), createdAt: now });
    const input = { candidateKey: 'candidate', subjectKey: 'fixture', subjectTitle: 'Synthetic', question: 'What changed?', eventRevisionId: 'r2' };
    const res = research.createRun(owner, input, new Date(now));
    const claim = research.claimRun(owner, res.id, new Date(now));
    const completed = research.completeRun(owner, res.id, claim.leaseToken, 'Sample analysis', 'Confirmed sample', new Date(now));
    assert.equal(research.getCurrentVersion(owner, 'fixture'), null);
    research.decideProposal(owner, completed.proposal.id, 'confirm', null, new Date(now));
    for (const table of ['orbit_ai_usage_events', 'digest_v3_frozen_citations', 'digest_v3_revisions',
      'digest_v3_evidence', 'digest_v3_analyses', 'digest_v3_events', 'digest_thesis_versions']) {
      assert.throws(() => native.withPersistenceTransaction(() => {
        run('UPDATE ' + table + ' SET id=id');
      }), /immutable/);
    }
    assert.throws(() => run("INSERT INTO messages(id,session_id,role,content,created_at) VALUES('bad','absent','user','test','2026-01-01')"), /FOREIGN KEY/);
  }
  assert.equal(v3.getEvent(owner, 'event').currentRevisionId, 'r2');
  assert.equal(v3.getEvent(other, 'event'), null);
  assert.equal(v3.getFrozenCitation(owner, 'frozen').snapshot.analysis.body, 'Sample changed.');
  assert.equal(research.getCurrentVersion(owner, 'fixture').body, 'Confirmed sample');
  assert.equal(research.getCurrentVersion(other, 'fixture'), null);
}
