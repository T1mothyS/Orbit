import assert from 'node:assert/strict';
import { once } from 'node:events';
import { Socket } from 'node:net';
import { checkLocation } from './sandbox.mjs';

assert.ok(process.send && process.argv.length === 2, 'Isolated worker only');
const directory = process.env.DATA_DIR;
const root = checkLocation(directory);
const [{ task, payload }] = await once(process, 'message');
const reply = value => new Promise((resolve, reject) => {
  process.send(value, error => error ? reject(error) : resolve());
});

// No provider, SMTP, IMAP, FCM or other external traffic in a storage experiment.
const connect = Socket.prototype.connect;
Socket.prototype.connect = function (...args) {
  const item = Array.isArray(args[0]) ? args[0][0] : args[0];
  assert.equal(typeof item === 'object' ? item.host : args[1], '127.0.0.1', 'blocked non-loopback connection');
  return connect.apply(this, args);
};

if (task === 'crash' && payload.move) {
  const { crashMigration } = await import('./move-fault.mjs');
  crashMigration(directory, payload);
} else if (task.startsWith('archive-')) {
  assert.ok(!payload.engine, 'archive work requires the legacy API');
  process.env.MAINTENANCE_MODE = 'true';
  const { archive } = await import('./archives.mjs');
  const result = await archive({ directory, root, task, payload });
  await reply(result);
  process.disconnect();
} else {
  await serve();
}

async function serve() {
  const start = performance.now();
  const native = payload.engine && payload.engine !== 'legacy' ? await import('./native.mjs') : undefined;
  native?.install(directory, payload.engine);
  const api = await import('../../server/application.ts');
  const { setOrbitWorker } = await import('../../server/orbit-queue.ts');
  const { setEmailTransportForTests } = await import('../../server/email-service.ts');
  let unexpectedWork = 0;
  setEmailTransportForTests({ async sendMail() { unexpectedWork++; throw new Error('unexpected email'); } });
  setOrbitWorker(async () => { unexpectedWork++; throw new Error('unexpected worker execution'); });
  await api.initializeServer();
  const listener = api.app.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const coldMs = performance.now() - start;
  const base = 'http://127.0.0.1:' + listener.address().port;
  const maintenance = await import('../../server/runtime/maintenance.ts');
  try {
    const execute = task.startsWith('load-') ? (await import('./load-service.mjs')).load
      : task.startsWith('volume-') ? (await import('./volume-scenario.mjs')).volumeScenario
      : ['seed', 'write', 'verify', 'resume'].includes(task)
        ? (await import('./scenario.mjs')).execute
        : (await import('./failure-scenarios.mjs')).failureScenario;
    const result = await execute({ api, task, payload, native, directory, root, base, maintenance, listener });
    assert.equal(unexpectedWork, 0, 'no accepted queue request should be retried on boot');
    const storage = (task === 'unknown' || task === 'volume-attempt') && result.blocked ? { blocked: true } : native?.inspect();
    await reply({ ...result, coldMs, storage });
  } finally {
    listener.closeAllConnections();
    await new Promise(resolve => listener.close(resolve));
    native?.shutdown();
    maintenance.releaseRuntimeDirectory();
    process.disconnect();
  }
}
