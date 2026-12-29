import type { useKnowledgePreference } from '../hooks/useKnowledgePreference';
import { Badge, IconButton, InlineNotice, ReadFailure, SurfaceButton } from '../ui';
import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Bell, BookOpen, ChevronRight, Paperclip, SlidersHorizontal, X } from 'lucide-react';
import { useOverlayBackStack } from '../hooks/useOverlayBackStack';
import { useSheetSwipeDismiss } from '../hooks/useMobileGesture';
import { useDialogLifecycle } from '../hooks/useDialogLifecycle';
import type { useAiSelection } from '../hooks/useAiSelection';

export function OrbitComposerMenu({ ai, onClose, onAttach, onSelectModel, busy, attachmentsDisabled, knowledge, noteMode = false }: {
  ai: ReturnType<typeof useAiSelection>; onClose: () => void; onAttach: () => void;
  onSelectModel: () => void;
  busy: boolean; attachmentsDisabled: boolean;
  knowledge: ReturnType<typeof useKnowledgePreference>;
  noteMode?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null), surface = useRef<HTMLElement>(null);
  useDialogLifecycle(dialog, true, '#orbit-composer-menu-title');
  const [closing, setClosing] = useState(false);
  const close = () => {
    if (closing) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || window.matchMedia('(min-width: 768px)').matches) onClose();
    else setClosing(true);
  };
  useOverlayBackStack(true, dialog, () => { if (!busy) close(); });
  useSheetSwipeDismiss({ open: true, surface, layer: dialog, backdrop: dialog, dismiss: onClose, blocked: () => busy || closing });
  const selected = ai.models.find(model => model.id === ai.model);
  return createPortal(<dialog ref={dialog} className={`orbit-dialog-viewport orbit-composer-overlay${closing ? ' is-closing' : ''}`} aria-labelledby="orbit-composer-menu-title"
    onCancel={event => { event.preventDefault(); event.stopPropagation(); close(); }} onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <section ref={surface} className="orbit-composer-menu" onAnimationEnd={event => { if (closing && event.target === event.currentTarget) onClose(); }}>
      <header>
        <h2 id="orbit-composer-menu-title" tabIndex={-1}>更多功能</h2>
        <IconButton variant="quiet" label="关闭更多功能" onClick={close}><X size={18} /></IconButton>
      </header>
      <div className="orbit-composer-menu-body">
        <div className="orbit-composer-tools">
          <SurfaceButton className="orbit-composer-tool-row" disabled={attachmentsDisabled} onClick={onAttach}>
            <Paperclip size={20} aria-hidden="true" /><span>{noteMode ? '插入图片' : '图片与文件'}</span><ChevronRight size={16} aria-hidden="true" />
          </SurfaceButton>
          {!noteMode && <>
            <SurfaceButton className="orbit-composer-tool-row" aria-pressed={knowledge.busy ? undefined : knowledge.value}
              aria-disabled={knowledge.busy || knowledge.value === undefined || undefined}
              onKeyDown={event => { if (event.repeat && event.key === 'Enter') event.preventDefault(); }}
              onClick={event => { if (event.detail < 2) void knowledge.change(!knowledge.value); }}>
              <BookOpen size={20} aria-hidden="true" /><span>自动检索知识库</span>
              <Badge tone={knowledge.value && !knowledge.busy ? 'success' : 'neutral'}>
                {knowledge.busy ? '核对中' : knowledge.value === undefined ? '未确认' : knowledge.value ? '已开启' : '已关闭'}
              </Badge>
            </SurfaceButton>
            {knowledge.error && <ReadFailure message={knowledge.error} onRetry={knowledge.retry} />}
            {knowledge.failure && <InlineNotice tone="danger" title={knowledge.failure} />}
            <SurfaceButton className="orbit-composer-tool-row" onClick={onSelectModel}>
              <SlidersHorizontal size={20} aria-hidden="true" /><span>切换模型</span>
              <small>{ai.loading ? '正在读取模型…' : selected?.name || '选择模型'}</small><ChevronRight size={16} aria-hidden="true" />
            </SurfaceButton>
          </>}
          <SurfaceButton className="orbit-composer-tool-row" onClick={() => {
            onClose(); window.dispatchEvent(new CustomEvent('orbit:open-settings', { detail: 'notifications' }));
          }}><Bell size={20} aria-hidden="true" /><span>通知设置</span><ChevronRight size={16} aria-hidden="true" /></SurfaceButton>
        </div>
      </div>
    </section>
  </dialog>, document.body);
}
