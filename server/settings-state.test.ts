import test from 'node:test';
import assert from 'node:assert/strict';
import { ContextStore, NotificationStore } from '../src/features/settings/state.js';
import { resolveSetting } from '../src/utils/module-settings.js';
import { helpQuestion, appendHelpQuestion } from '../src/features/help/topics.js';
import { withAiRoutingWrite } from '../src/utils/ai-routing-write.js';
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
const envelope = (context: Record<string, unknown>, version = 3) => ({ version, context, readFailed: false, createdAt: null, updatedAt: null });

test('routing writers read the latest snapshot in order and continue after a rejected write', async () => {
  const order: string[] = [];
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  let defaultModel = 'old';
  const first = withAiRoutingWrite(async () => {
    order.push('read default');
    await hold;
    defaultModel = 'new';
    order.push('write default');
  });
  const failing = withAiRoutingWrite(async () => {
    order.push('failed write');
    throw new Error('synthetic failure');
  });
  const outcome = assert.rejects(failing, /synthetic failure/);
  const feature = withAiRoutingWrite(async () => {
    order.push('read feature');
    return defaultModel;
  });
  await Promise.resolve();
  assert.deepEqual(order, ['read default']);
  release();
  await Promise.all([first, outcome]);
  assert.equal(await feature, 'new');
  assert.deepEqual(order, ['read default', 'write default', 'failed write', 'read feature']);
});

