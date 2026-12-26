// Optional loopback diagnostics. Keep request objects, credentials and URLs out of the trace.
import { AsyncLocalStorage } from 'node:async_hooks';
import assert from 'node:assert/strict';
import { channel } from 'node:diagnostics_channel';
import { note, now } from './load-shape.mjs';

const header = 'x-orbit-trial';
const active = new AsyncLocalStorage();

export function clientTimeline() {
  let sequence = 0;
  const pending = new WeakMap();
  const create = channel('undici:request:create');
  const send = channel('undici:client:sendHeaders');
  function created({ request }) {
    const record = active.getStore();
    if (record) pending.set(request, record);
  }
  function dispatched({ request }) {
    const record = pending.get(request);
    if (!record) return;
    // Never silently substitute a second send for a first one.
    record.sendAt = record.sendAt === undefined ? now() : null;
  }
  create.subscribe(created);
  send.subscribe(dispatched);
  return {
    async fetch(record, url, options) {
      record.seq = ++sequence;
      options.headers[header] = String(record.seq);
      const response = await active.run(record, () => fetch(url, options));
      record.headersAt = now();
      assert.ok(record.sendAt, 'missing or multiple transport dispatches');
      return response;
    },
    stop() {
      create.unsubscribe(created);
      send.unsubscribe(dispatched);
    },
  };
}

// A group of six requests need not arrive or complete in order. Attach writes
// to the request's async context, never to the nearest overlapping interval.
export function serverTimeline(listener, schedules) {
  const [handle] = listener.listeners('request');
  assert.equal(listener.listenerCount('request'), 1);
  const records = [];
  const expected = new Map(Object.entries(schedules).map(([id, key]) => ['/api/schedules/' + key, id]));
  function timed(request, response) {
    const receivedAt = now();
    const seq = Number(request.headers[header]);
    assert.ok(Number.isSafeInteger(seq) && seq > 0);
    const target = expected.get(request.url) ??
      (request.url === '/api/search?q=orbitneedle&scope=note' ? 'search' : null);
    const entry = { seq, receivedAt, method: request.method, target };
    if (!target) {
      const n = Number(/^\/api\/note-items\/probe-(\d+)$/.exec(request.url)?.[1]);
      assert.ok(Number.isSafeInteger(n) && request.url === '/api/note-items/' + note(n));
      entry.target = n;
    }
    records.push(entry);
    const writeHead = response.writeHead;
    response.writeHead = function (...args) {
      entry.replyAt = now();
      assert.equal(this, response);
      response.writeHead = writeHead;
      return writeHead.apply(this, args);
    };
    response.once('finish', () => {
      entry.finishedAt = now();
      entry.status = response.statusCode;
    });
    return active.run(seq, () => handle.call(this, request, response));
  }
  listener.off('request', handle).on('request', timed);
  return {
    records,
    write() {
      const seq = active.getStore();
      assert.ok(Number.isSafeInteger(seq), 'unattributed storage work');
      return seq;
    },
    stop() { listener.off('request', timed).on('request', handle); },
  };
}
