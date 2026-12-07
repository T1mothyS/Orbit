import { Badge, Select, SurfaceButton } from '../ui';
import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, Bell, BookOpen, ChevronRight, Paperclip, SlidersHorizontal, X } from 'lucide-react';
import { useOverlayBackStack } from '../hooks/useOverlayBackStack';
import { useSheetSwipeDismiss } from '../hooks/useMobileGesture';
import { useDialogLifecycle } from '../hooks/useDialogLifecycle';
import type { useAiSelection } from '../hooks/useAiSelection';
import { AiProviderSelect } from './AiProviderSelect';

export function OrbitComposerMenu({ ai, onClose, onAttach, busy, attachmentsDisabled, autoKnowledge, onKnowledge, noteMode = false, initialView = 'tools' }: {
  ai: ReturnType<typeof useAiSelection>; onClose: () => void; onAttach: () => void;
  busy: boolean; attachmentsDisabled: boolean;
  autoKnowledge:boolean;onKnowledge:(value:boolean)=>void;
  noteMode?: boolean; initialView?: 'tools' | 'models';
}) {
  const dialog = useRef<HTMLDialogElement>(null), surface = useRef<HTMLElement>(null);
  useDialogLifecycle(dialog);
  const [view, setView] = useState(initialView);
  const [closing, setClosing] = useState(false);
  const close = () => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) onClose();
    else setClosing(true);
  };
  useLayoutEffect(() => { dialog.current?.querySelector<HTMLElement>('#orbit-composer-menu-title')?.focus(); }, [view]);
  useOverlayBackStack(true, dialog, () => { if (!busy) close(); });
  useSheetSwipeDismiss({ open: true, surface, layer: dialog, backdrop: dialog, dismiss: onClose, blocked: () => busy || closing });
  const selected = ai.models.find(model => model.id === ai.model);
  return createPortal(<dialog ref={dialog} className={`orbit-dialog-viewport orbit-composer-overlay${closing ? ' is-closing' : ''}`} aria-labelledby="orbit-composer-menu-title"
    onCancel={event => { event.preventDefault(); event.stopPropagation(); close(); }} onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <section ref={surface} className="orbit-composer-menu" onAnimationEnd={event => { if (closing && event.target === event.currentTarget) onClose(); }}>
      <header>{view !== 'tools' && <button type="button" aria-label="返回更多功能" onClick={() => setView('tools')}><ArrowLeft size={18} /></button>}
        <h2 id="orbit-composer-menu-title" tabIndex={-1}>{view === 'tools' ? '更多功能' : '模型设置'}</h2>
        <button type="button" aria-label="关闭更多功能" onClick={close}><X size={18} /></button></header>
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
              <SlidersHorizontal size={20} aria-hidden="true" /><span>模型设置</span>
              <small>{ai.loading ? '正在读取模型…' : selected?.name || ai.model || '选择或连接模型'}</small><ChevronRight size={16} aria-hidden="true" />
            </SurfaceButton>
          </>}
          <SurfaceButton className="orbit-composer-tool-row" onClick={() => {
            onClose(); window.dispatchEvent(new CustomEvent('orbit:open-settings', { detail: 'notifications' }));
          }}><Bell size={20} aria-hidden="true" /><span>通知设置</span><ChevronRight size={16} aria-hidden="true" /></SurfaceButton>
        </div> : <div className="orbit-composer-models">
          <AiProviderSelect provider={ai.provider} providers={ai.providers} connections={ai.connections} connectionId={ai.connectionId} onConnectionChange={id => void ai.chooseConnection(id)} disabled={busy || ai.loading || ai.saving} onChange={provider => void ai.chooseProvider(provider)} />
          <label htmlFor="orbit-concrete-model">具体模型</label>
          <Select id="orbit-concrete-model" label="具体模型" value={ai.model || null}
            disabled={busy || ai.loading || ai.saving || !ai.models.length}
            options={[
              ...(ai.model && !ai.models.some(model => model.id === ai.model) ? [{ value: ai.model, label: `${ai.model} · 暂不可用`, disabled: true }] : []),
              ...ai.models.map(model => ({ value: model.id, label: model.name })),
            ]} placeholder="请选择模型" onValueChange={value => { if (value) void ai.chooseModel(value); }} />
          {(ai.loading || ai.saving) && <p role="status">{ai.loading ? '正在读取模型目录…' : '正在保存偏好…'}</p>}
          {(ai.error || ai.saveError) && <p className="orbit-inline-error" role="alert">{ai.error || ai.saveError}</p>}
          <button type="button" className="secondary-button" disabled={ai.loading || ai.saving} onClick={() => void ai.retry()}>{ai.saveError ? '重试保存偏好' : '重新读取模型'}</button>
          <small>Orbit 会记住这次选择。模型停止提供时，可以换一个模型。</small>
          {ai.provider === 'chatgpt' && <a href="https://chatgpt.com/#settings" target="_blank" rel="noopener noreferrer">管理 ChatGPT 套餐使用</a>}
        </div>}
      </div>
    </section>
  </dialog>, document.body);
}
