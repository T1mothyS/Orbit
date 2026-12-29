import type { CheckinRecord } from '../utils/checkin';
import { dateInZone } from '../utils/schedule-time';
import { definiteRejection } from '../utils/writeRecovery';
import { validCheckinRecord } from './checkin-slots';
import { hasFinalJsonStatus, requestJson, type JsonFetcher } from './json-client';

type NoteTarget = { projectId: string | null; timezone: string; original?: never }
  | { original: CheckinRecord; timezone?: never; projectId?: never };

/** A partial response or a read with similar text cannot establish the result of a write. */
export async function saveCheckinNote(fetcher: JsonFetcher, target: NoteTarget, note: string) {
  const { original } = target;
  const projectId = original ? original.projectId : target.projectId;
  try {
    const path = original ? '/api/checkin/records/' + encodeURIComponent(original.id) : '/api/checkin/records';
    const { data, status } = await requestJson(path, {
      fetcher, signal: AbortSignal.timeout(20_000), method: original ? 'PATCH' : 'POST',
      body: original ? { version: original.version, note } : { quickNote: true, projectId, note },
      fallback: '随手记暂未保存。',
    });
    const record = data.record;
    if (!hasFinalJsonStatus(data, status) || data.created !== !original || !validCheckinRecord(record)
      || record.note !== note.trim() || record.projectId !== projectId || record.revisionId !== null
      || record.plannedAt !== null || record.instanceId !== null || record.outcome !== 'completed'
      || record.choices.length || record.photoIds.length || record.numberValue !== null) return;
    if (original) {
      if (record.id === original.id && record.version === original.version + 1
        && record.day === original.day && record.submittedAt === original.submittedAt
        && record.actualAt === original.actualAt) return record;
    } else if (record.version === 1 && record.actualAt === record.submittedAt && record.submittedAt === record.updatedAt
      && record.day === dateInZone(new Date(record.submittedAt), target.timezone)) {
      return record;
    }
  } catch (error) {
    fetcher.assertCurrent?.();
    if (definiteRejection(error)) throw error;
  }
}