test('Cloud owner saves one domain, preserves the other draft, unknown fields and shared latest version', async () => {
  let saved = envelope({ profile: { name: 'saved', unknown: 'keep' }, preferences: { focus: 'old' }, future: { nested: [1, 2] } });
  const bodies: any[] = [];
  const fetcher: typeof fetch = async (_url, init) => {
    if (init?.method === 'PUT') { const body = JSON.parse(init.body as string); bodies.push(body); assert.equal(body.expectedVersion, saved.version); saved = envelope(body.context, saved.version + 1); }
    return json({ context: saved });
  };
  const owner = new ContextStore({ Authorization: 'synthetic' }, fetcher); await owner.ensure();
  owner.change(['profile', 'name'], 'draft profile'); owner.change(['preferences', 'focus'], 'draft report');
  await owner.save('profile');
  assert.equal((bodies[0].context.preferences as any).focus, 'old'); assert.equal((saved.context.profile as any).unknown, 'keep');
  assert.equal((owner.state.draft.preferences as any).focus, 'draft report'); assert.equal(owner.dirty('profile'), false); assert.equal(owner.dirty('report'), true);
  await owner.save('report'); assert.equal(bodies[1].expectedVersion, 4); assert.equal((saved.context.profile as any).name, 'draft profile'); assert.deepEqual(saved.context.future, { nested: [1, 2] }); assert.equal(owner.dirty(), false);
});
test('409 preserves both Cloud drafts and blocks further writes until an explicit reload', async () => {
  let puts = 0;
  const owner = new ContextStore({}, async (_url, init) => init?.method === 'PUT' ? (++puts, json({ error: '版本冲突' }, 409)) : json({ context: envelope({ profile: { name: 'saved' }, preferences: { focus: 'saved' } }) }));
  await owner.ensure(); owner.change(['profile', 'name'], 'mine'); owner.change(['preferences', 'focus'], 'report mine'); await owner.save('profile'); await owner.save('report');
  assert.equal(puts, 1); assert.equal(owner.state.conflict, true); assert.equal((owner.state.draft.profile as any).name, 'mine'); assert.equal((owner.state.draft.preferences as any).focus, 'report mine');
  owner.reset('profile'); assert.equal(owner.dirty('report'), true); assert.equal(owner.state.conflict, true);
  await owner.reload(); assert.equal(owner.state.conflict, false); assert.equal(owner.dirty(), false);
});
test('canceling the only domain change is clean even when merging reorders root object keys', async () => {
  const context = { profile: { background: { career_context: 'saved' } }, preferences: { prefer: ['keep'] }, extension: { a: 1, b: 2 } };
  const owner = new ContextStore({}, async () => json({ context: envelope(context) })); await owner.ensure();
  owner.change(['profile', 'background', 'career_context'], 'draft'); assert.equal(owner.dirty(), true); owner.reset('profile');
  assert.deepEqual(owner.state.draft, context); assert.equal(owner.dirty(), false); assert.equal(owner.dirty('profile'), false);
});
test('failed Cloud reads never replace saved data and ordinary domain saves adopt clean server fields', async () => {
  let fail = false;
  const owner = new ContextStore({}, async (_url, init) => fail ? json({ error: 'unavailable' }, 503) : json({ context: envelope({ profile: { name: init?.method === 'PUT' ? 'new' : 'old' }, serverField: 'keep' }, init?.method === 'PUT' ? 4 : 3) }));
  await owner.ensure(); owner.change(['profile', 'name'], 'new'); await owner.save('profile'); assert.equal(owner.dirty(), false);
  fail = true; await owner.reload(); assert.equal(owner.state.saved?.version, 4); assert.equal((owner.state.draft.profile as any).name, 'new'); assert.match(owner.state.error, /unavailable/);
});
test('notification automatic saves keep other dirty fields and serialize PUT then GET', async () => {
  let saved: Record<string, unknown> = { reminderEmail: 'old@example.invalid', enabled: false, reportEmailEnabled: false, quietStart: '22:00' };
  const calls: string[] = [], writes: any[] = [];
  const fetcher: typeof fetch = async (_url, init) => {
    calls.push(init?.method || 'GET');
    if (init?.method === 'PUT') { const body = JSON.parse(init.body as string); writes.push(body); await new Promise(resolve => setTimeout(resolve, 5)); saved = { ...saved, ...body }; }
    return json({ preference: saved });
  };
  const owner = new NotificationStore({}, fetcher); await owner.ensure(); owner.change('reminderEmail', 'draft@example.invalid'); owner.change('quietStart', '23:00');
  await Promise.all([owner.save(['enabled'], { enabled: true }), owner.save(['reportEmailEnabled'], { reportEmailEnabled: true })]);
  assert.deepEqual(calls, ['GET', 'PUT', 'GET', 'PUT', 'GET']); assert.deepEqual(writes, [{ enabled: true }, { reportEmailEnabled: true }]);
  assert.equal(owner.state.draft.reminderEmail, 'draft@example.invalid'); assert.equal(owner.state.draft.quietStart, '23:00'); assert.equal(owner.state.saved?.reminderEmail, 'old@example.invalid');
  await owner.save(['reminderEmail']); assert.equal(owner.state.draft.quietStart, '23:00'); assert.equal(owner.dirty(), true);
});
test('edits during a notification write survive acknowledgment and readback mismatch remains dirty', async () => {
  let saved = { reminderEmail: 'old@example.invalid', enabled: false }, mismatch = false;
  const owner = new NotificationStore({}, async (_url, init) => {
    if (init?.method === 'PUT') { const payload = JSON.parse(init.body as string); owner.change('reminderEmail', 'newer@example.invalid'); if (!mismatch) saved = { ...saved, ...payload }; }
    return json({ preference: saved });
  });
  await owner.ensure(); owner.change('reminderEmail', 'first@example.invalid'); await owner.save(['reminderEmail']); assert.equal(owner.state.draft.reminderEmail, 'newer@example.invalid');
  mismatch = true; await owner.save(['enabled'], { enabled: true }); assert.match(owner.state.error, /回读/); assert.equal(owner.state.draft.enabled, true); assert.equal(owner.state.saved?.enabled, false);
  await owner.reload(); assert.equal(owner.state.draft.reminderEmail, 'newer@example.invalid'); assert.equal(owner.state.draft.enabled, true);
});
test('notification failed writes retain a retryable draft and do not block later queued operations', async () => {
  let failed = true, saved = { enabled: false, reportEmailEnabled: false };
  const owner = new NotificationStore({}, async (_url, init) => { if (init?.method === 'PUT') { if (failed) { failed = false; throw new Error('synthetic offline'); } saved = { ...saved, ...JSON.parse(init.body as string) }; } return json({ preference: saved }); });
  await owner.ensure(); await owner.save(['enabled'], { enabled: true }); assert.equal(owner.state.pending, 0); assert.equal(owner.state.draft.enabled, true); assert.match(owner.state.error, /offline/);
  await owner.save(['reportEmailEnabled'], { reportEmailEnabled: true }); assert.equal(owner.state.saved?.reportEmailEnabled, true); assert.equal(owner.state.draft.enabled, true);
});
test('settings targets reject unknown and forbidden IDs while retaining legacy sections', () => {
  assert.deepEqual(resolveSetting('library-personal-preferences'), { kind: 'known', path: '/settings/account/profile' });
  assert.deepEqual(resolveSetting('ai-chat-model'), { kind: 'known', path: '/settings/ai' });
  assert.deepEqual(resolveSetting('settings-notifications'), { kind: 'known', path: '/settings/notifications' });
  assert.deepEqual(resolveSetting('settings-report-personalization'), { kind: 'known', path: '/settings/reports' });
  assert.deepEqual(resolveSetting('settings-admin'), { kind: 'forbidden' });
  assert.deepEqual(resolveSetting('settings-admin', true), { kind: 'known', path: '/settings/advanced' });
  assert.deepEqual(resolveSetting('setting-account-not-a-real-id'), { kind: 'unknown' });
  assert.deepEqual(resolveSetting('android-fcm-test'), { kind: 'unknown' });
});
test('help accepts only controlled question IDs and appends without replacing an existing draft', () => {
  const question = helpQuestion('notifications')!;
  assert(question); assert.equal(helpQuestion('https://malicious.invalid'), null); assert.equal(helpQuestion('arbitrary user content'), null);
  assert.equal(appendHelpQuestion('previous text', question), 'previous text\n\n' + question);
  assert.equal(appendHelpQuestion('previous text\n\n' + question, question), 'previous text\n\n' + question);
});

