import test from 'node:test';
import assert from 'node:assert/strict';
import { requestCloudContext } from '../src/services/daily-report-context.js';
import { loadNotificationPreferences, saveAndReloadNotificationPreferences } from '../src/services/notification-preferences.js';
import { JsonRequestError, requestJson, type JsonFetcher } from '../src/services/json-client.js';
import { accountRequest, changePassword, createSession, identifySession, sendRegistrationCode, sessionRejected } from '../src/services/session.js';
import { ContextStore, NotificationStore } from '../src/features/settings/state.js';

test('a broken 200 response cannot replace valid preferences with empty defaults', async () => {
  for (const body of ['', '<html>offline</html>', '{}', '{"preference":[]}', '{"preference":null}', '{"preference":{"enabled":"false"}}']) {
    await assert.rejects(loadNotificationPreferences({}, async () => new Response(body)), /格式|服务/);
  }
  let first = true;
  const owner = new NotificationStore({}, async () => {
    if (!first) return new Response('<html>offline</html>');
    first = false;
    return Response.json({ preference: { enabled: true, hour: 9 } });
  });
  await owner.ensure();
  owner.change('hour', 10);
  await owner.reload();
  assert.deepEqual(owner.state.saved, { enabled: true, hour: 9 });
  assert.deepEqual(owner.state.draft, { enabled: true, hour: 10 });
  assert.ok(owner.state.error);
});

test('an invalid PUT acknowledgement never promotes a matching GET to a confirmed save', async () => {
  for (const body of ['', '{}', '{"success":false}', '{"error":"unexpected"}']) {
    const calls: string[] = [];
    await assert.rejects(saveAndReloadNotificationPreferences({ enabled: true }, {}, async (_, init) => {
      calls.push(String(init.method));
      return init.method === 'PUT' ? new Response(body) : Response.json({ preference: { enabled: true } });
    }));
    assert.deepEqual(calls, ['PUT']);
  }
});

test('aborting after headers wins over parsing a late, syntactically valid body', async () => {
  const controller = new AbortController();
  const res = Response.json({ context: { version: 1, context: {}, readFailed: false } });
  const read = res.json.bind(res);
  res.json = async () => { const data = await read(); controller.abort(); return data; };
  await assert.rejects(requestCloudContext({}, undefined, async () => res, controller.signal), { name: 'AbortError' });
});

const identity = { id: 'sample', role: 'user', email: 'sample@example.invalid' };
const sample = (value: unknown, status = 200): JsonFetcher => async () => Response.json(value, { status });

test('only site API paths can receive JSON and headers, and there is no redirect or implicit retry', async () => {
  let count = 0;
  const fetcher: JsonFetcher = async (path, init) => {
    count++;
    assert.equal(path, '/api/example?local=1');
    assert.equal(init.credentials, 'same-origin');
    assert.equal(init.mode, 'same-origin');
    assert.equal(init.redirect, 'error');
    assert.equal(init.cache, 'no-store');
    assert.equal(init.method, 'PUT');
    assert.equal(new Headers(init.headers).get('Authorization'), 'Bearer sample');
    assert.equal(new Headers(init.headers).get('Content-Type'), 'application/json');
    assert.deepEqual(JSON.parse(String(init.body)), { confirmed: true });
    return Response.json({ code: 'BUSY', error: '请稍后核对' }, { status: 503 });
  };
  const options = { headers: { Authorization: 'Bearer sample' }, body: { confirmed: true }, method: 'PUT' as const, fetcher };
  for (const path of ['//other.invalid/api/me', 'https://other.invalid/api/me', '/api/../outside', '/api/%2e%2e/outside',
    '/api/\\outside', '/api/me#hash', ' /api/me']) {
    await assert.rejects(requestJson(path, options), TypeError);
  }
  assert.equal(count, 0);
  await assert.rejects(requestJson('/api/example?local=1', options), { kind: 'unavailable', status: 503, code: 'BUSY', message: '请稍后核对' });
  assert.equal(count, 1);
});

