import fs from 'node:fs';
import path from 'node:path';
import { accountCredentialPaths } from './database/queries/maintenance.js';
import { queryAll } from './database/connection.js';
import { accountMediaText, allAttachmentPaths, listAttachments } from './activity-store.js';
import { digestBytes, syncPath } from './persistence-files.js';
import { assertExclusiveStorageAccess, assertWritable } from './runtime/maintenance.js';
import { runtimeDataDirectory } from './runtime/data-directory-lock.js';

type Kind = 'attachment' | 'media' | 'credential';
type FileState = 'pending' | 'removed' | 'missing' | 'retained' | 'rejected';
export type CleanupFile = {
  kind: Kind;
  relative: string;
  attachmentIds?: string[];
  attachmentOwner?: { directory: string; inode?: string };
  generation?: string;
  credentialDigest?: string;
  state: FileState;
  code?: string;
};

const directoryByKind: Record<Kind, string> = {
  attachment: 'attachments', media: 'daily-report-media', credential: '.orbit-secrets',
};
const mediaName = /^[0-9a-f]{64}\.(jpg|png|webp|ico|svg)$/;
const mediaTokens = /\b[0-9a-f]{64}\.(?:jpg|png|webp|ico|svg)\b/g;

class UnsafeFile extends Error {}

function errno(error: unknown): string | undefined { return (error as NodeJS.ErrnoException)?.code; }

function inspect(root: string, file: CleanupFile) {
  const parts = file.relative.split('/');
  if (parts[0] !== directoryByKind[file.kind] || parts.length < 2 ||
      parts.some(part => !part || part === '.' || part === '..' || /[\\:\x00-\x1f]/.test(part)) ||
      (file.kind === 'credential' && (parts.length !== 2 || !/^[0-9a-f]{64}\.enc$/.test(parts[1]))) ||
      (file.kind === 'media' && (parts.length !== 2 || !mediaName.test(parts[1])))) {
    throw new UnsafeFile('UNSAFE_PATH');
  }
  if (file.kind === 'attachment' && (!file.attachmentOwner || parts.length !== 3
      || parts[1] !== file.attachmentOwner.directory || (file.generation && !file.attachmentOwner.inode))) {
    throw new UnsafeFile('ATTACHMENT_OWNERSHIP_UNVERIFIED');
  }

  const target = path.join(root, ...parts);
  let current = root;
  let ownerInode: string | undefined;
  for (let index = 0; index < parts.length; index++) {
    current = path.join(current, parts[index]);
    let stat: fs.BigIntStats;
    try { stat = fs.lstatSync(current, { bigint: true }); }
    catch (error) {
      if (errno(error) === 'ENOENT') return { target, exists: false as const, parentExists: index === parts.length - 1 };
      throw error;
    }
    if (index < parts.length - 1) {
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new UnsafeFile('UNSAFE_PATH');
      if (file.kind === 'attachment' && index === 1) {
        ownerInode = `${stat.dev}:${stat.ino}`;
        if (file.attachmentOwner?.inode && file.attachmentOwner.inode !== ownerInode) {
          throw new UnsafeFile('ATTACHMENT_OWNERSHIP_UNVERIFIED');
        }
      }
    } else {
      if (!stat.isFile() || stat.isSymbolicLink()) throw new UnsafeFile('UNSAFE_PATH');
      return {
        target, exists: true as const, inode: `${stat.dev}:${stat.ino}`, links: stat.nlink, ownerInode,
        generation: `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`,
      };
    }
  }
  throw new UnsafeFile('UNSAFE_PATH');
}

function attachmentDirectoryName(userId: string): string {
  // Match the on-disk name assigned by saveBase64Attachment.
  return userId.replace(/[^a-zA-Z0-9_-]/g, '_');
}

function accountAttachmentOwner(userId: string): CleanupFile['attachmentOwner'] {
  const directory = attachmentDirectoryName(userId);
  if (!directory) return undefined;
  const name = directory.toLowerCase();
  const aliases = queryAll<{ id: string }>('SELECT id FROM users WHERE id <> ?', [userId]);
  if (aliases.some(({ id }) => attachmentDirectoryName(id).toLowerCase() === name)) return undefined;
  return { directory };
}

function mediaReferences(userId?: string) {
  const names = new Set(accountMediaText(userId).flatMap(text => text.match(mediaTokens) ?? []));
  const where = userId === undefined ? '' : ' AND b.user_id = ?';
  for (const row of queryAll<{ filename: string | null }>(`SELECT a.filename FROM daily_report_media_assets a
    JOIN daily_report_media_batches b ON b.id = a.batch_id WHERE a.status = 'HOSTED'${where}`, userId === undefined ? [] : [userId])) {
    if (row.filename && mediaName.test(row.filename)) names.add(row.filename);
  }
  return names;
}

