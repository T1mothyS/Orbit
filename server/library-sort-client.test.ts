import test from 'node:test';
import assert from 'node:assert/strict';
import { readLibrarySort, saveLibrarySort } from '../src/components/library/library-sort.js';
import { definiteRejection } from '../src/utils/writeRecovery.js';

const sort = 'title_desc';
const valid = { preference: { sort } };

test('library sort accepts old and current preference contracts', async () => {
  for (const body of [valid, { success: true, ...valid }]) {
    const read = await readLibrarySort(async (url, init) => {
      assert.equal(url, '/api/library/preferences');
      assert.equal(init.method, 'GET');
      assert.ok(init.signal);
      return Response.json(body);
    }, new AbortController().signal);
    assert.equal(read, sort);
    await saveLibrarySort(async (url, init) => {
      assert.equal(url, '/api/library/preferences');
      assert.equal(init.method, 'PUT');
      assert.deepEqual(JSON.parse(String(init.body)), { sort });
      return Response.json(body);
    }, sort);
  }
});

test('library preference changes require the exact order in a final response', async () => {
  for (const [body, status] of [[valid, 202], [valid, 206], [{ success: false, ...valid }, 200],
    [{ error: '不可用', ...valid }, 200], [{ preference: { sort: 'recent' } }, 200], [{}, 200]] as const) {
    const answer = async () => Response.json(body, { status });
    await assert.rejects(readLibrarySort(answer, new AbortController().signal), /排序偏好/);
    await assert.rejects(saveLibrarySort(answer, sort), /排序偏好/);
  }
  await assert.rejects(saveLibrarySort(async () => Response.json(valid), 'title_asc'), /顺序/);
  for (const status of [400, 503]) {
    await assert.rejects(saveLibrarySort(async () => Response.json({
      success: false, error: { message: '合成保存失败', code: 'INVALID_SORT' },
    }, { status }), sort), (error: unknown) => {
      assert.equal(definiteRejection(error), status === 400);
      return error instanceof Error && error.message === '合成保存失败';
    });
  }
});
