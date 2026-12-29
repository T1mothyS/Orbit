import { libraryReadingLines } from '../../utils/library-reading';
import { hasFinalJsonStatus, isRecord, JsonRequestError, requestJson, type JsonFetcher } from '../../services/json-client';
import { isLibrarySummary } from './readLibrary';
import { relationStatusLabels, statusLabels, type LibraryDetail, type LibraryRelation } from './library-shared';

function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string');
}
function optionalText(value: unknown) {
  return value === undefined || typeof value === 'string';
}
function nonBlank(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim();
}

function validExperience(value: unknown, historical = false) {
  if (value === undefined) return historical;
  if (!isRecord(value)) return false;
  const data = value.experience;
  if (data === undefined) return historical;
  return isRecord(data) && isRecord(data.time) && typeof data.time.description === 'string'
    && optionalText(data.time.start) && optionalText(data.time.end) && typeof data.impression === 'string'
    && strings(data.places) && strings(data.audienceNotes) && strings(data.lessons)
    && (data.imageIds === undefined || strings(data.imageIds))
    && typeof data.repeatIntent === 'string' && ['yes', 'no', 'conditional', 'unknown'].includes(data.repeatIntent)
    && (data.rating === undefined || (isRecord(data.rating) && typeof data.rating.description === 'string'
      && typeof data.rating.value === 'number' && (data.rating.scale === undefined || typeof data.rating.scale === 'number')));
}

function relations(items: unknown): items is LibraryRelation[] {
  return Array.isArray(items) && items.every(row => isRecord(row) && typeof row.sourceId === 'string'
    && typeof row.targetSourceId === 'string' && typeof row.type === 'string' && typeof row.label === 'string'
    && typeof row.status === 'string' && Object.hasOwn(relationStatusLabels, row.status)
    && optionalText(row.targetEntryId) && optionalText(row.targetTitle)
    && (row.targetStatus === undefined || (typeof row.targetStatus === 'string' && Object.hasOwn(statusLabels, row.targetStatus))));
}

function hasRelations(group: unknown): group is { items: LibraryRelation[] } {
  return isRecord(group) && relations(group.items);
}

function entryMatches(entry: unknown, id: string, legacy: boolean): entry is LibraryDetail['entry'] {
  if (!isRecord(entry) || entry.id !== id || typeof entry.html !== 'string' || !nonBlank(entry.contentHash)
    || !nonBlank(entry.createdAt) || !nonBlank(entry.updatedAt)
    || (entry.title !== null && typeof entry.title !== 'string') || !strings(entry.tags)
    || ![entry.sourceRef, entry.sourceId, entry.sourceUrl, entry.slug].every(v => v === null || optionalText(v))
    || (entry.relations !== undefined && !relations(entry.relations))) return false;
  // A header-only import still offers the original Markdown, but has no body to mark as read.
  if (!entry.html.trim() && !(entry.html === '' && nonBlank(entry.content)
    && libraryReadingLines(entry.content).every(line => !line.trim()))) return false;
  // Early responses have no classifications. Do not invent a kind or lifecycle state.
  if (legacy && entry.sourceType === undefined && entry.kind === undefined && entry.type === undefined
    && entry.status === undefined) return optionalText(entry.summary);
  return nonBlank(entry.sourceType) && isRecord(entry.metadata)
    && (entry.sourceType !== 'orbit_experience'
      || (entry.kind === 'article' && entry.type === 'experience' && validExperience(entry.metadata)))
    && isLibrarySummary(entry);
}

function belongsTo(items: unknown, owner: string, legacy: boolean):
  items is (Record<string, unknown> & LibraryDetail['comments'][number])[] {
  if (!Array.isArray(items)) return false;
  const seen = new Set<string>();
  return items.every(row => {
    if (!isRecord(row) || typeof row.id !== 'string' || !row.id.trim() || seen.has(row.id)
      || (row.entryId !== owner && !(legacy && row.entryId === undefined))
      || !nonBlank(row.createdAt) || !nonBlank(row.content)) return false;
    seen.add(row.id);
    return true;
  });
}

function versionsMatch(items: unknown, owner: string, legacy: boolean, experience: boolean):
  items is LibraryDetail['versions'] {
  return belongsTo(items, owner, legacy) && items.every(row => nonBlank(row.contentHash)
    && (row.metadata === undefined || isRecord(row.metadata)) && (!experience || validExperience(row.metadata, true)));
}

export async function readLibraryDetail(fetcher: JsonFetcher, id: string): Promise<LibraryDetail> {
  const { data, status } = await requestJson(`/api/library/${encodeURIComponent(id)}`, {
    fetcher, nestedError: true, signal: AbortSignal.timeout(15_000), fallback: '知识详情加载失败',
  });
  const { entry, versions, comments } = data;
  const legacy = !('success' in data) && isRecord(entry) && entry.kind === undefined;
  if (!hasFinalJsonStatus(data, status) || !entryMatches(entry, id, legacy)
    || !belongsTo(comments, id, legacy)
    || !versionsMatch(versions, id, legacy, entry.sourceType === 'orbit_experience')
    || (data.relations !== undefined && !hasRelations(data.relations))) {
    throw new JsonRequestError('知识详情不完整或与当前条目不符，请重新读取。', status);
  }
  return { entry, versions, comments, relations: data.relations };
}
