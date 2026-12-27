import { useEffect, useRef, useState, type RefObject } from 'react';
import { IconButton, SurfaceButton } from '../ui';
import { createPortal } from 'react-dom';
import { ArrowLeft, ArrowRight, X } from 'lucide-react';
import { useOverlayBackStack } from '../hooks/useOverlayBackStack';
import { useSheetSwipeDismiss } from '../hooks/useMobileGesture';
import { useDialogLifecycle } from '../hooks/useDialogLifecycle';
import { fetchNoteImage, removeUnboundNoteImage, uploadNoteImage } from '../utils/note-image-client';
import { NOTE_IMAGES_MAX_BYTES, type NoteImage } from '../utils/note-images';
import { copyNoteImage } from '../utils/note-clipboard';

export function NoteImageGallery({ images, editable = false, disabled = false, onChange, loadImage = fetchNoteImage, removeImage = removeUnboundNoteImage, label = '记事图片' }: { images: NoteImage[]; editable?: boolean; disabled?: boolean; onChange?: (images: NoteImage[]) => void; loadImage?: typeof fetchNoteImage; removeImage?: typeof removeUnboundNoteImage; label?: string }) {
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [view, setView] = useState<NoteImage | null>(null);
  const [copyStatus, setCopyStatus] = useState('');
  const dialog = useRef<HTMLDialogElement>(null), surface = useRef<HTMLElement>(null);
  useDialogLifecycle(dialog, !!view);
  const dismiss = () => setView(null);
  useOverlayBackStack(!!view, dialog, dismiss);
  useSheetSwipeDismiss({ open: !!view, surface, layer: dialog, backdrop: dialog, dismiss, fullscreen: true });
  useEffect(() => {
    let active = true; const allocated: string[] = [];
    setError(''); setUrls({});
    images.forEach(image => { void loadImage(image).then(blob => { if (!active) return; const url = URL.createObjectURL(blob); allocated.push(url); setUrls(previous => ({ ...previous, [image.id]: url })); }).catch(reason => { if (active) setError(reason.message); }); });
    return () => { active = false; allocated.forEach(url => URL.revokeObjectURL(url)); };
  }, [images, loadImage]);
  const [activeId, setActiveId] = useState('');
  const index = Math.max(0, images.findIndex(item => item.id === activeId));
  const current = images[index];
  function move(offset: number) {
    const next = [...images];
    next.splice(index, 1);
    next.splice(index + offset, 0, current);
    setActiveId(current.id);
    onChange?.(next);
  }
  return <>{!!images.length && <div className="note-images" data-editable={editable} aria-label={label}>{images.map((image, index) => <div className="note-image" key={image.id}>
    <SurfaceButton className="note-image-preview" aria-current={editable && current.id === image.id ? 'true' : undefined}
      onFocus={() => setActiveId(image.id)} onClick={() => { setActiveId(image.id); setCopyStatus(''); setView(image); }} aria-label={`查看图片 ${index + 1}：${image.name}`} disabled={!urls[image.id]}>{urls[image.id] ? <img src={urls[image.id]} alt={image.name} /> : <span>读取图片…</span>}</SurfaceButton>
  </div>)}</div>}
  {editable && current && <div className="note-shared-actions" role="group" aria-label="调整图片">
    <span aria-live="polite">图片 {index+1} / {images.length}</span>
    <IconButton variant="quiet" disabled={disabled || !index} label={`图片 ${index+1} 前移`} onClick={() => move(-1)}><ArrowLeft size={17}/></IconButton>
    <IconButton variant="quiet" disabled={disabled || index===images.length-1} label={`图片 ${index+1} 后移`} onClick={() => move(1)}><ArrowRight size={17}/></IconButton>
    <IconButton variant="quiet" disabled={disabled} label={`移除图片 ${index+1}`} onClick={() => {
      onChange?.(images.filter(item => item.id!==current.id));
      void removeImage(current).catch(reason => setError(reason.message));
    }}><X size={17}/></IconButton>
  </div>}
  {error && <p className="orbit-inline-error" role="alert">{error}</p>}
  {view && createPortal(<dialog ref={dialog} className="orbit-dialog-viewport note-image-overlay" aria-label={`查看${label}`} onCancel={event => { event.preventDefault(); setView(null); }} onClick={event => { if (event.target === event.currentTarget) setView(null); }}><section ref={surface}><button type="button" aria-label="关闭图片" onClick={() => setView(null)}><X size={20} /></button><img src={urls[view.id]} alt={view.name} /><button type="button" onClick={() => { void copyNoteImage(view, loadImage).then(() => setCopyStatus('已复制图片')).catch(reason => setCopyStatus(reason.message)); }}>复制图片</button>{copyStatus && <p role="status">{copyStatus}</p>}</section></dialog>, document.body)}</>;
}

export function useNoteImageUpload(images: NoteImage[], onChange: (images: NoteImage[]) => void) {
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const locked = useRef(false);
  const add = async (files: File[]) => {
    if (locked.current || !files.length) return;
    locked.current = true; setBusy(true); setError('');
    const next = [...images];
    try {
      if (next.length + files.length > 3 || next.reduce((sum, image) => sum + image.size, 0) + files.reduce((sum, file) => sum + file.size, 0) > NOTE_IMAGES_MAX_BYTES) throw new Error('最多 3 张图片，合计不超过 20MB');
      for (const file of files) { next.push(await uploadNoteImage(file)); onChange([...next]); }
    } catch (reason) { setError(reason instanceof Error ? reason.message : '图片上传失败'); }
    finally { locked.current = false; setBusy(false); }
  };
  return { busy, error, add };
}
export function NoteImageInput({ inputRef, disabled, onFiles }: { inputRef: RefObject<HTMLInputElement>; disabled: boolean; onFiles: (files: File[]) => void }) {
  return <input ref={inputRef} type="file" accept="image/jpeg,image/png,image/webp" multiple hidden disabled={disabled} onChange={event => { onFiles(Array.from(event.target.files || [])); event.target.value = ''; }} />;
}
