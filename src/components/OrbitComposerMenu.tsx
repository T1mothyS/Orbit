import { Badge, IconButton, SurfaceButton, TextLink } from '../ui';
import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, ArrowRight, Bell, BookOpen, ChevronRight, Paperclip, RefreshCw, SlidersHorizontal, X } from 'lucide-react';
import { useOverlayBackStack } from '../hooks/useOverlayBackStack';
import { useSheetSwipeDismiss } from '../hooks/useMobileGesture';
import { useDialogLifecycle } from '../hooks/useDialogLifecycle';
import type { useAiSelection } from '../hooks/useAiSelection';
import { AiModelPicker } from './AiModelPicker';

export function OrbitComposerMenu({ ai, onClose, onAttach, busy, attachmentsDisabled, autoKnowledge, onKnowledge, noteMode = false, initialView = 'tools', settingsReturnTo }: {
  ai: ReturnType<typeof useAiSelection>; onClose: () => void; onAttach: () => void;
  busy: boolean; attachmentsDisabled: boolean;
  autoKnowledge:boolean;onKnowledge:(value:boolean)=>void;
  noteMode?: boolean; initialView?: 'tools' | 'models'; settingsReturnTo: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null), surface = useRef<HTMLElement>(null);
  useDialogLifecycle(dialog);
  const [view, setView] = useState(initialView);
  const [closing, setClosing] = useState(false);
  const close = () => {
    if (closing) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || window.matchMedia('(min-width: 768px)').matches) onClose();
    else setClosing(true);
  };
  useLayoutEffect(() => { dialog.current?.querySelector<HTMLElement>('#orbit-composer-menu-title')?.focus(); }, [view]);
  useOverlayBackStack(true, dialog, () => { if (!busy) close(); });
  useSheetSwipeDismiss({ open: true, surface, layer: dialog, backdrop: dialog, dismiss: onClose, blocked: () => busy || closing });
  const selected = ai.models.find(model => model.id === ai.model);
  return createPortal(<dialog ref={dialog} className={`orbit-dialog-viewport orbit-composer-overlay${closing ? ' is-closing' : ''}`} data-view={view} aria-labelledby="orbit-composer-menu-title"
    onCancel={event => { event.preventDefault(); event.stopPropagation(); close(); }} onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <section ref={surface} className="orbit-composer-menu" onAnimationEnd={event => { if (closing && event.target === event.currentTarget) onClose(); }}>
      <header>{view === 'models' && initialView === 'tools' && <button type="button" aria-label="返回更多功能" onClick={() => setView('tools')}><ArrowLeft size={18} /></button>}
        <h2 id="orbit-composer-menu-title" tabIndex={-1}>{view === 'tools' ? '更多功能' : '切换模型'}</h2>
        {view === 'models' && <IconButton variant="quiet" disabled={ai.loading || ai.saving}
          label={ai.saveError ? '重试保存偏好' : '刷新模型目录'} onClick={() => void ai.retry()}><RefreshCw size={18} aria-hidden="true" /></IconButton>}
        <IconButton variant="quiet" label={view === 'models' ? '关闭模型选择' : '关闭更多功能'} onClick={close}><X size={18} /></IconButton></header>
      <div className="orbit-composer-menu-body">
        {view === 'tools' ? <div className="orbit-composer-tools">
          <SurfaceButton className="orbit-composer-tool-row" disabled={attachmentsDisabled} onClick={onAttach}>
            <Paperclip size={20} aria-hidden="true" /><span>{noteMode ? '插入图片' : '图片与文件'}</span><ChevronRight size={16} aria-hidden="true" />
          </SurfaceButton>
          {!noteMode && <>
            <SurfaceButton className="orbit-composer-tool-row" aria-pressed={autoKnowledge} onClick={() => onKnowledge(!autoKnowledge)}>
              <BookOpen size={20} aria-hidden="true" /><span>自动检索知识库</span><Badge tone={autoKnowledge ? 'success' : 'neutral'}>{autoKnowledge ? '已开启' : '已关闭'}</Badge>
            </SurfaceButton>
            <SurfaceButton className="orbit-composer-tool-row" onClick={() => setView('models')}>
              <SlidersHorizontal size={20} aria-hidden="true" /><span>切换模型</span>
              <small>{ai.loading ? '正在读取模型…' : selected?.name || '选择模型'}</small><ChevronRight size={16} aria-hidden="true" />
            </SurfaceButton>
          </>}
          <SurfaceButton className="orbit-composer-tool-row" onClick={() => {
            onClose(); window.dispatchEvent(new CustomEvent('orbit:open-settings', { detail: 'notifications' }));
          }}><Bell size={20} aria-hidden="true" /><span>通知设置</span><ChevronRight size={16} aria-hidden="true" /></SurfaceButton>
        </div> : <AiModelPicker ai={ai} busy={busy || closing} settingsReturnTo={settingsReturnTo} onChosen={close} />}
      </div>
      {view === 'models' && <footer className="orbit-model-footer">
        <TextLink to="/settings/ai" state={{ settingsReturnTo }}>管理 API 连接与费用 <ArrowRight size={15} aria-hidden="true" /></TextLink>
      </footer>}
    </section>
  </dialog>, document.body);
}