test('HTTP status, optional legacy error and typed code are independent from session policy', async () => {
  for (const [status, kind] of [[400, 'rejected'], [401, 'unauthorized'], [403, 'forbidden'], [409, 'conflict'],
    [423, 'conflict'], [429, 'limited'], [500, 'unavailable'], [503, 'unavailable']] as const) {
    await assert.rejects(requestJson('/api/example', { fetcher: sample({ error: '旧错误' }, status) }), error => {
      assert.ok(error instanceof JsonRequestError);
      assert.equal(error.kind, kind);
      assert.equal(error.status, status);
      assert.equal(error.message, '旧错误');
      assert.equal(error.code, undefined);
      assert.equal(sessionRejected(error, 'me'), status === 401 || status === 403);
      return true;
    });
    for (const body of ['<html>proxy</html>', '', '{"error":{"internal":true},"code":true}']) {
      await assert.rejects(requestJson('/api/example', { fetcher: async () => new Response(body, { status }) }), error => {
        assert.ok(error instanceof JsonRequestError);
        assert.equal(error.status, status);
        assert.equal(error.kind, kind);
        assert.doesNotMatch(error.message, /proxy|internal|object Object/);
        assert.equal(sessionRejected(error, 'me'), false);
        return true;
      });
    }
  }
  await assert.rejects(requestJson('/api/example', { fetcher: async () => { throw new TypeError('synthetic offline'); } }),
    { kind: 'network', status: 0 });
});

test('the session DTO rejects empty or contradictory successes and discards extra account fields', async () => {
  const signal = new AbortController().signal;
  for (const user of [null, [], {}, { ...identity, role: 'guest' }, { ...identity, email: null },
    { ...identity, id: 3 }, { ...identity, id: ' ' }, { ...identity, disabled: 1 }]) {
    await assert.rejects(identifySession('sample', signal, sample({ user })), { kind: 'invalid' });
    await assert.rejects(createSession('/api/auth/login', {}, signal, sample({ token: 'sample', user })), { kind: 'invalid' });
  }
  for (const token of [null, [], {}, '', ' ', 'undefined', 'null', 'bad\nheader']) {
    await assert.rejects(createSession('/api/auth/register', {}, signal, sample({ token, user: identity })), { kind: 'invalid' });
  }
  for (const data of [{ success: false }, { error: 'failed' }]) {
    await assert.rejects(createSession('/api/auth/login', {}, signal, sample({ ...data, user: identity, token: 'sample' })), { kind: 'invalid' });
  }
  const result = await identifySession('sample', signal, async (url, init) => {
    assert.equal(url, '/api/auth/me');
    assert.equal(new Headers(init.headers).get('Authorization'), 'Bearer sample');
    assert.equal(init.signal, signal);
    return Response.json({ user: { ...identity, disabled: 0, extra: 'server-only' } });
  });
  assert.deepEqual(result, identity);
  for (const path of ['/api/auth/register', '/api/auth/login'] as const) {
    const auth = await createSession(path, { email: identity.email }, signal, async (url, init) => {
      assert.equal(url, path);
      assert.equal(init.method, 'POST');
      assert.equal(new Headers(init.headers).has('Authorization'), false);
      return Response.json({ user: identity, token: 'sample' });
    });
    assert.deepEqual(auth, { token: 'sample', user: identity });
  }
});

