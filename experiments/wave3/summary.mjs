// Pipe benchmark stdout here. Refuse partial, mixed or duplicated trials.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const results = readFileSync(0, 'utf8').split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line));
assert.equal(results.length, 45);
const quantile = (values, q) => {
  assert.ok(values.length && values.every(x => Number.isFinite(x) && x >= 0));
  return values.sort((a, b) => a - b)[Math.ceil(values.length * q) - 1];
};
const unique = values => {
  assert.equal(new Set(values).size, 1);
  return values[0];
};
console.log(unique(results.map(r => [r.node, r.platform, r.arch].join(' '))));
console.log('rows variant driver sqlite read-p95-us write-p50-ms write-p95-ms write-p99-ms open-ms mixed-ms close-ms peak-MiB');
for (const rows of [1000, 10000, 100000]) {
  for (const variant of ['sqljs-4', 'builtin-4', 'builtin-1', 'better-4', 'better-1']) {
    const runs = results.filter(r => r.rows === rows && r.variant === variant);
    assert.deepEqual(runs.map(r => r.round), [1, 2, 3]);
    for (const r of runs) {
      assert.equal(r.reads.length, 4000);
      assert.equal(r.writes.length, 100);
    }
    const writes = runs.flatMap(r => r.writes);
    const metrics = [quantile(runs.flatMap(r => r.reads), 0.95) * 1000,
      ...[0.5, 0.95, 0.99].map(q => quantile(writes, q)),
      ...['openMs', 'workloadMs', 'closeMs', 'peakMiB'].map(k => quantile(runs.map(r => r[k]), 0.5))];
    console.log(rows, variant, unique(runs.map(r => r.driver)), unique(runs.map(r => r.sqlite)),
      ...metrics.map(x => x.toFixed(3)));
  }
}
