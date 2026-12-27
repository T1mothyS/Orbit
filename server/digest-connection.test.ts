import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { Duplex } from 'node:stream';
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import dns from 'node:dns/promises';
import { createTemporaryFixture } from '../scripts/temporary-fixture.js';
import type { DigestV2 } from './digest-v2-contract.js';

process.env.DATA_DIR = createTemporaryFixture('orbit-digest-connection-');
process.env.NODE_ENV = 'test';
process.env.BACKGROUND_JOBS_ENABLED = 'false';
for (const key of ['DIGEST_MEDIA_PROXY_URL', 'DIGEST_MEDIA_DNS_MODE', 'DIGEST_MEDIA_RELAY_URL',
  'DIGEST_MEDIA_RELAY_SECRET', 'DIGEST_V2_MEDIA_STORE']) delete process.env[key];
const { runWriter, enterMaintenance, exitMaintenance, maintenanceStatus } = await import('./runtime/maintenance.js');
const { prepareDigestMedia } = await import('./digest-v2-media.js');
const { fetchDigestImage } = await import('./digest-v2-fetch.js');
const addresses = () => [{ address: '93.184.216.34', family: 4 as const }];
const digest = {
  date: '2026-12-22', stories: [], macro: [], market: [],
  media: [{ id: 'cover', evidence_id: 'e', category: 'Market', url: 'https://images.example.com/cover' }],
  evidence: [{ id: 'e', url: 'https://news.example.com/source' }],
} as unknown as DigestV2;
function prepare() {
  return runWriter(() => prepareDigestMedia(digest, {
    mode: 'shadow', storage: null,
    rules: [{ pageHost: 'news.example.com', imageHosts: ['images.example.com'], licenseRef: 'fixture', policy: 'OWNED_OPEN' }],
    fetchOptions: { lookup: async () => addresses() },
  }));
}

for (const phase of ['direct DNS', 'proxy DNS', 'tunnel', 'TLS', 'retry']) {
  test(`digest downloads stop after ${phase} when the writer is draining`, async t => {
    const trace: string[] = [];
    let drain: Promise<void> | undefined;
    let closed = 0;
    const startDrain = () => { trace.push('draining'); drain ??= enterMaintenance(); };
    if (phase !== 'direct DNS') process.env.DIGEST_MEDIA_PROXY_URL = 'http://127.0.0.1:18168';
    t.mock.method(dns, 'lookup', async () => {
      trace.push('lookup');
      if (phase.endsWith('DNS')) startDrain();
      return addresses();
    });
    t.mock.method(https, 'request', () => { trace.push('HTTPS'); throw Error('unexpected request'); });
    t.mock.method(http, 'request', () => {
      trace.push('CONNECT');
      const req = Object.assign(new EventEmitter(), {
        setTimeout() {},
        end() {
          if (phase === 'retry') {
            startDrain();
            req.emit('error', Object.assign(Error('transport closed'), { code: 'ECONNRESET' }));
            return;
          }
          if (phase === 'tunnel') startDrain();
          req.emit('connect', { statusCode: 200 }, { destroy() { closed++; } }, Buffer.alloc(0));
        },
      });
      return req;
    });
    t.mock.method(tls, 'connect', () => {
      trace.push('TLS');
      const socket = Object.assign(new EventEmitter(), { setTimeout() {}, destroy() { closed++; socket.emit('close'); } });
      queueMicrotask(() => {
        if (phase === 'TLS') startDrain();
        socket.emit('secureConnect');
      });
      return socket;
    });
    try {
      await assert.rejects(prepare(), { code: 'ORBIT_MAINTENANCE' });
      await drain;
      assert.equal(maintenanceStatus().activeWriters, 0);
      assert.deepEqual(trace, phase.endsWith('DNS') ? ['lookup', 'draining']
        : phase === 'TLS' ? ['lookup', 'CONNECT', 'TLS', 'draining'] : ['lookup', 'CONNECT', 'draining']);
      assert.equal(closed, phase === 'tunnel' || phase === 'TLS' ? 1 : 0);
    } finally {
      delete process.env.DIGEST_MEDIA_PROXY_URL;
      if (drain) { await drain; await exitMaintenance(); }
    }
  });
}

test('a late DNS answer cannot start HTTPS after the caller aborts', async t => {
  const caller = new AbortController();
  let calls = 0;
  t.mock.method(dns, 'lookup', async () => { caller.abort(); return addresses(); });
  t.mock.method(https, 'request', () => { calls++; throw Error('unexpected request'); });
  await assert.rejects(fetchDigestImage('https://images.example.com/cover', { signal: caller.signal }));
  assert.equal(calls, 0);
});