test('password and email confirmation require affirmative route-specific acknowledgements', async () => {
  const signal = new AbortController().signal;
  for (const value of [{}, { success: false }, { success: true, error: 'failure' }]) {
    await assert.rejects(sendRegistrationCode({}, signal, sample(value)), { kind: 'invalid' });
    await assert.rejects(changePassword('sample', 'old', 'new', signal, sample(value)), { kind: 'invalid' });
  }
  await assert.rejects(changePassword('sample', 'old', 'new', signal, sample({ success: true })), { kind: 'invalid' });
  await changePassword('sample', 'old', 'new', signal, sample({ success: true, reauthRequired: true }));
  await sendRegistrationCode({}, signal, sample({ success: true }));
  for (const status of [400, 409, 503]) {
    await assert.rejects(changePassword('sample', 'old', 'new', signal, sample({ code: 'ACCOUNT_CHANGED' }, status)), error => {
      assert.equal(sessionRejected(error, 'password'), status === 409);
      assert.equal(sessionRejected(error, 'me'), false);
      return true;
    });
  }
});

test('account, category and caller cancellation win even if an adapter ignores AbortSignal', async () => {
  for (const stage of ['start', 'headers', 'body', 'error'] as const) {
    const owner = new AbortController();
    let calls = 0;
    const fetcher: JsonFetcher = async () => {
      calls++;
      if (stage === 'headers' || stage === 'error') owner.abort();
      if (stage === 'error') throw new Error('late connection failure');
      const response = Response.json({ success: true });
      response.json = async () => { owner.abort(); throw new SyntaxError('broken body'); };
      return response;
    };
    if (stage === 'start') owner.abort();
    await assert.rejects(requestJson('/api/example', { fetcher, signal: owner.signal }), { name: 'AbortError' });
    assert.equal(calls, stage === 'start' ? 0 : 1);
  }
  for (const reason of ['lifetime', 'caller', 'account'] as const) {
    const lifetime = new AbortController(), caller = new AbortController();
    let token = 'first', calls = 0;
    const request = accountRequest(token, lifetime.signal, async (_, init) => {
      calls++;
      const headers = new Headers(init?.headers);
      assert.equal(headers.get('Authorization'), 'Bearer first');
      assert.equal(headers.get('X-Operation'), 'keep');
      assert.equal(init?.mode, 'same-origin');
      if (reason === 'account') token = 'second';
      else (reason === 'caller' ? caller : lifetime).abort();
      assert.equal(init?.signal?.aborted, reason !== 'account');
      return Response.json({ ok: true });
    }, () => token);
    const init = { headers: { authorization: 'Bearer other', 'X-Operation': 'keep' }, signal: caller.signal };
    await assert.rejects(request('/api/example', init), { name: 'AbortError' });
    await assert.rejects(request('/api/example', init), { name: 'AbortError' });
    assert.equal(calls, 1);
  }
});

test('files, streams and uploads retain their original bodies outside the JSON parser', async () => {
  const file = new Blob([new Uint8Array([0, 128, 255])], { type: 'application/octet-stream' });
  for (const response of [new Response(file), new Response('event: ready\ndata: {}\n\n', { headers: { 'Content-Type': 'text/event-stream' } })]) {
    const raw = accountRequest('sample', new AbortController().signal, async (_, init) => {
      assert.equal(init?.body, file);
      assert.equal(new Headers(init?.headers).get('Content-Type'), file.type);
      return response;
    }, () => 'sample');
    const received = await raw('/api/example', { method: 'POST', body: file, headers: { 'Content-Type': file.type } });
    assert.equal(received, response);
    assert.equal(received.bodyUsed, false);
    assert.ok((await received.arrayBuffer()).byteLength);
  }
});

test('a canceled PUT cannot be followed by an implicit preference GET', async () => {
  const owner = new AbortController(), calls: string[] = [];
  await assert.rejects(saveAndReloadNotificationPreferences({ hour: 7 }, {}, async (_path, init) => {
    calls.push(String(init.method));
    owner.abort();
    return Response.json({ success: true });
  }, owner.signal), { name: 'AbortError' });
  assert.deepEqual(calls, ['PUT']);
});

