import { useEffect, useRef, useState } from 'react';
import { chatAttachments, type ChatAttachment } from '../services/chat-attachments';
import { accountRequest, sessionHeaders } from '../services/session';
import { NOTE_IMAGE_TYPES } from '../utils/note-images';
import { useAuth } from './useAuth';

export interface ChatFile extends ChatAttachment {
  progress?: number;
  source?: File;
  removing?: boolean;
}

const fileTypes: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
  txt: 'text/plain', md: 'text/markdown', pdf: 'application/pdf', csv: 'text/csv',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};
export const chatFileAccept = Object.keys(fileTypes).map(ext => '.' + ext).join(',');
const mimeFor = (file: File) => file.type.startsWith('image/') ? file.type : fileTypes[file.name.split('.').at(-1)?.toLowerCase() || ''] || file.type;
const supportedImages = new Set<string>(NOTE_IMAGE_TYPES);
export const isChatImage = (file: File) => supportedImages.has(mimeFor(file));

type UploadAttempt = { handle?: XMLHttpRequest | FileReader };

function sessionFor(cid: string, token: string | null) {
  const controller = new AbortController();
  const request = accountRequest(token, controller.signal);
  const uploads = new Map<string, UploadAttempt>();
  const cancel = (id: string) => {
    const attempt = uploads.get(id);
    uploads.delete(id);
    attempt?.handle?.abort();
  };
  const close = () => {
    controller.abort();
    for (const id of uploads.keys()) cancel(id);
  };
  return { api: chatAttachments(cid, request), assertCurrent: request.assertCurrent, token, cid, close,
    uploads, cancel, dispatched: new Set<string>(), tail: Promise.resolve(), ignoreInitialList: false };
}
type Session = ReturnType<typeof sessionFor>;

