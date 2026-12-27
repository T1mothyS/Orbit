import test from 'node:test';
import assert from 'node:assert/strict';
import { homeCommandLine, homeMenuItems, homeToken, parseHomeCommandLine, withoutHomeToken } from '../src/features/home/home-commands.js';
import { parseChatContextScopes } from '../src/utils/chat-context.js';

test('only a command or reference at the caret and after whitespace activates the Home menu', () => {
  for (const value of ['https://example.invalid/review', '/path/to/item', 'person@example.invalid', '看@日程', '报表/日报']) {
    assert.equal(homeToken(value, value.length), null, value);
  }
  assert.equal(homeToken('/sched', 6)?.query, 'sched');
  assert.equal(homeToken('继续\n@日程', 6)?.kind, '@');
  const string = '请整理 @知书 这周内容';
  const token = homeToken(string, 6);
  assert.equal(token?.query, '知');
  assert.equal(withoutHomeToken(string, token), '请整理  这周内容');
});

test('Chinese and English search, context uniqueness, and role restrictions share one list', () => {
  assert.deepEqual(homeMenuItems('/', '日程', false, []).map(item => item.id), ['schedule']);
  assert.deepEqual(homeMenuItems('/', 'CALENDAR', false, []).map(item => item.id), ['schedule']);
  assert.deepEqual(homeMenuItems('@', '知识', false, []).map(item => item.id), ['library']);
  assert.deepEqual(homeMenuItems('@', 'knowledge', false, ['library']), []);
  assert.equal(homeMenuItems('all', '', false, []).length, 19);
  assert.equal(homeMenuItems('all', '', true, []).length, 20);
  assert.deepEqual(homeMenuItems('/', 'research', true, []), []);
  assert.deepEqual(homeMenuItems('all', '研究观点', false, []), []);
  assert.deepEqual(homeMenuItems('/', 'admin', false, []), []);
  assert.equal(homeMenuItems('/', 'admin', true, [])[0].id, 'admin');
  assert.deepEqual(parseChatContextScopes(['note', 'library', 'note']), ['library', 'note']);
  assert.throws(() => parseChatContextScopes(['not-a-scope']));
});

test('Home note is a quick capture at the beginning and a read-only reference inside a question', () => {
  const item = homeMenuItems('@', '记事', false, [])[0];
  const prefix = homeCommandLine('@记', item, homeToken('@记', 2));
  assert.equal(prefix.text, '@记事 ');
  const question = '帮我看看 @记 今天写了什么';
  const selected = homeCommandLine(question, item, homeToken(question, 7));
  assert.equal(selected.text, '帮我看看 @记事 今天写了什么');
  assert.equal(parseHomeCommandLine(selected.text, false).command, undefined);
  assert.deepEqual(parseHomeCommandLine(selected.text, false).scopes, ['note']);
  assert.equal(parseHomeCommandLine(selected.text, false).text.replace(/\s+/g, ' '), '帮我看看 今天写了什么');
  for (const line of ['/unknown', '/no-such-command', '/不存在']) {
    assert.equal(parseHomeCommandLine(line, false).unknown, true);
  }
});
