export const owner = n => n % 2 ? 'beta' : 'alpha';
export const note = n => 'probe-' + String(n).padStart(6, '0');
export const content = n => (n < 2 ? 'orbitneedle ' : '合成记事'.repeat(10)) + owner(n) + ' ' + n;
export const changed = n => 'updated ' + owner(n) + ' 🌱 ' + n;
// The parent, service and HTTP client use the same host monotonic clock.
export const now = () => Number(process.hrtime.bigint()) / 1e6;
export const phases = { warmup: 8, solo: 80, mixed: 80 };
export const smokePhases = { warmup: 2, solo: 4, mixed: 4 };
export const writes = counts => counts.warmup + counts.solo + counts.mixed;
