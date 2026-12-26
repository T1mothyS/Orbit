// HTTP client in another process. The server's synchronous work must count as client wait.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { owner, note, content, changed, now, writes } from './load-shape.mjs';

assert.ok(process.send && process.env.NODE_ENV === 'test');
const [{ base, auth, schedules, counts, timeline }] = await once(process, 'message');
const trace = timeline ? (await import('./load-timeline.mjs')).clientTimeline() : undefined;
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/);
const requests = [], edits = [], system = [], batches = [];
let phase = 'warmup', next = 2;

function sample() {
  if (process.platform !== 'linux') return;
  const read = file => readFileSync('/proc/' + file, 'utf8');
  const status = read(process.ppid + '/status');
  system.push({
    at: now(), cpuTicks: read('stat').split('\n')[0].trim().split(/\s+/).slice(1, 9).map(Number),
    psiUs: read('pressure/io').trim().split('\n').map(line => Number(line.split('total=')[1])),
    rssKiB: Number(/^VmRSS:\s+(\d+)/m.exec(status)[1]),
    writeBytes: Number(/^write_bytes:\s+(\d+)/m.exec(read(process.ppid + '/io'))[1]),
  });
}
const monitor = setInterval(sample, 50);
const checkpoint = async name => {
  const done = once(process, 'message');
  process.send({ phase: name });
  assert.equal((await done)[0], name);
};

async function request(kind, n, path, body, validate, expected = 200, id = owner(n), method = body ? 'PATCH' : 'GET') {
  const record = { phase, kind, n, id, at: now() };
  const url = base + '/api/' + path;
  const options = {
    headers: { Authorization: 'Bearer ' + auth[id], 'Content-Type': 'application/json' },
    method, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(120000), redirect: 'error',
  };
  const res = trace ? await trace.fetch(record, url, options) : await fetch(url, options);
  const result = await res.json();
  record.ms = now() - record.at;
  record.status = res.status;
  requests.push(record);
  assert.equal(res.status, expected, [kind, n, expected, res.status].join(' '));
  validate(result);
}

const shortRead = n => request('short', n, 'schedules/' + schedules[owner(n)], null, ({ schedule }) => {
  assert.equal(schedule.id, schedules[owner(n)]);
  assert.equal(schedule.title, owner(n) === 'alpha' ? 'Original' : 'Other owner');
});
const scan = n => request('scan', n, 'search?q=orbitneedle&scope=note', null, ({ results }) => {
  assert.deepEqual(results.map(r => [r.id, r.type]), [[note(n % 2), 'note']]);
});
const edit = n => request('write', n, 'note-items/' + note(n),
  { expectedRevision: 0, expectedContent: content(n), content: changed(n) }, ({ item }) => {
    assert.equal(item.id, note(n));
    assert.equal(item.contentRevision, 1);
    assert.equal(item.content, changed(n));
    assert.ok(Number.isFinite(Date.parse(item.updatedAt)));
    edits.push({ id: item.id, user: owner(n), original: content(n), content: item.content, updated: item.updatedAt });
  });

try {
  sample();
  for (let i = 0; i < counts.warmup; ++i) {
    const n = next++;
    await shortRead(n);
    await scan(n);
    await edit(n);
  }
  phase = 'solo';
  await checkpoint('warm');
  for (let i = 0; i < counts.solo; ++i) {
    const n = next++;
    await edit(n);
    await shortRead(n);
    await scan(n);
  }
  phase = 'mixed';
  await checkpoint('hold');
  // Two different owners write concurrently. Two short and two scanning reads contend.
  for (let i = 0; i < counts.mixed; i += 2) {
    const a = next++, b = next++;
    const group = [() => edit(a), () => shortRead(b), () => scan(a), () => edit(b), () => scan(b), () => shortRead(a)];
    const shift = (i / 2) % group.length;
    // map dispatches all six in one synchronous turn. No fetch continuation
    // can record a response until that turn yields, even on a loopback hit.
    const at = now();
    const pending = [...group.slice(shift), ...group.slice(0, shift)].map(start => start());
    const launched = now();
    await Promise.all(pending);
    batches.push({ at, launched, first: a, last: b, ms: now() - at });
  }
  await checkpoint('release');
  phase = 'negative';
  for (const n of [2, 3]) {
    const path = 'note-items/' + note(n);
    const other = owner(n + 1);
    await request('stale', n, path, { expectedRevision: 0, content: 'stale' }, () => {}, 409);
    await request('cross-write', n, path, { content: 'cross' }, () => {}, 404, other);
    await request('cross-delete', n, path, null, () => {}, 404, other, 'DELETE');
    await request('cross-read', n, 'schedules/' + schedules[owner(n)], null, () => {}, 403, other);
  }
  sample();
  assert.equal(edits.length, writes(counts));
  assert.equal(new Set(edits.map(row => row.id)).size, edits.length);
  await new Promise((resolve, reject) => {
    process.send({ requests, edits, system, batches }, error => error ? reject(error) : resolve());
  });
} finally {
  trace?.stop();
  clearInterval(monitor);
  process.disconnect();
}
