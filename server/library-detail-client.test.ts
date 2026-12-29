import assert from 'node:assert/strict';
import test from 'node:test';
import { readLibraryDetail } from '../src/components/library/readLibraryDetail.js';

const createdAt = '2026-12-08T12:45:00Z';
const entry = {
  id: 'local book', kind: 'article', type: 'knowledge', status: 'active', title: '读本', summary: '目录',
  html: '<p>readable</p>', tags: [], contentHash: 'current', sourceType: 'manual', createdAt, updatedAt: createdAt,
  sourceRef: null, sourceId: null, slug: null, sourceUrl: null, relations: [], metadata: {}, publishedAt: null, archivedAt: null,
};
const comment = { id: 'note', entryId: entry.id, createdAt, content: 'reply' };
const version = { ...comment, id: 'snapshot', contentHash: 'initial' };
const detail = { success: true, entry, comments: [comment], versions: [version], relations: { items: [] } };
const read = (data: unknown, status = 200) => readLibraryDetail(async () => Response.json(data, { status }), entry.id);

test('library detail binds the requested article, preserving server-rendered content and child keys', async () => {
  const result = await readLibraryDetail(async (path, init) => {
    assert.equal(path, '/api/library/local%20book');
    assert.equal(init.method, 'GET');
    assert.equal(init.cache, 'no-store');
    return Response.json(detail);
  }, entry.id);
  assert.equal(result.entry.id, entry.id);
  assert.equal(result.entry.html, entry.html);
  assert.equal(result.versions[0].contentHash, version.contentHash);
  assert.equal(result.comments[0].id, comment.id);
  const projected = { ...entry, sourceId: undefined, sourceRef: undefined, slug: undefined, sourceUrl: undefined,
    archivedAt: undefined, publishedAt: undefined, relations: undefined };
  assert.equal((await read({ ...detail, entry: projected })).entry.id, entry.id);
});

test('a partial result, different article or unmatched owner cannot confirm a library read', async () => {
  for (const status of [202, 206]) await assert.rejects(read(detail, status), /知识详情/);
  for (const change of [{ success: false }, { entry: { ...entry, id: 'different' } }, { comments: [null] },
    { versions: [{ ...version, entryId: 'another' }] }, { comments: [{ ...comment, entryId: 'another' }] },
    { comments: [comment, comment] }, { versions: [{ ...version, contentHash: [] }] },
    { entry: { ...entry, tags: [null] } }, { entry: { ...entry, html: null } }, { relations: { items: [{}] } }]) {
    await assert.rejects(read({ ...detail, ...change }), /知识详情/);
  }
  await assert.rejects(read({ error: { code: 'NOT_FOUND', message: '知识不存在或无权访问' } }, 404), /知识不存在或无权访问/);
});

test('the original compact response can omit labels and parent keys but cannot change a supplied parent', async () => {
  const legacy = { entry: { id: entry.id, title: '旧文', html: entry.html, contentHash: 'first', tags: [], createdAt, updatedAt: createdAt },
    comments: [{ id: 'old', content: 'earlier', createdAt }], versions: [] };
  assert.equal((await read(legacy)).entry.kind, undefined);
  await assert.rejects(read({ ...legacy, comments: [{ ...comment, entryId: 'other' }] }), /知识详情/);
  const classified = { entry, comments: [comment], versions: [version] };
  assert.equal((await read(classified)).entry.kind, 'article');
  await assert.rejects(read({ ...classified, comments: legacy.comments }), /知识详情/);
  await assert.rejects(read({ ...classified, versions: [{ ...version, entryId: undefined }] }), /知识详情/);
});

test('experience detail and version metadata are checked before supplying the reader', async () => {
  const experience = {
    time: { description: '那一年' }, places: [], lessons: [], audienceNotes: [], impression: '晴天', repeatIntent: 'unknown',
  };
  const travel = { ...entry, type: 'experience', sourceType: 'orbit_experience', metadata: { experience } };
  const input = { ...detail, entry: travel, versions: [{ ...version, metadata: { experience } }] };
  assert.equal((await read(input)).entry.sourceType, 'orbit_experience');
  // Older versions may contain Markdown only. Present structured fields must still be readable.
  assert.equal((await read({ ...input, versions: [version] })).versions[0].id, version.id);
  for (const change of [{ kind: 'fragment' }, { type: 'knowledge' }, { metadata: {} }]) {
    await assert.rejects(read({ ...input, entry: { ...travel, ...change } }), /知识详情/);
  }
  await assert.rejects(read({ ...input, versions: [{ ...version, metadata: { experience: { ...experience, places: null } } }] }), /知识详情/);
  await assert.rejects(read({ ...input, entry: { ...travel, metadata: { experience: { ...experience, imageIds: 'bad' } } } }), /知识详情/);
});

test('empty reading or child content cannot confirm a read, but a recognized import header remains accessible', async () => {
  const header = '\uFEFF---\r\nsourceId: local-example\r\ntitle: 旧导入\r\n---\r\n';
  assert.equal((await read({ ...detail, entry: { ...entry, content: header, html: '' } })).entry.id, entry.id);
  for (const change of [{ html: ' ' }, { html: '', content: '正文' }, { html: '', content: header + '实际内容' },
    { html: '', content: ' ' }, { contentHash: '' }]) {
    await assert.rejects(read({ ...detail, entry: { ...entry, ...change } }), /知识详情/);
  }
  for (const change of [{ comments: [{ ...comment, content: ' ' }] },
    { versions: [{ ...version, content: '  ' }] }, { versions: [{ ...version, contentHash: ' ' }] }]) {
    await assert.rejects(read({ ...detail, ...change }), /知识详情/);
  }
});