test('failed immediate writes roll back only their attempted fields and preserve newer queued values', async () => {
  let saved = { enabled: false, quietStart: '22:00', reportEmailEnabled: false, reminderEmail: 'saved@example.invalid' };
  let count = 0;
  const owner = new NotificationStore({}, async (_url, init) => {
    if (init?.method === 'PUT') {
      if (++count === 1) return Response.json({ error: 'synthetic failure' }, { status: 503 });
      saved = { ...saved, ...JSON.parse(init.body as string) };
    }
    return json({ preference: saved });
  });
  await owner.ensure();
  owner.change('reminderEmail', 'unsent@example.invalid');
  const failure = owner.saveImmediate({ enabled: true, quietStart: '23:30' });
  const queued = owner.saveImmediate({ enabled: true, reportEmailEnabled: true });
  assert.equal(await failure, false);
  assert.equal(owner.state.draft.enabled, true);
  assert.equal(owner.state.draft.quietStart, '22:00');
  assert.equal(owner.state.draft.reminderEmail, 'unsent@example.invalid');
  assert.equal(await queued, true);
  assert.deepEqual(owner.state.saved, { ...saved, enabled: true, reportEmailEnabled: true });
  assert.equal(owner.state.pending, 0);
});

test('409 review rebases each field without saving the other domain or replacing server extensions', async () => {
  let writes = 0;
  const base = { profile: { name: 'original' }, preferences: { focus: 'old' } };
  const remote = { profile: { name: 'another', city: 'new' }, preferences: { focus: 'old' }, future: [1] };
  const owner = new ContextStore({}, async (_url, init) => {
    if (init?.method !== 'PUT') return json({ context: envelope(writes ? remote : base, writes ? 4 : 3) });
    if (++writes === 1) return json({ error: '冲突' }, 409);
    const payload = JSON.parse(String(init.body));
    assert.deepEqual(payload, { expectedVersion: 4, context: { ...remote, profile: { name: 'mine', city: 'new' } } });
    return json({ context: envelope(payload.context, 5) });
  });
  await owner.ensure();
  owner.change(['profile', 'name'], 'mine');
  owner.change(['preferences', 'focus'], 'draft');
  await owner.save('profile');
  assert.equal(owner.state.conflict, true);
  const latest = await owner.readLatest();
  assert.ok(latest);
  owner.reconcile(latest, new Set());
  assert.equal(writes, 1);
  await owner.save('profile');
  assert.equal(owner.state.saved?.version, 5);
  assert.equal(owner.dirty('profile'), false);
  assert.equal(owner.dirty('report'), true);
  assert.deepEqual(owner.state.draft.preferences, { focus: 'draft' });
});