export function useChatAttachments(cid: string) {
  const { token } = useAuth();
  const [files, setFiles] = useState<ChatFile[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [expired, setExpired] = useState(false);
  const latest = useRef<ChatFile[]>([]);
  const session = useRef<Session | null>(null);
  const update = (change: (files: ChatFile[]) => ChatFile[]) => {
    latest.current = change(latest.current);
    setFiles(latest.current);
  };

  // The browser can deliver an XHR or FileReader event before the storage event.
  const current = (owner: Session) => {
    if (session.current !== owner) return false;
    try { owner.assertCurrent(); return true; }
    catch {
      session.current = null;
      owner.close();
      update(() => []);
      setError('登录状态已变化。');
      setExpired(true);
      setLoading(false);
      return false;
    }
  };

  useEffect(() => {
    const owner = sessionFor(cid, token);
    session.current = owner;
    update(() => []);
    setError('');
    setExpired(false);
    setLoading(!!cid);
    if (cid) void owner.api.list().then(list => {
      if (current(owner) && !owner.ignoreInitialList) update(() => list);
    }).catch(reason => {
      if (current(owner) && !owner.ignoreInitialList) setError(reason.message);
    }).finally(() => {
      if (current(owner)) setLoading(false);
    });
    return () => {
      session.current = null;
      owner.close();
    };
  }, [cid, token]);

  const send = async (file: ChatFile, owner: Session, attempt: UploadAttempt) => {
    const active = () => owner.uploads.get(file.id) === attempt && current(owner)
      && latest.current.some(row => row.id === file.id && !row.removing);
    const patch = (changes: Partial<ChatFile>) => {
      if (active()) update(rows => rows.map(row => row.id === file.id ? { ...row, ...changes } : row));
    };
    try {
      if (!active()) return;
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        attempt.handle = reader;
        reader.onload = () => resolve(String(reader.result).split(',')[1]);
        reader.onerror = () => reject(new Error('读取文件失败'));
        reader.onabort = () => reject(new Error('读取已取消'));
        reader.readAsDataURL(file.source!);
      });
      if (!active()) return;
      const result = await new Promise<ChatFile>((resolve, reject) => {
        const req = new XMLHttpRequest();
        attempt.handle = req;
        req.open('POST', owner.api.collection);
        req.setRequestHeader('Content-Type', 'application/json');
        for (const [key, value] of Object.entries(sessionHeaders(owner.token))) req.setRequestHeader(key, value);
        req.upload.onprogress = event => {
          if (event.lengthComputable) patch({ progress: Math.round(event.loaded / event.total * 100), state: event.loaded === event.total ? 'processing' : 'uploading' });
        };
        req.onerror = () => reject(new Error('上传失败，请重试'));
        req.onabort = () => reject(new Error('上传已取消'));
        req.onload = () => {
          try {
            const data = JSON.parse(req.responseText);
            if (req.status >= 200 && req.status < 300) resolve(owner.api.receipt(data, file.id));
            else reject(new Error(typeof data?.error === 'string' && data.error || '附件上传失败'));
          } catch { reject(new Error('附件响应格式不正确')); }
        };
        req.timeout = 60000;
        req.ontimeout = () => reject(new Error('上传超时，请重试'));
        owner.assertCurrent();
        req.send(JSON.stringify({ requestId: file.id, name: file.name, mime: file.mime, base64 }));
        owner.dispatched.add(file.id);
      });
      if (active()) {
        owner.dispatched.delete(file.id);
        update(rows => rows.map(row => row.id === file.id ? result : row));
      }
    } catch (reason) {
      patch({ state: 'local-failed', error: reason instanceof Error ? reason.message : '上传失败' });
    } finally {
      if (owner.uploads.get(file.id) === attempt) owner.uploads.delete(file.id);
    }
  };

  // The server admits one upload per owner. Share the queue across paste, drop and manual retries.
  const enqueue = (file: ChatFile, owner: Session) => {
    // Retries reuse the same remote ID. A cancelled wait must never be revived
    // by a failed deletion or by a new, explicitly requested attempt.
    const attempt: UploadAttempt = {};
    owner.uploads.set(file.id, attempt);
    owner.tail = owner.tail.then(() => send(file, owner, attempt));
    return owner.tail;
  };

  const upload = async (selected: File[]) => {
    const owner = session.current;
    if (!owner || !cid || owner.cid !== cid || owner.token !== token || loading || !selected.length || !current(owner)) return;
    if (selected.some(file => !file.size || file.size > 10 * 1024 * 1024)) {
      setError('单个附件必须在 1 字节到 10MB 之间');
      return;
    }
    const next = selected.map(source => ({
      id: crypto.randomUUID(), name: source.name || '粘贴的图片', mime: mimeFor(source),
      size: source.size, state: 'uploading', progress: 0, source,
    }));
    const pending = [...latest.current, ...next];
    if (pending.length > 3 || pending.reduce((size, file) => size + file.size, 0) > 20 * 1024 * 1024) {
      setError('每轮最多 3 个附件，总计 20MB');
      return;
    }
    setError('');
    update(() => pending);
    await Promise.all(next.map(file => enqueue(file, owner)));
  };

  const remove = async (id: string) => {
    const owner = session.current;
    const file = latest.current.find(row => row.id === id);
    if (!owner || !file || file.removing || !current(owner)) return;
    setError('');
    owner.cancel(id);
    if (file.source && !owner.dispatched.has(id)) {
      update(rows => rows.filter(row => row.id !== id));
      return;
    }
    // A pending parse can complete during DELETE. Keep its latest state behind
    // the removal flag, so a refusal restores that result and cannot enable send early.
    update(rows => rows.map(row => row.id === id ? { ...row, removing: true } : row));
    try {
      await owner.api.remove(id, !!file.source);
      owner.dispatched.delete(id);
      if (current(owner)) update(rows => rows.filter(row => row.id !== id));
    } catch (reason) {
      if (!current(owner)) return;
      update(rows => rows.map(row => row.id !== id ? row : { ...row, removing: false,
        ...(row.source ? { state: 'local-failed', error: '上传结果未确认' } : {}) }));
      setError(reason instanceof Error ? reason.message : '移除失败');
    }
  };

  const retry = async (id: string) => {
    const owner = session.current;
    const file = latest.current.find(row => row.id === id);
    if (!owner || !file || file.removing || !['failed', 'local-failed'].includes(file.state) || !current(owner)) return;
    setError('');
    if (file.source) {
      update(rows => rows.map(row => row.id === id ? { ...row, state: 'uploading', progress: 0, error: undefined } : row));
      return enqueue(file, owner);
    }
    const patch = (changes: Partial<ChatFile>) => {
      if (current(owner)) update(rows => rows.map(row => row.id === id ? { ...row, ...changes } : row));
    };
    patch({ state: 'processing', error: undefined });
    try { patch(await owner.api.retry(id)); }
    catch (reason) { patch({ state: 'failed', error: reason instanceof Error ? reason.message : '解析失败' }); }
  };
  const clear = () => {
    // A confirmed clear supersedes the initial GET even when the conversation ID stays the same.
    const owner = session.current;
    if (!owner || !current(owner)) return;
    owner.ignoreInitialList = true;
    update(() => []);
    setLoading(false);
    setError('');
  };
  return { files, error, upload, remove, retry, loading: loading || expired, clear,
    ready: !loading && !expired && files.every(file => !file.removing && file.state === 'ready') };
}