test('lost body after a write stays uncertain and retains any known HTTP status', async () => {
  for (const [status, kind] of [[200, 'network'], [409, 'conflict'], [503, 'unavailable']] as const) {
    let attempts = 0;
    await assert.rejects(requestCloudContext({}, { context: {}, expectedVersion: 3 }, async () => {
      attempts++;
      return new Response(new ReadableStream({ start(controller) { controller.error(new TypeError('body lost')); } }), { status });
    }), { status, kind, reported: false });
    assert.equal(attempts, 1);
  }
});

const savedPreferences = {
  enabled: false, hour: 16, minute: 35, reminderEmail: 'before@example.invalid', emailEnabled: false,
  reportEmailEnabled: true, inAppEnabled: false, browserEnabled: true, timezone: 'Asia/Shanghai',
  quietHoursEnabled: true, quietStart: '23:00', quietEnd: '06:30', homeLocation: null,
};

test('an incomplete read or readback cannot discard saved fields or confirm a partial response', async () => {
  for (const stage of ['reload', 'save']) for (const broken of [
    { enabled: true }, { ...savedPreferences, enabled: true, emailEnabled: undefined },
    { ...savedPreferences, homeLocation: {} }, { ...savedPreferences, quietStart: '26:60' },
  ]) {
    let loaded = false;
    const owner = new NotificationStore({}, async (_, init) => {
      if (init?.method === 'PUT') return Response.json({ success: true });
      if (loaded) return Response.json({ preference: broken });
      loaded = true;
      return Response.json({ preference: savedPreferences });
    });
    await owner.ensure();
    owner.change('reminderEmail', 'draft@example.invalid');
    if (stage === 'reload') await owner.reload();
    else assert.equal(await owner.saveImmediate({ enabled: true }), false);
    assert.deepEqual(owner.state.saved, savedPreferences);
    assert.deepEqual(owner.state.draft, { ...savedPreferences, reminderEmail: 'draft@example.invalid' });
    assert.equal(owner.state.notice, '');
    assert.ok(owner.state.error);
  }
  for (const preference of [{}, { unknown: 'field' }, { enabled: 1 }]) {
    const calls: string[] = [];
    await assert.rejects(saveAndReloadNotificationPreferences({ enabled: true }, {}, async (_, init) => {
      calls.push(String(init.method));
      return Response.json({ preference: init.method === 'GET' ? { ...savedPreferences, enabled: true } : preference });
    }));
    assert.deepEqual(calls, ['PUT']);
  }
});

test('the captured identity is checked after reading the body, before work continues or a store reports success', async () => {
  for (const stage of ['put', 'readback', 'profile'] as const) {
    const controller = new AbortController();
    let current = 'first';
    const methods: string[] = [];
    const context = (version: number) => ({ context: { version, readFailed: false, context: { profile: { name: 'person' } } } });
    const request = accountRequest('first', controller.signal, async (_, init) => {
      methods.push(String(init?.method));
      if (methods.length === 1) return Response.json(stage === 'profile' ? context(1) : { preference: savedPreferences });
      if (stage === 'readback' && init?.method === 'PUT') return Response.json({ success: true });
      const response = Response.json(stage === 'profile' ? context(2) : stage === 'put'
        ? { success: true } : { preference: { ...savedPreferences, enabled: true } });
      const read = response.json.bind(response);
      response.json = async () => { const data = await read(); current = 'second'; return data; };
      return response;
    }, () => current);
    if (stage === 'profile') {
      const owner = new ContextStore({}, request, controller.signal);
      await owner.ensure();
      owner.change(['profile', 'name'], 'new');
      await owner.save('profile');
      assert.equal(owner.state.saved?.version, 1);
      assert.equal(owner.state.notice, '');
      assert.equal(owner.dirty(), true);
    } else {
      const owner = new NotificationStore({}, request, controller.signal);
      await owner.ensure();
      assert.equal(await owner.saveImmediate({ enabled: true }), false);
      assert.equal(owner.state.notice, '');
      assert.deepEqual(owner.state.saved, savedPreferences);
    }
    assert.deepEqual(methods, stage === 'readback' ? ['GET', 'PUT', 'GET'] : ['GET', 'PUT']);
  }
});

