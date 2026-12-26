import { queryAll, queryOne } from './database/connection.js';
import * as db from './db.js';
import * as activity from './activity-store.js';
import * as storage from './attachment-service.js';
import { ExperienceError } from './experience-contract.js';
import type { ExperienceSession } from '../src/types/experience.js';

export interface ExperienceRow {
  id: string;
  user_id: string;
  entry_id: string | null;
  revision: number;
  state: ExperienceSession['state'];
  data_json: string;
  search_text: string;
  created_at: string;
  updated_at: string;
}
export interface ExperienceImageRow {
  id: string;
  user_id: string;
  session_id: string;
  upload_key: string;
  upload_hash?: string;
  created_at: string;
}
export function ownedSession(userId: string, id: string): ExperienceRow {
  const row = queryOne<ExperienceRow>(
    'SELECT * FROM library_experience_sessions WHERE user_id=? AND id=?',
    [userId, id],
  );
  if (!row) throw new ExperienceError('经历不存在或无权访问', 404);
  return row;
}

export function exportExperience(
  userId: string,
  sid?: string,
  includeFiles = false,
) {
  const sessions = sid
    ? [ownedSession(userId, sid)]
    : queryAll<ExperienceRow>(
        'SELECT * FROM library_experience_sessions WHERE user_id=?',
        [userId],
      );
  const ids = new Set(sessions.map((s) => s.id));
  const images = queryAll<ExperienceImageRow>(
    'SELECT * FROM library_experience_images WHERE user_id=?',
    [userId],
  ).filter((i) => ids.has(i.session_id));
  const versions = sessions.flatMap((s) =>
    s.entry_id ? db.listLibraryEntryVersions(s.entry_id, userId) : [],
  );
  const files: Array<{
      id: string;
      name: string;
      mime: string;
      base64: string;
    }> = [],
    missingImages: string[] = [];
  if (includeFiles)
    for (const image of images) {
      try {
        const file = activity.getAttachment(image.id, userId)!;
        files.push({
          id: image.id,
          name: file.originalName,
          mime: file.mimeType,
          base64: storage.readAttachment(file).toString('base64'),
        });
      } catch {
        missingImages.push(image.id);
      }
    }
  const entries = sessions.flatMap((s) =>
    s.entry_id ? [db.getLibraryEntry(s.entry_id, userId)!].filter(Boolean) : [],
  );
  return {
    schemaVersion: 1 as const,
    sessions,
    images,
    versions,
    entries,
    ...(includeFiles ? { files, missingImages } : {}),
  };
}
export type ExperienceBackup = ReturnType<typeof exportExperience>;
