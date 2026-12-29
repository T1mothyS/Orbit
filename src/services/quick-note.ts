import { definiteRejection, unknownWrite } from '../utils/writeRecovery';
import { isRecord, requestJson, type JsonFetcher } from './json-client';
import { boardItem, readNoteRows, validNoteId, type NoteRow } from './note-list';

const path = '/api/note-items';
const lines = (text: string) => text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);

type NoteSubmission = { contents: string[] } | { content: string; imageIds?: string[] };
const summary = ({ id, content }: NoteRow) => ({ id, content });

async function createNotes<T>(fetcher: JsonFetcher, body: NoteSubmission, parse: (row: NoteRow) => T) {
  const imageIds = 'content' in body ? body.imageIds ?? [] : [];
  const expected = 'contents' in body ? body.contents : imageIds.length ? [body.content] : lines(body.content);
  if (!imageIds.length && !expected[0]) throw new Error('请输入记事内容。');
  try {
    const { data, status } = await requestJson(path, {
      fetcher, method: 'POST', body, signal: AbortSignal.timeout(20_000), fallback: '记事保存失败',
    });
    const rows = data.items;
    if (status !== 201 || data.error || ('success' in data && data.success !== true)
        || !Array.isArray(rows) || rows.length !== expected.length) throw unknownWrite();
    const ids = new Set<string>();
    return expected.map((content, index) => {
      const row = rows[index];
      if (!isRecord(row) || !validNoteId(row.id) || ids.has(row.id) || row.content !== content
          || ('completed' in row && row.completed !== false)) throw unknownWrite();
      const images = 'images' in row ? row.images : [];
      if (!Array.isArray(images) || images.length !== imageIds.length ||
          images.some((image, i) => !isRecord(image) || image.id !== imageIds[i])) throw unknownWrite();
      ids.add(row.id);
      return parse({ ...row, id: row.id, content });
    });
  } catch (cause) {
    if (definiteRejection(cause)) throw cause;
    throw unknownWrite(cause);
  }
}

// Home submits one paragraph. The assistant shortcut keeps the established
// text contract where the service creates one note per nonempty line.
export async function saveQuickNote(fetcher: JsonFetcher, text: string) {
  const [item] = await createNotes(fetcher, { contents: [text.trim()] }, summary);
  return item;
}

export function saveNoteLines(fetcher: JsonFetcher, text: string) {
  return createNotes(fetcher, { content: text.trim() }, summary);
}

// A composer submission with images always produces one card, even with no text.
export function saveComposerNotes(fetcher: JsonFetcher, text: string, imageIds: string[], saveAsOne: boolean) {
  const content = text.trim();
  const body = saveAsOne && !imageIds.length ? { contents: [content] } : { content, imageIds };
  return createNotes(fetcher, body, boardItem);
}

async function matchingTimes(fetcher: JsonFetcher, requested: string[]) {
  const byText = new Map(requested.map(text => [text, [] as (string | null)[]]));
  for (const row of await readNoteRows(fetcher, AbortSignal.timeout(15_000))) {
    const times = byText.get(row.content);
    if (!times) continue;
    const date = row.createdAt;
    times.push(typeof date === 'string' && Number.isFinite(Date.parse(date)) ? date : null);
  }
  return byText;
}

// Comparing notes never grants an id for opening or undoing a different record.
export async function readQuickNoteMatches(fetcher: JsonFetcher, text: string) {
  const content = text.trim();
  return (await matchingTimes(fetcher, [content])).get(content)!;
}

export async function readNoteLineMatches(fetcher: JsonFetcher, text: string) {
  const ordinals = new Map<string, number[]>();
  lines(text).forEach((line, index) => {
    const group = ordinals.get(line);
    if (group) group.push(index + 1);
    else ordinals.set(line, [index + 1]);
  });
  const times = await matchingTimes(fetcher, [...ordinals.keys()]);
  return Array.from(ordinals, ([content, positions]) => ({ positions, dates: times.get(content)! }));
}
