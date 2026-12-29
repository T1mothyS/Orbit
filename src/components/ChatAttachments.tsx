import { useEffect, useRef, useState, type RefObject } from 'react';
import { Paperclip, X, FileText } from 'lucide-react';
import { Button, IconButton, Input } from '../ui';
import { chatFileAccept, type ChatFile } from '../hooks/useChatAttachments';
import { useAuth } from '../hooks/useAuth';
import { accountRequest } from '../services/session';
import { attachmentBlob } from '../services/chat-attachments';

function FileName({ name }: { name: string }) {
  const chars = Array.from(name);
  if (chars.length <= 14) return <strong>{name}</strong>;
  return <details className="file-name">
    <summary aria-label={'文件名 '+name}>{chars.slice(0, 5).join('')}…{chars.slice(-8).join('')}</summary>
    <div>{name}</div>
  </details>;
}

function ChatThumbnail({ file }: { file: ChatFile }) {
  const { token } = useAuth();
  const [url, setUrl] = useState('');
  const { id, source, mime, state } = file;
  useEffect(() => {
    setUrl('');
    if (!mime.startsWith('image/')) return;
    const controller = new AbortController();
    const request = accountRequest(token, controller.signal);
    let allocated = '';
    const show = (blob: Blob) => {
      request.assertCurrent();
      allocated = URL.createObjectURL(blob);
      setUrl(allocated);
    };
    if (source) void Promise.resolve(source).then(show).catch(() => undefined);
    else if (state === 'ready') void attachmentBlob(id, request).then(show).catch(() => undefined);
    return () => {
      controller.abort();
      if (allocated) URL.revokeObjectURL(allocated);
    };
  }, [id, source, mime, state === 'ready', token]);
  return url ? <img src={url} alt="" /> : <FileText size={20} aria-hidden="true" />;
}

export function ChatAttachmentCard({ file }: { file: ChatFile }) {
  const { token } = useAuth();
  const pending = useRef<AbortController | null>(null);
  const [error, setError] = useState('');
  useEffect(() => () => pending.current?.abort(), [token, file.id]);
  const download = async () => {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    const request = accountRequest(token, controller.signal);
    setError('');
    try {
      const blob = await attachmentBlob(file.id, request);
      request.assertCurrent();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = file.name;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : '下载失败');
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  };
  return <div className="orbit-file-card">
    <ChatThumbnail file={file} />
    <div><FileName name={file.name} /><small>{file.mime.split('/')[1]?.toUpperCase().slice(0, 8)} · {(file.size / 1024).toFixed(1)} KB</small></div>
    <Button variant="quiet" onClick={() => void download()} aria-label={`下载附件 ${file.name}`}>下载</Button>
    {error && <p role="alert">{error}</p>}
  </div>;
}

export function ChatAttachmentComposer({ files, error, upload, remove, retry, disabled, inputRef, showAddButton = true }: {
  files: ChatFile[];
  error: string;
  upload: (files: File[]) => Promise<void>;
  remove: (id: string) => Promise<void>;
  retry: (id: string) => Promise<void>;
  disabled?: boolean;
  inputRef?: RefObject<HTMLInputElement>;
  showAddButton?: boolean;
}) {
  const localInput = useRef<HTMLInputElement>(null);
  const input = inputRef || localInput;
  return <>
    <Input ref={input} type="file" hidden disabled={disabled} multiple accept={chatFileAccept} onChange={event => {
      const selected = Array.from(event.target.files || []);
      event.target.value = '';
      void upload(selected);
    }} />
    {(showAddButton || files.length > 0 || error) && <div className="orbit-attachments-composer">
      {showAddButton && <Button variant="quiet" disabled={disabled || files.length >= 3} onClick={() => input.current?.click()} aria-label="添加图片或文件" leadingIcon={<Paperclip size={15} aria-hidden="true" />}>附件</Button>}
      {files.map(file => <div className="orbit-draft-file" key={file.id}>
        <ChatThumbnail file={file} />
        <div><FileName name={file.name} />
          <small role={!file.removing && file.error ? 'alert' : undefined}>{file.removing ? '移除中…' : file.state === 'uploading' ? `上传 ${file.progress || 0}%` : file.state === 'processing' ? '处理中…' : file.state === 'ready' ? '待发送' : file.state === 'failed' ? '解析失败' : file.error || '上传失败'}</small>
        </div>
        {!file.removing && ['failed', 'local-failed'].includes(file.state) && <Button variant="quiet" disabled={disabled} onClick={() => void retry(file.id)}>重试</Button>}
        <IconButton variant="quiet" disabled={disabled || file.removing} label={`移除附件 ${file.name}`} onClick={() => void remove(file.id)}><X size={16} aria-hidden="true" /></IconButton>
      </div>)}
      {error && <p role="alert" className="orbit-inline-error">{error}</p>}
    </div>}
  </>;
}