test('a lost notification receipt is checked by GET alone, rebasing unrelated drafts on what is actually stored', async () => {
  for (const kind of ['network', 'server', 'partial', 'timeout']) {
    const calls: string[] = [];
    const owner = new NotificationStore({}, async (_url, init) => {
      calls.push(init!.method!);
      if (init?.method === 'PUT') {
        if (kind === 'server') return Response.json({ error: '未确认' }, { status: 503 });
        if (kind === 'network') throw new TypeError('offline');
        if (kind === 'timeout') throw new DOMException('timeout', 'TimeoutError');
        return Response.json({ success: true }, { status: 206 });
      }
      return json({ preference: { enabled: calls.length > 1, minute: 30, quietStart: '23:00' } });
    });
    await owner.ensure();
    owner.change('quietStart', '22:00');
    assert.equal(await owner.saveImmediate({ enabled: true }), true);
    assert.deepEqual(calls, ['GET', 'PUT', 'GET']);
    assert.match(owner.state.notice, /重新读取/);
    assert.equal(owner.state.saved?.enabled, true);
    assert.equal(owner.state.draft.quietStart, '22:00');
    assert.equal(owner.dirty(), true);
  }
});

test('a partial notification readback blocks new writes until a complete read, retaining edits and the last confirmed time', async () => {
  let complete = false;
  const calls: string[] = [];
  const owner = new NotificationStore({}, async (_url, init) => {
    calls.push(init!.method!);
    if (init?.method === 'PUT') return json({ success: true });
    const first = calls.length === 1;
    return Response.json({ preference: { enabled: !first, minute: 30, reportEmailEnabled: false } },
      { status: first || complete ? 200 : 206 });
  });
  await owner.ensure();
  const initial = owner.state.lastRead;
  assert.ok(initial instanceof Date);
  owner.change('minute', 25);
  assert.equal(await owner.saveImmediate({ enabled: true }), false);
  assert.equal(owner.state.readRequired, true);
  assert.equal(owner.state.saved?.enabled, false);
  assert.equal(owner.state.draft.enabled, false);
  assert.equal(owner.state.lastRead, initial);
  assert.equal(await owner.saveImmediate({ reportEmailEnabled: true }), false);
  assert.equal(owner.state.draft.reportEmailEnabled, false);
  assert.equal(owner.state.notice, '');
  assert.deepEqual(calls, ['GET', 'PUT', 'GET']);
  complete = true;
  await owner.reload();
  assert.equal(owner.state.readRequired, false);
  assert.equal(owner.state.saved?.enabled, true);
  assert.equal(owner.state.draft.enabled, true);
  assert.equal(owner.state.draft.minute, 25);
  assert.notEqual(owner.state.lastRead, initial);
  assert.deepEqual(calls, ['GET', 'PUT', 'GET', 'GET']);
});

test('a reported validation error needs no follow-up, while a failed recheck holds already queued writes', async () => {
  for (const validation of [true, false]) {
    const calls: string[] = [];
    const owner = new NotificationStore({}, async (_, init) => {
      calls.push(init!.method!);
      if (calls.length === 1) return json({ preference: { enabled: false, reportEmailEnabled: false } });
      if (validation) return Response.json({ error: '请核对时间' }, { status: 422 });
      throw new TypeError('offline');
    });
    await owner.ensure();
    const attempt = owner.saveImmediate({ enabled: true });
    const other = validation ? undefined : owner.saveImmediate({ reportEmailEnabled: true });
    assert.equal(await attempt, false);
    if (other) assert.equal(await other, false);
    assert.deepEqual(calls, validation ? ['GET', 'PUT'] : ['GET', 'PUT', 'GET']);
    assert.equal(owner.state.readRequired, !validation);
    assert.match(owner.state.error, validation ? /请核对时间/ : /offline/);
    assert.equal(owner.state.pending, 0);
    assert.equal(owner.dirty(), false);
  }
});

