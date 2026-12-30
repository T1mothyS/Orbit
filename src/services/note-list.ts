import type { NoteItem } from '../types/note';
import { normaliseNoteColor } from '../utils/note-colors';
import { validNoteTextOffset } from '../utils/note-content';
import { NOTE_IMAGE_TYPES, type NoteImage } from '../utils/note-images';
import { hasFinalJsonStatus, isRecord, JsonRequestError, requestJson, type JsonFetcher } from './json-client';

export const validNoteId = (value: unknown): value is string =>
  typeof value === 'string' && !!value.trim() && value === value.trim() && value !== '.' && value !== '..';

const validTime = (value: unknown): value is string =>
  typeof value === 'string' && Number.isFinite(Date.parse(value));

function count(value: unknown) {
  if (value === undefined) return 0;
  if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value);
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function validImage(image: unknown, text: string): image is NoteImage {
  return isRecord(image) && validNoteId(image.id) && typeof image.name === 'string'
    && NOTE_IMAGE_TYPES.some(mime => mime === image.mime)
    && typeof image.size === 'number' && Number.isSafeInteger(image.size) && image.size > 0
    && (image.textOffset === undefined || validNoteTextOffset(text, image.textOffset));
}

export type NoteRow = Record<string, unknown> & { id: string; content: string };

// The Home comparison needs only identity and text. Validate the rest before
// showing a row that can be edited, merged or moved to the trash.
export async function readNoteRows(fetcher: JsonFetcher, signal: AbortSignal) {
  const { data, status } = await requestJson('/api/note-items', { fetcher, signal, fallback: '记事读取失败' });
  const invalid = new JsonRequestError('记事列表不完整，请重新读取。', status);
  if (!hasFinalJsonStatus(data, status) || !Array.isArray(data.items)) throw invalid;
  const ids = new Set<string>();
  const rows: NoteRow[] = [];
  for (const row of data.items) {
    if (!isRecord(row) || !validNoteId(row.id) || ids.has(row.id) || typeof row.content !== 'string') throw invalid;
    ids.add(row.id);
    rows.push({ ...row, id: row.id, content: row.content });
  }
  return rows;
}

export function boardItem(row: NoteRow): NoteItem {
  const { id, content, completed, createdAt, updatedAt, completedAt = null, images = [], linkedScheduleIds = [], isOptimized = false } = row;
  const optimizationCount = count(row.optimizationCount);
  const contentRevision = count(row.contentRevision);
  if (typeof completed !== 'boolean' || !validTime(createdAt) || !validTime(updatedAt)
    || (completedAt !== null && !validTime(completedAt))
    || (row.color !== undefined && typeof row.color !== 'string')
    || !Array.isArray(linkedScheduleIds) || !linkedScheduleIds.every(item => typeof item === 'string')
    || !Array.isArray(images) || !images.every(image => validImage(image, content))
    || new Set(images.map(image => image.id)).size !== images.length
    || (typeof isOptimized !== 'boolean' && ![0, 1, '0', '1'].some(flag => flag === isOptimized))
    || optimizationCount === undefined || contentRevision === undefined) {
    throw new JsonRequestError('记事内容不完整，请重新读取。', 200);
  }
  return {
    id, content, completed, completedAt, createdAt, updatedAt, images, linkedScheduleIds,
    color: normaliseNoteColor(row.color), isOptimized: Number(isOptimized) === 1, optimizationCount, contentRevision,
  };
}

export async function readNoteItems(fetcher: JsonFetcher, signal: AbortSignal) {
  const rows = await readNoteRows(fetcher, signal);
  return rows.map(boardItem);
}

export function sameNoteContent(note: NoteItem, content: string, images: NoteImage[]) {
  return note.content === content && note.images.length === images.length
    && note.images.every((image, index) => image.id === images[index].id && image.textOffset === images[index].textOffset);
}

// An edit advances the content revision once, even for an image-only change.
export function editedNote(result: Awaited<ReturnType<typeof requestJson>>, original: NoteItem,
  content: string, images: NoteImage[]): NoteItem {
  const { data, status, headers } = result;
  const row = data.item;
  const invalid = new JsonRequestError('保存结果待核对', status);
  if (!hasFinalJsonStatus(data, status) || headers.has('content-range') || !isRecord(row)
    || row.id !== original.id || typeof row.content !== 'string'
    || ((original.isOptimized || original.optimizationCount > 0) && row.isOptimized === undefined)
    || ((original.images.length || images.length) && !Array.isArray(row.images))) throw invalid;
  const item = boardItem({ ...row, id: original.id, content: row.content });
  if (item.contentRevision !== original.contentRevision + 1 || item.isOptimized
    || item.optimizationCount !== original.optimizationCount || !sameNoteContent(item, content, images)) {
    throw invalid;
  }
  return item;
}
