import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

const root = process.env.DATA_DIR;
if (!root || !fs.existsSync(path.join(root, 'operations', 'synthetic-lock-fixture'))) throw new Error('Synthetic DATA_DIR required');
const { ownRuntimeDirectory } = await import('./runtime/maintenance.js');
ownRuntimeDirectory();
const app = await import('./application.js');
const { startRuntime } = await import('./runtime/bootstrap.js');
const runtime = await startRuntime({ ...app, managedStorage: true });
const server = await runtime.start();
let token: string | undefined;
if (process.env.ORBIT_MAINTENANCE_TEST_ADMIN === '1') {
  const db = await import('./db.js');
  const now = new Date().toISOString();
  const admin = db.getUserById('restore-operator') ?? db.createUser({
    id: 'restore-operator', email: 'restore@example.invalid', password_hash: 'synthetic',
    role: 'admin', disabled: 0, created_at: now, updated_at: now,
  });
  token = app.signUserToken(admin);
}
process.on('message', (message: unknown) => {
  if (message === 'stop') void runtime.stop().then(() => process.disconnect?.());
});
process.channel?.unref();
process.send?.({ port: (server.address() as AddressInfo).port, token });
