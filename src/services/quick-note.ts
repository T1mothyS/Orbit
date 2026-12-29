import { definiteRejection, unknownWrite } from '../utils/writeRecovery';
import { hasFinalJsonStatus, isRecord, JsonRequestError, requestJson, type JsonFetcher } from './json-client';

const path = '/api/note-items';
const validId = (value: unknown): value is string =>
  typeof value === 'string' && !!value.trim() && value === value.trim() && value !== '.' && value !== '..';

export async function saveQuickNote(fetcher: JsonFetcher, text: string) {
  const content = text.trim();
  if (!content) throw new Error('请输入记事内容。');
  try {
    const { data, status } = await requestJson(path, {
      fetcher, method: 'POST', body: { contents: [content] },
      signal: AbortSignal.timeout(20_000), fallback: '记事保存失败',
    });
    // Home saves the whole paragraph as one note. Only the exact creation
    // receipt can provide the id used by this card's existing undo action.
    const row = Array.isArray(data.items) && data.items.length === 1 ? data.items[0] : undefined;
    if (status !== 201 || data.error || ('success' in data && data.success !== true)
        || !isRecord(row) || !validId(row.id) || row.content !== content
        || ('images' in row && (!Array.isArray(row.images) || row.images.length !== 0))
        || ('completed' in row && row.completed !== false)) throw unknownWrite();
    return { id: row.id, content };
  } catch (cause) {
    if (definiteRejection(cause)) throw cause;
    throw unknownWrite(cause);
  }
}

// A read cannot identify the originating submission. Return only timestamps
// for comparison, never an id for opening or undoing another record.
export async function readQuickNoteMatches(fetcher: JsonFetcher, text: string) {
  const { data, status } = await requestJson(path, {
    fetcher, signal: AbortSignal.timeout(15_000), fallback: '记事读取失败',
  });
  const invalid = new JsonRequestError('暂时无法核对记事，请再试。', status);
  if (!hasFinalJsonStatus(data, status) || !Array.isArray(data.items)) throw invalid;
  const ids = new Set<string>();
  const matches: (string | null)[] = [];
  const content = text.trim();
  for (const row of data.items) {
    if (!isRecord(row) || !validId(row.id) || ids.has(row.id) || typeof row.content !== 'string') throw invalid;
    ids.add(row.id);
    if (row.content === content) {
      const date = row.createdAt;
      matches.push(typeof date === 'string' && Number.isFinite(Date.parse(date)) ? date : null);
    }
  }
  return matches;
}
