// A schema-only inventory built from the application initializers. Never open a caller's data.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createTemporaryFixture } from '../../scripts/temporary-fixture.ts';
import { quote, schema, seed, stores, validate } from './fixture.mjs';

assert.equal(process.argv.length, 2, 'Synthetic catalog only. No paths or arguments accepted.');
const root = createTemporaryFixture('orbit-wave3-catalog-');
process.env.NODE_ENV = 'test';
process.env.DATA_DIR = root;
const file = store => join(root, store + '.db');
const names = new Set();
await seed(file);
for (const store of stores) {
  const db = new DatabaseSync(file(store), { readOnly: true });
  try {
    validate(db);
    const objects = schema(db, 'main');
    const list = type => objects.filter(o => o.type === type).map(o => o.name);
    const tables = list('table');
    const foreignKeys = {};
    for (const obj of objects) {
      const key = obj.name.toLowerCase();
      assert.ok(!names.has(key), 'schema collision: ' + key);
      names.add(key);
    }
    for (const table of tables) {
      const keys = db.prepare(`PRAGMA foreign_key_list(${quote(table)})`).all();
      if (keys.length) foreignKeys[table] = keys.map(k => [k.id, k.seq, k.from, k.table, k.to, k.on_update, k.on_delete]);
    }
    const fingerprint = createHash('sha256').update(JSON.stringify(objects)).digest('hex');
    console.log(JSON.stringify({ store, fingerprint, tables, indexes: list('index'), triggers: list('trigger'), foreignKeys }));
  } finally { db.close(); }
}