test('unknown write outcome or a stale Cloud acknowledgement does not discard either draft', async () => {
  for (const version of [2, 3, 5]) {
    const original = { profile: { name: 'before' }, preferences: { focus: 'before' } };
    const owner = new ContextStore({}, async (_, init) => Response.json({
      context: { version: init?.method === 'PUT' ? version : 3, context: original, readFailed: false },
    }));
    await owner.ensure();
    owner.change(['profile', 'name'], 'changed');
    owner.change(['preferences', 'focus'], 'retain');
    await owner.save('profile');
    assert.equal(owner.state.saved?.version, 3);
    assert.equal(owner.state.notice, '');
    assert.equal(owner.state.conflict, false);
    assert.ok(owner.state.error);
    assert.deepEqual(owner.state.draft, { profile: { name: 'changed' }, preferences: { focus: 'retain' } });
  }
});

test('a failed refresh removes old confirmation without erasing the previous snapshot', async () => {
  const owner = new NotificationStore({}, async (_, init) => {
    if (init?.method === 'PUT') return Response.json({ success: true });
    if (failed) return Response.json({ error: '合成读取失败' }, { status: 503 });
    return Response.json({ preference: savedPreferences });
  });
  let failed = false;
  await owner.ensure();
  assert.equal(await owner.saveImmediate({ enabled: false }), true);
  assert.ok(owner.state.notice);
  failed = true;
  await owner.reload();
  assert.equal(owner.state.notice, '');
  assert.match(owner.state.error, /合成读取失败/);
  assert.deepEqual(owner.state.saved, savedPreferences);
  await assert.rejects(loadNotificationPreferences({}, sample({ success: 'false', preference: savedPreferences })), { kind: 'invalid' });
});

test('invalid notification fields cannot masquerade as restoring the default address or location', async () => {
  for (const item of [
    { reminderEmail: '' }, { reminderEmail: '  ' }, { reminderEmail: 'not-an-address' },
    { reminderEmail: 'test@site' }, { reminderEmail: ' sample@example.invalid' }, { timezone: ' ' },
    { homeLocation: { name: 'local', latitude: 0, longitude: 0, country: {} } },
    { homeLocation: { name: 'local', latitude: 0, longitude: 0, timezone: ' ' } },
  ]) {
    let loaded = false;
    const owner = new NotificationStore({}, async (_, init) => {
      if (init?.method === 'PUT') return Response.json({ success: true });
      const preference = loaded ? { ...savedPreferences, enabled: true, ...item } : savedPreferences;
      loaded = true;
      return Response.json({ preference });
    });
    await owner.ensure();
    await owner.reload();
    assert.ok(owner.state.error);
    assert.deepEqual(owner.state.saved, savedPreferences);
    assert.equal(await owner.saveImmediate({ enabled: true }), false);
    assert.deepEqual(owner.state.saved, savedPreferences);
    assert.equal(owner.state.notice, '');
  }
});

test('nested API errors are opt-in and flat errors stay readable', async () => {
  const body = { success: false, error: { code: 'INVALID_SORT', message: '排序不正确' } };
  const read = (data: unknown, nestedError?: boolean) => requestJson('/api/library/preferences', {
    fetcher: async () => Response.json(data, { status: 400 }), nestedError, fallback: '读取失败',
  });
  await assert.rejects(read(body), { status: 400, message: '读取失败', reported: false });
  await assert.rejects(read(body, true), { status: 400, code: 'INVALID_SORT', message: '排序不正确', reported: true });
  for (const nested of [undefined, true]) {
    await assert.rejects(read({ error: '旧版错误', code: 'BAD' }, nested), { code: 'BAD', message: '旧版错误' });
  }
  await assert.rejects(read({ error: { message: {} } }, true), { message: '读取失败', reported: false });
});
