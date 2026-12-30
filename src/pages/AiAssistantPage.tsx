import { InlineDraftScope, useInlineDrafts } from '../hooks/useInlineDraft';
import { useUnsavedContext } from '../hooks/useUnsavedContext';
import { uncertainWrite } from '../utils/writeRecovery';
import { Eraser, PanelLeft, StickyNote } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { AiNoteBoardHost, useAiNoteBoard } from '../components/AiNoteBoardHost';
import { AiSchedulePanel, type AiSchedulePanelHandle } from '../components/AiSchedulePanel';
import { IconButton, Tooltip, useActionConfirmation } from '../ui';

import { OrbitScheduleEditor } from '../components/OrbitScheduleEditor';

// App redirects these old links before it renders the assistant page.
function assistantDestination(path: string, search: string) {
  if (path !== '/assistant') return path;
  const params = new URLSearchParams(search);
  if (params.has('settings')) return '/settings';
  return params.get('tool') === 'email-import' ? '/import' : path;
}

export function AiAssistantPage() {
  const [searchParams] = useSearchParams();

  const historyTrigger = useRef<HTMLButtonElement>(null);
  const [wide, setWide] = useState(() => window.matchMedia('(min-width: 900px)').matches);
  const [desktopHistory, setDesktopHistory] = useState(true);
  const [mobileHistory, setMobileHistory] = useState(false);
  useEffect(() => {
    const query = window.matchMedia('(min-width: 900px)');
    const change = () => { setWide(query.matches); setMobileHistory(false); };
    query.addEventListener('change', change);
    return () => query.removeEventListener('change', change);
  }, []);
  const historyOpen = wide ? desktopHistory : mobileHistory;
  function closeHistory() {
    if (wide) {
      setDesktopHistory(false);
      historyTrigger.current?.focus({ preventScroll: true });
    } else setMobileHistory(false);
  }

  const chatPanelRef = useRef<AiSchedulePanelHandle>(null);
  const [scheduleEditor, setScheduleEditor] = useState<{ id: string; edit: boolean } | null>(null);
  const [chatError, setChatError] = useState('');
  const scheduleTrigger = useRef<HTMLElement | null>(null);
  const openSchedule = useCallback((id: string, edit = false) => {
    scheduleTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setScheduleEditor({ id, edit });
  }, []);
  const conversationId = searchParams.get('conversation') || '';
  const onSwitchedFailure = useCallback(() => {
    setChatError('刚才的操作未确认成功，请返回原对话核对，核对前不要重复操作。');
  }, []);
  const confirmation = useActionConfirmation(conversationId);
  const drafts = useInlineDrafts(confirmation,
    '离开当前对话会丢失计划项或速记中未保存的修改。正在保存的内容请回到原对话核对。');
  const boardDrafts = useInlineDrafts(confirmation, drafts.dirty
    ? '离开页面会丢弃记事板和当前对话的计划项或速记中未保存的修改。正在保存的内容请返回原页面核对。'
    : '离开页面会丢弃记事板中未保存的修改。正在保存的内容请返回记事板核对。');
  const openingCreated = useRef(false);
  function leaveConversation(proceed: () => void) {
    // A background read can select the default conversation while the
    // drawer is opening. Only an explicit switch should dismiss it.
    setMobileHistory(false);
    proceed();
  }
  // A new conversation asks before the POST. Only the resulting synchronous
  // selection has already been approved, never a concurrent Back or dock tap.
  function openAfterDiscard(select: () => void) {
    openingCreated.current = true;
    try { leaveConversation(select); } finally { openingCreated.current = false; }
  }
  // The board outlives conversation switches. Ask once for the drafts
  // that will actually be lost, sharing the page's single history guard.
  useUnsavedContext(drafts.dirty || boardDrafts.dirty,
    path => path === '/assistant' && (!drafts.dirty || openingCreated.current),
    (path, proceed) => {
      const owner = path !== '/assistant' && boardDrafts.dirty ? boardDrafts : drafts;
      owner.leave(() => leaveConversation(proceed));
    }, { queryKey: 'conversation', pathForGuard: assistantDestination });
  const [chatState, setChatState] = useState({ hasMessages: false, busy: false, clearDisabled: true });
  const noteBoard = useAiNoteBoard({
    initialNoteId: searchParams.get('note') || undefined,
  });
  const saveNote = useCallback((content: string, imageIds?: string[], saveAsOne?: boolean) => noteBoard.createNote(content, imageIds, saveAsOne), [noteBoard.createNote]);

  const clearKey = `clear:${conversationId}`;
  const clearing = confirmation.busy === clearKey;
  const resetDisabled = !conversationId || drafts.dirty || chatState.clearDisabled || !!confirmation.busy;
  const resetTitle = clearing ? '正在清空…'
    : drafts.dirty ? '清空当前对话（请先保存或取消编辑）' : '清空当前对话';

  return (
    <div className="ai-assistant-page">{confirmation.dialog}
      <div className="ai-assistant-page-main">
        <header className="ai-assistant-topbar">
          <Tooltip content="历史对话"><IconButton ref={historyTrigger} variant="quiet" label="历史对话"
            aria-expanded={historyOpen} aria-controls={wide || historyOpen ? 'orbit-history' : undefined}
            onClick={() => wide ? setDesktopHistory(open => !open) : setMobileHistory(open => !open)}>
            <PanelLeft size={18} aria-hidden="true" />
          </IconButton></Tooltip>
          <div className="ai-assistant-topbar-title">
            <span className="eyebrow">ORBIT</span>
            <strong>个人事务中心</strong>
          </div>

          <div className="ai-assistant-topbar-actions">
            <Tooltip content={resetTitle}><IconButton
              type="button"
              variant="quiet"
              className="ai-workspace-action"
              data-confirm-action={clearKey}
              onClick={() => { void confirmation.run({
                key: clearKey, title: '清空当前对话？', description: '当前对话的历史记录将被清空，此操作无法撤销。', confirmLabel: '清空对话',
                blockRetry: uncertainWrite, onScopeError: onSwitchedFailure,
              }, async () => {
                setChatError('');
                if (!chatPanelRef.current) throw new Error('当前对话尚未就绪，请取消后重新确认。');
                await chatPanelRef.current.clearCurrentConversation(conversationId);
              }); }}
              disabled={resetDisabled}
              label={resetTitle}
              loading={clearing}
            >
              <Eraser size={20} aria-hidden="true" />
            </IconButton></Tooltip>
            <Tooltip content="打开 AI 记事板"><IconButton
              type="button"
              variant="quiet"
              className="ai-workspace-action ai-workspace-note-action"
              onClick={noteBoard.toggleDrawer}
              aria-expanded={noteBoard.drawerOpen}
              aria-controls="ai-note-board"
              aria-pressed={noteBoard.drawerOpen}
              label="打开 AI 记事板"
            >
              <StickyNote size={20} aria-hidden="true" />
              {noteBoard.pendingCount > 0 && <em aria-label={`${noteBoard.pendingCount} 条未完成记事`}>{noteBoard.pendingCount}</em>}
            </IconButton></Tooltip>
          </div>
        </header>
        {chatError && <div className="orbit-error" role="alert">
          <span>{chatError}</span>
          <IconButton label="关闭" variant="quiet" onClick={() => {
            setChatError('');
            historyTrigger.current?.focus({ preventScroll: true });
          }}><span className="orbit-error-symbol" aria-hidden="true">×</span></IconButton>
        </div>}
        <section
          id="ai-panel-content"
          className="ai-assistant-tool-content"
          aria-label="AI 对话"
        >
            <div className="ai-schedule-page">
              <section className="ai-schedule-page-card">
                <InlineDraftScope.Provider value={drafts.register}>
                  <AiSchedulePanel
                    ref={chatPanelRef}
                    onSaveNote={saveNote}
                    onOpenSchedule={openSchedule}
                    confirmation={confirmation}
                    onChatStateChange={setChatState}
                    history={{ wide, open: historyOpen, close: closeHistory, trigger: historyTrigger,
                      openAfterDiscard: drafts.dirty ? openAfterDiscard : undefined }}
                  />
                </InlineDraftScope.Provider>
              </section>
            </div>
        </section>
      </div>
      <InlineDraftScope.Provider value={boardDrafts.register}>
        <AiNoteBoardHost controller={noteBoard} />
      </InlineDraftScope.Provider>
      {scheduleEditor && <OrbitScheduleEditor key={scheduleEditor.id} id={scheduleEditor.id} startEditing={scheduleEditor.edit} returnFocus={scheduleTrigger}
        onClose={() => setScheduleEditor(null)} onSaved={() => { void chatPanelRef.current?.refresh(); }} />}
    </div>
  );
}
