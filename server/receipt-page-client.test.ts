import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchReceipts } from '../src/features/settings/sections/receiptPresentation.js';

const emptyPage = { items: [], nextBefore: null };
const signal = new AbortController().signal;

test('ordinary empty receipt pages require a complete successful reply', async () => {
  const read = (body: object, status = 200) => fetchReceipts(async () => Response.json(body, { status }), false, null, signal);
  assert.deepEqual(await read(emptyPage), emptyPage);
  for (const status of [202, 206, 503]) await assert.rejects(read(emptyPage, status));
  for (const entry of [{ success: false }, { error: 'test' }, { items: {} }, { nextBefore: 'cursor' }]) {
    await assert.rejects(read({ ...emptyPage, ...entry }));
  }
  await assert.rejects(read({ items: [] }));
});

test('sparse mobile attention pages retain their next cursor, source and filter', async () => {
  const page = { ...emptyPage, nextBefore: 'next' };
  const prior = 'a/b+?';
  assert.deepEqual(await fetchReceipts(async (input, options) => {
    assert.equal(input, '/api/android-push/notifications?attention=1&before=a%2Fb%2B%3F');
    assert.equal(options?.method, 'GET');
    assert.equal(options?.cache, 'no-store');
    assert.equal(options?.body, undefined);
    assert.equal(options?.signal, signal);
    return Response.json(page);
  }, true, prior, signal, true), page);
  await assert.rejects(fetchReceipts(async () => Response.json(page), true, page.nextBefore, signal, true));
  await assert.rejects(fetchReceipts(async () => Response.json(page), false, prior, signal, true));
  await assert.rejects(fetchReceipts(async () => Response.json(page), true, prior, signal, false));
});

test('receipt reads drop results cancelled while decoding the page', async () => {
  const controller = new AbortController();
  const response = Response.json(emptyPage);
  response.json = async () => {
    controller.abort();
    return emptyPage;
  };
  await assert.rejects(fetchReceipts(async () => response, false, null, controller.signal), { name: 'AbortError' });
});