test('an edit back to the earlier notification value survives a successful write in flight', async () => {
  let saved = { enabled: true, hour: 8, minute: 30 };
  const calls: string[] = [];
  const owner = new NotificationStore({}, async (_, init) => {
    calls.push(init!.method!);
    if (init?.method === 'PUT') {
      saved = { ...saved, ...JSON.parse(init.body as string) };
      owner.change('hour', 8);
    }
    return json({ preference: saved });
  });
  await owner.ensure();
  assert.equal(await owner.save(['hour', 'minute'], { hour: 10, minute: 15 }), true);
  assert.deepEqual(calls, ['GET', 'PUT', 'GET']);
  assert.equal(owner.state.saved?.hour, 10);
  assert.equal(owner.state.draft.hour, 8);
  assert.equal(owner.state.draft.minute, 15);
  assert.equal(owner.dirty(), true);
});

test('a legacy first read can omit a field, but an unconfirmed change must wait for that field', async () => {
  for (const interrupted of [false, true]) {
    let confirmed = false;
    const calls: string[] = [];
    const owner = new NotificationStore({}, async (_, init) => {
      calls.push(init!.method!);
      if (init?.method === 'PUT') {
        if (interrupted) throw new TypeError('offline');
        return json({ success: true });
      }
      return json({ preference: { enabled: true, minute: 5, ...(confirmed ? { reportEmailEnabled: true } : {}) } });
    });
    await owner.ensure();
    assert.equal(owner.state.readRequired, false);
    const first = owner.saveImmediate({ reportEmailEnabled: true });
    const next = owner.saveImmediate({ enabled: false });
    assert.equal(await first, false);
    assert.equal(await next, false);
    assert.equal(owner.state.readRequired, true);
    assert.equal(owner.dirty(), false);
    await owner.reload();
    assert.equal(owner.state.readRequired, true);
    assert.equal(await owner.saveImmediate({ enabled: false }), false);
    confirmed = true;
    await owner.reload();
    assert.equal(owner.state.readRequired, false);
    assert.equal(owner.state.saved?.reportEmailEnabled, true);
    assert.equal(owner.dirty(), false);
    assert.deepEqual(calls, ['GET', 'PUT', 'GET', 'GET', 'GET']);
  }
});

test('a delayed confirmation of the normalized default clears only the submitted notification draft', async () => {
  const address = 'sample@example.invalid';
  const calls: string[] = [];
  const owner = new NotificationStore({}, async (_, init) => {
    calls.push(init!.method!);
    if (init?.method === 'PUT') return json({ success: true });
    if (calls.length === 3) throw new TypeError('offline');
    return json({ preference: { enabled: true, reminderEmail: calls.length === 1 ? 'old@example.invalid' : address } });
  });
  await owner.ensure();
  owner.change('reminderEmail', '');
  assert.equal(await owner.save(['reminderEmail'], { reminderEmail: address }, 'input'), false);
  assert.equal(owner.state.draft.reminderEmail, '');
  assert.equal(owner.dirty(), true);
  await owner.reload();
  assert.equal(owner.state.draft.reminderEmail, address);
  assert.equal(owner.dirty(), false);
  assert.deepEqual(calls, ['GET', 'PUT', 'GET', 'GET']);
});

test('the notification exit guard recognizes a restored default without ignoring unrelated edits', async () => {
  const address = 'default@example.invalid';
  const owner = new NotificationStore({}, async () => json({ preference: { enabled: true, reminderEmail: address } }));
  await owner.ensure();
  owner.change('reminderEmail', '');
  assert.equal(owner.dirty(address), false);
  assert.equal(owner.dirty('other@example.invalid'), true);
  owner.change('enabled', false);
  assert.equal(owner.dirty(address), true);
});