export function planAccountFileCleanup(userId: string): CleanupFile[] {
  assertExclusiveStorageAccess();
  const root = fs.realpathSync(runtimeDataDirectory());
  const attachments = new Map<string, string[]>();
  for (const record of listAttachments(userId)) {
    const ids = attachments.get(record.storagePath) ?? [];
    ids.push(record.id);
    attachments.set(record.storagePath, ids);
  }
  const attachmentOwner = attachments.size ? accountAttachmentOwner(userId) : undefined;
  const files: CleanupFile[] = [
    ...[...attachments].map(([relative, attachmentIds]) => ({
      kind: 'attachment' as const, relative, attachmentIds, attachmentOwner, state: 'pending' as const,
    })),
    ...[...mediaReferences(userId)].map(name => ({ kind: 'media' as const, relative: 'daily-report-media/' + name, state: 'pending' as const })),
    ...accountCredentialPaths(userId).map(relative => ({ kind: 'credential' as const, relative, state: 'pending' as const })),
  ];
  return files.map(file => {
    try {
      const identity = inspect(root, file);
      if (!identity.exists) return { ...file, state: 'missing' };
      const credentialDigest = file.kind === 'credential' ? digestBytes(fs.readFileSync(identity.target)) : undefined;
      return { ...file, generation: identity.generation, credentialDigest,
        ...(file.attachmentOwner && { attachmentOwner: { ...file.attachmentOwner, inode: identity.ownerInode } }),
      };
    } catch (error) {
      return { ...file, state: 'rejected', code: error instanceof UnsafeFile ? error.message : 'FILE_IDENTITY_UNAVAILABLE' };
    }
  });
}

function attachmentLinks(): Set<string> {
  const ids = new Set(queryAll<{ id: string }>(`
    SELECT attachment_id AS id FROM orbit_message_attachments
    UNION SELECT id FROM orbit_attachments
    UNION SELECT image_id FROM note_item_images
    UNION SELECT id FROM note_images
    UNION SELECT id FROM library_experience_images
    UNION SELECT avatar_id FROM orbit_profiles WHERE avatar_id IS NOT NULL
    UNION SELECT CAST(photo.value AS TEXT) FROM checkin_records r,
      json_each(CASE WHEN json_valid(r.photos_json) THEN r.photos_json ELSE '[]' END) photo
  `).map(row => row.id));
  // Preserve evidence if a surviving check-in has an unreadable attachment list.
  if (queryAll('SELECT 1 FROM checkin_records WHERE NOT json_valid(photos_json) LIMIT 1').length) {
    throw new Error('ATTACHMENT_REFERENCE_UNAVAILABLE');
  }
  return ids;
}

function attachmentLocations(root: string) {
  const names = new Set<string>();
  const inodes = new Set<string>();
  for (const stored of allAttachmentPaths()) {
    const location = path.resolve(root, stored.replace(/\\/g, '/'));
    const relative = path.relative(root, location);
    if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) continue;
    const key = process.platform === 'win32' ? location.toLowerCase() : location;
    names.add(key);
    // A surviving historical path may name this inode through an alias.
    try {
      const stat = fs.statSync(location, { bigint: true });
      inodes.add(`${stat.dev}:${stat.ino}`);
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR'].includes(errno(error) ?? '')) throw error;
    }
  }
  return { names, inodes };
}

export function cleanAccountFiles(files: CleanupFile[]): CleanupFile[] {
  assertExclusiveStorageAccess();
  assertWritable();
  if (!files.some(file => file.state === 'pending')) return files;
  const root = fs.realpathSync(runtimeDataDirectory());
  const hasAttachment = files.some(file => file.state === 'pending' && file.kind === 'attachment');
  const links = hasAttachment ? attachmentLinks() : new Set<string>();
  const locations = hasAttachment ? attachmentLocations(root) : { names: new Set<string>(), inodes: new Set<string>() };
  const media = files.some(file => file.state === 'pending' && file.kind === 'media') ? mediaReferences() : new Set<string>();
  return files.map(file => {
    if (file.state !== 'pending') return file;
    const next = (state: FileState, code?: string): CleanupFile => ({ ...file, state, code });
    try {
      const current = inspect(root, file);
      if (!current.exists) {
        if (current.parentExists) syncPath(path.dirname(current.target), true);
        return next('missing');
      }
      if (current.generation !== file.generation) return next('retained', 'FILE_REPLACED');
      const key = process.platform === 'win32' ? current.target.toLowerCase() : current.target;
      if (current.links > 1n ||
        (file.kind === 'attachment' && (locations.names.has(key) || locations.inodes.has(current.inode)
          || file.attachmentIds?.some(id => links.has(id)))) ||
        (file.kind === 'media' && media.has(path.basename(file.relative)))) {
        return next('retained', 'FILE_REFERENCED');
      }
      fs.unlinkSync(current.target);
      syncPath(path.dirname(current.target), true);
      return next('removed');
    } catch (error) {
      if (error instanceof UnsafeFile) return next('rejected', error.message);
      return next('pending', ['EACCES', 'EPERM'].includes(errno(error) ?? '') ? 'FILE_ACCESS_DENIED' : 'FILE_IO_FAILED');
    }
  });
}