test('an invalid status from the optional transport releases its response and rejects the request', async t => {
  let destroyed = 0, escaped = false;
  t.mock.method(https, 'request', (_url: unknown, _: unknown, callback: (response: unknown) => void) =>
    Object.assign(new EventEmitter(), {
      end() {
        queueMicrotask(() => {
          try { callback({ statusCode: 600, headers: {}, destroy() { destroyed++; } }); }
          catch { escaped = true; }
        });
      },
    }));
  const job = fetchDigestImage('https://93.184.216.34/fixture');
  let outcome = 'pending';
  job.then(() => { outcome = 'success'; }, error => { outcome = error.message; });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(escaped, false);
  assert.equal(destroyed, 1);
  assert.equal(outcome, 'MEDIA_RESPONSE_INVALID');
});

test('a media relay that finishes signing after a drain never starts the POST', async t => {
  let calls = 0;
  const origin = 'https://relay.example.com/fetch';
  process.env.DIGEST_MEDIA_RELAY_URL = origin;
  process.env.DIGEST_MEDIA_RELAY_SECRET = 'x'.repeat(48);
  let drain: Promise<void> | undefined;
  const sign = crypto.subtle.sign.bind(crypto.subtle);
  t.mock.method(crypto.subtle, 'sign', (...args: Parameters<typeof sign>) => {
    drain = enterMaintenance();
    return sign(...args);
  });
  t.mock.method(globalThis, 'fetch', async () => { calls++; throw Error('unexpected request'); });
  try {
    await assert.rejects(prepare(), { code: 'ORBIT_MAINTENANCE' });
    await drain;
    assert.equal(calls, 0);
  } finally {
    delete process.env.DIGEST_MEDIA_RELAY_URL;
    delete process.env.DIGEST_MEDIA_RELAY_SECRET;
    if (drain) { await drain; await exitMaintenance(); }
  }
});

for (const phase of ['close', 'request']) {
  test(`a proxy ${phase} failure ends the attempt and releases the socket`, async t => {
    const { proxiedDigestFetcher } = await import('./digest-v2-fetch.js');
    const fetcher = proxiedDigestFetcher('http://127.0.0.1:18168');
    let closed = 0;
    t.mock.method(http, 'request', () => {
      const req = Object.assign(new EventEmitter(), {
        setTimeout() {},
        end() { req.emit('connect', { statusCode: 200 }, { destroy() {} }, Buffer.alloc(0)); },
      });
      return req;
    });
    t.mock.method(tls, 'connect', () => {
      const socket = Object.assign(new EventEmitter(), {
        setTimeout() {}, destroy() { closed++; socket.emit('close'); },
      });
      queueMicrotask(() => phase === 'close' ? socket.destroy() : socket.emit('secureConnect'));
      return socket;
    });
    t.mock.method(https, 'request', () => { throw Error('request setup failed'); });
    let outcome = 'waiting';
    fetcher('https://93.184.216.34/fixture').then(() => { outcome = 'invalid'; }, e => { outcome = e.message; });
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(outcome, phase === 'close' ? 'MEDIA_PROXY_CONNECT_FAILED' : 'request setup failed');
    assert.equal(closed, 1);
  });
}

for (const response of ['101 Switching Protocols', '200 OK']) {
  test(`a native digest request handles ${response} without waiting for an extra abort`, async t => {
    let closes = 0;
    const upgrade = response.startsWith('101');
    const wire = `HTTP/1.1 ${response}\r\n` + (upgrade
      ? 'Connection: Upgrade\r\nUpgrade: example\r\n\r\n'
      : 'Connection: close\r\nContent-Length: 2\r\n\r\nok');
    const socket = new Duplex({
      read() {},
      write(_, __, done) {
        done();
        setImmediate(() => { socket.push(Buffer.from(wire)); socket.push(null); });
      },
    });
    socket.once('close', () => closes++);
    Object.assign(socket, { setNoDelay() {}, setKeepAlive() {}, setTimeout() {} });
    t.mock.method(https, 'request', (_: unknown, options: http.RequestOptions, callback: (response: http.IncomingMessage) => void) =>
      new http.ClientRequest({ host: 'images.example.com', signal: options.signal, createConnection: () => socket }, callback));
    let outcome = 'waiting';
    const job = fetchDigestImage('https://93.184.216.34/fixture')
      .then(r => r.text()).then(text => { outcome = text; }, e => { outcome = e.message; });
    for (let i = 0; i < 6; i++) await new Promise<void>(resolve => setImmediate(resolve));
    try {
      assert.equal(outcome, upgrade ? 'MEDIA_RESPONSE_INVALID' : 'ok');
      assert.equal(closes, 1);
      await job;
    } finally { socket.destroy(); }
  });
}

test('CONNECT closing before a tunnel cannot retain the media request', async t => {
  const { proxiedDigestFetcher } = await import('./digest-v2-fetch.js');
  t.mock.method(http, 'request', () => {
    const req = Object.assign(new EventEmitter(), {
      setTimeout() {}, end() { queueMicrotask(() => req.emit('close')); },
    });
    return req;
  });
  let outcome = 'waiting';
  const fetcher = proxiedDigestFetcher('http://127.0.0.1:18168');
  fetcher('https://93.184.216.34/fixture').then(() => { outcome = 'unexpected'; }, e => { outcome = e.message; });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(outcome, 'MEDIA_PROXY_CONNECT_FAILED');
});
