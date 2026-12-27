import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { createAiHotReader } from './digest-v2-sources.js';
import { findDigestPhotos } from './digest-v2-photos.js';
import { discoverPhotoSource } from './digest-v2-photo-sources.js';

function watch<T>(job: Promise<T>) {
  let state = 'waiting';
  job.then(() => { state = 'complete'; }, error => { state = error.message; });
  return () => state;
}
const path = '/api/v1/hot-topics';
const jsonHeaders = { 'content-type': 'application/json' };
const stall = () => new Promise<void>(() => {});

test('AIHot shares its header deadline with the body and drops a timed-out flight before a fresh read', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let finish!: (response: Response) => void, cancelled = 0, calls = 0, signal!: AbortSignal;
  const reader = createAiHotReader({ fetch: async (_, init) => {
    if (++calls > 1) return Response.json({ fresh: true });
    signal = init!.signal!;
    return new Promise(resolve => { finish = resolve; });
  } });
  const body = new ReadableStream({ cancel() { cancelled++; return stall(); } });
  const first = watch(reader.read(path)), second = watch(reader.read(path));
  t.mock.timers.tick(9_000);
  finish(new Response(body, { headers: jsonHeaders })); await nextTurn();
  t.mock.timers.tick(999); await nextTurn();
  assert.equal(body.locked, true);
  assert.equal(first(), 'waiting');
  t.mock.timers.tick(1); await nextTurn();
  assert.deepEqual([first(), second()], ['AIHOT_TIMEOUT', 'AIHOT_TIMEOUT']);
  assert(signal.aborted);
  assert.equal(cancelled, 1);
  assert.equal(body.locked, false);
  assert.deepEqual(await reader.read(path), { fresh: true });
  assert.equal(calls, 2);
});

test('an unresolved cancel cannot suppress an allowed AIHot retry or mask a bad content type', async () => {
  let calls = 0, cancelled = 0;
  const waits: number[] = [];
  const reader = createAiHotReader({
    sleep: async ms => { waits.push(ms); },
    fetch: async () => {
      if (++calls === 2) return Response.json({ fresh: true });
      return new Response(new ReadableStream({ cancel() { cancelled++; return stall(); } }),
        { status: calls === 1 ? 429 : 200, headers: { 'retry-after': '1', 'content-type': 'text/html' } });
    },
  });
  const attempt = watch(reader.read(path)); await nextTurn();
  assert.equal(attempt(), 'complete');
  assert.deepEqual(waits, [1000]);
  const invalid = watch(reader.read('/api/v1/dailies/latest')); await nextTurn();
  assert.equal(invalid(), 'AIHOT_RESPONSE_INVALID');
  assert.deepEqual([calls, cancelled], [3, 2]);
});

test('late AIHot headers cannot overwrite a newer cached result, including delayed timer callbacks', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 0, calls = 0, discarded = 0, finish!: (r: Response) => void;
  t.mock.method(performance, 'now', () => now);
  const late = () => new Response(new ReadableStream({ cancel() { discarded++; } }), { headers: jsonHeaders });
  const reader = createAiHotReader({ fetch: async () => {
    if (++calls === 1) return new Promise(resolve => { finish = resolve; });
    if (calls === 2) { now += 10_000; return late(); }
    return Response.json({ current: true });
  } });
  const first = watch(reader.read(path));
  t.mock.timers.tick(10_000); await nextTurn();
  assert.equal(first(), 'AIHOT_TIMEOUT');
  const second = watch(reader.read(path)); await nextTurn();
  assert.equal(second(), 'AIHOT_TIMEOUT');
  assert.deepEqual(await reader.read(path), { current: true });
  finish(late()); await nextTurn();
  assert.equal(discarded, 2);
  assert.deepEqual(await reader.read(path), { current: true });
  assert.equal(calls, 3);
});

test('Commons and discovery metadata deadlines release stalled streams without promoting results', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let cancelled = 0;
  const signals: AbortSignal[] = [];
  const streams: ReadableStream[] = [];
  const fetcher: typeof fetch = async (_, init) => {
    signals.push(init!.signal!);
    const body = new ReadableStream({ cancel() { cancelled++; return stall(); } });
    streams.push(body);
    return new Response(body, { headers: jsonHeaders });
  };
  const job = findDigestPhotos([{ storyId: 'fixture', query: 'article', providers: ['commons', 'openverse'] }], fetcher);
  const state = watch(job); await nextTurn();
  t.mock.timers.tick(12_000); await nextTurn();
  assert.equal(state(), 'waiting');
  assert.equal(cancelled, 1);
  t.mock.timers.tick(3_000); await nextTurn();
  assert.equal(state(), 'complete');
  assert.equal(cancelled, 2);
  assert(signals.every(signal => signal.aborted));
  assert(streams.every(stream => !stream.locked));
  const [{ sources, status, candidates }] = (await job).results;
  assert.equal(status, 'failed');
  assert.equal(candidates.length, 0);
  assert.equal(sources.length, 2);
  assert(sources.every(source => source.status === 'failed'));
});

