import assert from 'node:assert/strict';
import { quote } from './fixture.mjs';

// Both single-column foreign keys can be valid while referencing different accounts.
const relationships = ['library_entry_versions', 'library_comments'];
export function checkLibraryOwners(db) {
  for (const name of relationships) {
    const conflict = db.prepare(`SELECT 1 FROM ` + name + ` c JOIN library_entries p
      ON c.entry_id=p.id WHERE c.user_id IS NOT p.user_id LIMIT 1`).get();
    assert.equal(conflict, undefined, 'conflicting library owner: ' + name);
  }
}

// Fail a previously implicit cascade rather than delete unreviewed historical rows.
// These guards are temporary and intentionally make no persistent schema change.
export function protectLegacyRows(db) {
  checkLibraryOwners(db);
  db.exec('PRAGMA recursive_triggers=ON');
  assert.equal(db.prepare('PRAGMA recursive_triggers').get().recursive_triggers, 1);
  let count = 0;
  for (const { name } of db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all()) {
    const table = quote(name);
    for (const fk of db.prepare('PRAGMA foreign_key_list(' + table + ')').all()) {
      if (fk.on_delete !== 'CASCADE') continue;
      assert.equal(fk.seq, 0);
      db.exec(`CREATE TEMP TRIGGER guard_delete_` + ++count + ` BEFORE DELETE ON main.` + quote(fk.table) + `
        WHEN EXISTS (SELECT 1 FROM ` + table + ` WHERE ` + quote(fk.from) + ' = OLD.' + quote(fk.to) + `)
        BEGIN SELECT RAISE(ABORT,'unreviewed legacy cascade'); END`);
    }
  }
  assert.equal(count, 25);
  for (const name of relationships) {
    for (const action of ['INSERT', 'UPDATE']) {
      db.exec(`CREATE TEMP TRIGGER guard_` + name + '_' + action + ' BEFORE ' + action + ' ON main.' + name + `
        WHEN EXISTS(SELECT 1 FROM library_entries WHERE id=NEW.entry_id AND user_id IS NOT NEW.user_id)
        BEGIN SELECT RAISE(ABORT,'conflicting library owner'); END`);
    }
    db.exec(`CREATE TEMP TRIGGER guard_parent_` + name + ` BEFORE UPDATE OF user_id ON main.library_entries
      WHEN EXISTS(SELECT 1 FROM ` + name + ` WHERE entry_id=OLD.id AND user_id IS NOT NEW.user_id)
      BEGIN SELECT RAISE(ABORT,'conflicting library owner'); END`);
  }
  // This is a single, deliberately seeded historical exception. No data cleanup.
  for (const action of ['UPDATE', 'DELETE']) {
    db.exec(`CREATE TEMP TRIGGER guard_orphan_` + action + ' BEFORE ' + action + ` ON main.daily_report_media_assets
      WHEN OLD.rowid=4141 AND OLD.id='historical' BEGIN SELECT RAISE(ABORT,'reserved historical row'); END`);
  }
  for (const action of ['INSERT', 'UPDATE OF id']) {
    db.exec(`CREATE TEMP TRIGGER guard_parent_` + action.split(' ')[0] + ' BEFORE ' + action + ` ON main.daily_report_media_batches
      WHEN NEW.id='not-present' AND EXISTS(SELECT 1 FROM daily_report_media_assets WHERE rowid=4141 AND id='historical')
      BEGIN SELECT RAISE(ABORT,'reserved historical parent'); END`);
  }
}
