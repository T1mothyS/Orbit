import { randomUUID } from 'node:crypto';
import { loadImageProcessor } from './runtime/image-processor.js';
import { getAttachment, listAttachments, deleteAttachment } from './activity-store.js';
import { deleteAttachmentFileIfUnused, readAttachment, saveBase64Attachment, validateAttachmentBytes } from './attachment-service.js';
import { withPersistenceTransaction } from './persistence.js';
import { queryOne } from './database/connection.js';

export const CHECKIN_PHOTO_LIMIT = 5 * 1024 * 1024;
const supported = ['image/jpeg', 'image/png', 'image/webp'];

export function checkinPhoto(userId: string, id: string) {
  const file = getAttachment(id, userId);
  if (!file || !file.importId?.startsWith('checkin:') || !supported.includes(file.mimeType) || file.sizeBytes > CHECKIN_PHOTO_LIMIT) {
    throw new Error('图片不存在或无权访问');
  }
  return file;
}
export function readCheckinPhoto(userId: string, id: string) {
  const file = checkinPhoto(userId, id);
  return { mime: file.mimeType, bytes: readAttachment(file) };
}
function isLinked(userId: string, id: string) {
  return !!queryOne('SELECT 1 FROM checkin_records r, json_each(r.photos_json) p WHERE r.user_id=? AND p.value=? LIMIT 1', [userId, id]);
}
export function deleteDraftPhoto(userId: string, id: string) {
  const file = checkinPhoto(userId, id);
  if (isLinked(userId, id)) throw new Error('这张图片仍在打卡记录中使用');
  withPersistenceTransaction(() => deleteAttachment(id, userId));
  deleteAttachmentFileIfUnused(file);
}
export async function uploadCheckinPhoto(userId: string, input: { name?: unknown; mime?: unknown; base64?: unknown }, signal?: AbortSignal) {
  if (!input || typeof input.name !== 'string' || typeof input.mime !== 'string' || !supported.includes(input.mime)
    || typeof input.base64 !== 'string' || input.base64.length > Math.ceil(CHECKIN_PHOTO_LIMIT / 3) * 4) throw new Error('请选择 5 MB 以内的 JPEG、PNG 或 WebP 图片');
  const { name, mime, base64 } = input;
  const raw = Buffer.from(base64, 'base64');
  if (raw.length > CHECKIN_PHOTO_LIMIT) throw new Error('图片不能超过 5 MB');
  validateAttachmentBytes(mime, raw);
  const sharp = await loadImageProcessor(signal);
  const image = sharp(raw, { limitInputPixels: 40_000_000, animated: false });
  if (((await image.metadata()).pages || 1) > 1) throw new Error('请选择静态图片');
  const bytes = await image.rotate().resize({ width: 2048, height: 2048, fit: 'inside', withoutEnlargement: true }).webp({ quality: 85 }).toBuffer();
  if (bytes.length > CHECKIN_PHOTO_LIMIT) throw new Error('处理后的图片仍超过 5 MB');
  signal?.throwIfAborted();
  const cutoff = new Date(Date.now() - 86_400_000).toISOString();
  for (const file of listAttachments(userId)) {
    if (file.importId?.startsWith('checkin:') && file.createdAt < cutoff && !isLinked(userId, file.id)) deleteDraftPhoto(userId, file.id);
  }
  const file = withPersistenceTransaction(() => saveBase64Attachment({
    userId, importId: 'checkin:' + randomUUID(), originalName: name, mimeType: 'image/webp', base64: bytes.toString('base64'),
  }));
  return { id: file.id, name: file.originalName, bytes: file.sizeBytes };
}