test('the 45 second search deadline includes later stories and prevents new requests', async t => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const signals: AbortSignal[] = [];
  const requests = Array.from({ length: 8 }, (_, i) => ({ storyId: 'story' + i, query: 'archive', providers: ['commons'] }));
  const { results } = await findDigestPhotos(requests, async (_, init) => {
    signals.push(init!.signal!);
    now += 45_001;
    return Response.json({ batchcomplete: true });
  });
  assert.equal(signals.length, 1);
  assert(signals[0].aborted);
  assert.deepEqual(results.map(r => r.storyId), requests.map(r => r.storyId));
  assert(results.every(r => r.status === 'failed' && r.failure === 'PHOTO_METADATA_FAILED'));
});

test('a stalled discovery can retry a header timeout once without trusting late data', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const signals: AbortSignal[] = [];
  const job = discoverPhotoSource('openverse', 'fixture', async (_, init) => {
    signals.push(init!.signal!);
    return new Promise(() => {});
  });
  const state = watch(job);
  t.mock.timers.tick(12_000); await nextTurn();
  assert.equal(signals.length, 2);
  t.mock.timers.tick(12_000); await nextTurn();
  assert.equal(state(), 'complete');
  assert(signals.every(signal => signal.aborted));
  assert.equal((await job).source.status, 'failed');
  assert.equal(signals.length, 2);
});

test('AIHot discards an overdue 304 without extending the cached entry', async t => {
  let now = 1, calls = 0;
  const sent: Array<string | null> = [];
  t.mock.method(performance, 'now', () => now);
  const reader = createAiHotReader({ now: () => now, fetch: async (_, init) => {
    sent.push(new Headers(init?.headers).get('If-None-Match'));
    if (++calls === 2) { now += 10_001; return new Response(null, { status: 304 }); }
    return Response.json({ calls }, { headers: { etag: '"fixture"', 'cache-control': 'max-age=1' } });
  } });
  assert.deepEqual(await reader.read(path), { calls: 1 });
  now += 1001;
  await assert.rejects(reader.read(path), /AIHOT_TIMEOUT/);
  assert.deepEqual(await reader.read(path), { calls: 3 });
  assert.deepEqual(sent, [null, '"fixture"', '"fixture"']);
});

test('AIHot checks declared and streamed bytes and still accepts the exact encoded limit', async () => {
  const data = Buffer.from(JSON.stringify('码'.repeat(170_666)));
  assert.equal(data.length, 512_000);
  for (const kind of ['declared', 'streamed', 'exact']) {
    let cancelled = 0, step = 0;
    const stream = new ReadableStream({
      pull(c) {
        if (++step === 1) c.enqueue(data.subarray(0, 2));
        else if (step <= 66) c.enqueue(Buffer.alloc(0));
        else if (step === 67) c.enqueue(data.subarray(2));
        else if (kind === 'exact') c.close();
        else c.enqueue(Buffer.alloc(1));
      },
      cancel() { cancelled++; return stall(); },
    }, { highWaterMark: 0 });
    const headers = { ...jsonHeaders, 'content-length': kind === 'declared' ? '512001' : '512000' };
    const reader = createAiHotReader({ fetch: async () => new Response(stream, { headers }) });
    if (kind === 'exact') assert.equal(await reader.read(path), '码'.repeat(170_666));
    else await assert.rejects(reader.read(path), /AIHOT_BODY_LIMIT/);
    assert.equal(stream.locked, false);
    assert.equal(cancelled, kind === 'exact' ? 0 : 1);
    if (kind === 'declared') assert.equal(step, 0);
  }
});

test('photo discovery observes the remaining batch time in the middle of a request', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const signals: AbortSignal[] = [];
  const job = findDigestPhotos([{ storyId: 'first', query: 'article', pageUrls: [
    'https://example.com/1', 'https://example.com/2', 'https://example.com/3',
  ], providers: ['openverse', 'commons'] }, { storyId: 'other', query: 'article', providers: ['bing'] },
  { storyId: 'next', query: 'article', providers: ['commons'] }], async (url, init) => {
    signals.push(init!.signal!);
    const host = new URL(String(url)).hostname;
    if (host === 'example.com') {
      now += 11_999;
      return new Response('<html/>', { headers: { 'content-type': 'text/html' } });
    }
    if (host.includes('bing.')) return new Response('<html/>', { headers: { 'content-type': 'text/html' } });
    return new Promise(() => {});
  });
  const state = watch(job);
  await nextTurn();
  assert.equal(now, 35_997);
  assert.equal(signals.length, 6);
  t.mock.timers.tick(9002); now += 9002; await nextTurn();
  assert.equal(state(), 'waiting');
  now++; t.mock.timers.tick(1); await nextTurn();
  assert.equal(state(), 'complete');
  const { results } = await job;
  assert.equal(results.length, 3);
  assert.equal(results[2].failure, 'PHOTO_METADATA_FAILED');
  assert.equal(signals.length, 6);
  assert.equal(signals.filter(s => s.aborted).length, 2);
});
