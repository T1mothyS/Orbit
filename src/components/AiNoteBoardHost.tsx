import { useCallback, useEffect, useState } from 'react';
import { getStoredAuthHeaders, useAuth } from '../hooks/useAuth';
import { usePageRequest } from '../hooks/usePageRequest';
import { useSnapshotRead } from '../hooks/useSnapshotRead';
import { requestJson } from '../services/json-client';
import { editedNote, readNoteItems } from '../services/note-list';
import { saveComposerNotes } from '../services/quick-note';
import { definiteRejection, uncertainWrite, unknownWrite } from '../utils/writeRecovery';
import { NoteBoard, type NoteItem } from './NoteBoard';
import { NOTE_IMAGE_MAX_BYTES, NOTE_IMAGE_MAX_COUNT, NOTE_IMAGES_MAX_BYTES, NOTE_IMAGE_TYPES, type NoteImage } from '../utils/note-images';
import { removeUnboundNoteImage, uploadNoteImage } from '../utils/note-image-client';

async function readJsonResponse(response: Response): Promise<any> {
  const raw = await response.text();
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    const contentType = response.headers.get('content-type') || '未知类型';
    const preview = raw.replace(/\s+/g, ' ').slice(0, 120);
    throw new Error(`服务返回了非 JSON 内容（${contentType}）：${preview || '空响应'}。请检查代理超时或服务状态。`);
  }
}

function normaliseNoteItem(item: NoteItem): NoteItem {
  const optimizationCount = Number(item.optimizationCount);
  const contentRevision = Number(item.contentRevision);
  return {
    ...item,
    images: Array.isArray(item.images) ? item.images : [],
    isOptimized: item.isOptimized === true || Number(item.isOptimized) === 1,
    optimizationCount: Number.isInteger(optimizationCount) && optimizationCount >= 0 ? optimizationCount : 0,
    contentRevision: Number.isInteger(contentRevision) && contentRevision >= 0 ? contentRevision : 0,
  };
}

export interface AiNoteBoardController {
  notes: NoteItem[];
  loading: boolean;
  readError: string;
  lastRead?: Date;
  retry: () => void;
  initialNoteId?: string;
  error: string | null;
  drawerOpen: boolean;
  pendingCount: number;
  toggleDrawer: () => void;
  closeDrawer: () => void;
  createNote: (content: string, imageIds?: string[], saveAsOne?: boolean) => Promise<void>;
  toggleCompleted: (note: NoteItem) => Promise<void>;
  edit: (note: NoteItem, content: string, images: NoteImage[]) => Promise<void>;
  addImages: (note: NoteItem, files: File[]) => Promise<NoteItem>;
  changeColor: (note: NoteItem, color: NoteItem['color']) => Promise<void>;
  merge: (source: NoteItem, target: NoteItem) => Promise<void>;
  optimize: (note: NoteItem, signal?: AbortSignal) => Promise<NoteItem>;
  revertOptimization: (note: NoteItem, signal?: AbortSignal) => Promise<NoteItem>;
}

const emptyNotes: NoteItem[] = [];

interface UseAiNoteBoardOptions {
  initialNoteId?: string;
}

export function useAiNoteBoard({ initialNoteId }: UseAiNoteBoardOptions): AiNoteBoardController {
  const { isAuthenticated, authHeaders } = useAuth();
  const request = usePageRequest();
  const read = useCallback((signal: AbortSignal) => isAuthenticated
    ? readNoteItems(request, AbortSignal.any([signal, AbortSignal.timeout(15_000)]))
    : Promise.resolve([]), [isAuthenticated, request]);
  const { data: notes = emptyNotes, load, update: setNotes, loading, error: readError, lastRead } = useSnapshotRead(read);
  const [error, setError] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(() => (
    typeof window !== 'undefined' && window.matchMedia('(min-width: 1101px)').matches
  ));

  useEffect(() => {
    const desktop = window.matchMedia('(min-width: 1101px)');
    const collapse = () => { if (!desktop.matches) setDrawerOpen(false); };
    desktop.addEventListener('change', collapse);
    return () => desktop.removeEventListener('change', collapse);
  }, []);

  useEffect(() => {
    if (initialNoteId) setDrawerOpen(true);
  }, [initialNoteId]);

  useEffect(() => {
    const refresh = () => { void load(); };
    window.addEventListener('orbit:notes-change', refresh);
    return () => window.removeEventListener('orbit:notes-change', refresh);
  }, [load]);

  const acceptUpdate = useCallback((id: string, item: NoteItem) => {
    setNotes(previous => previous.map(previousItem => previousItem.id === id ? item : previousItem));
    setError(null);
    return item;
  }, [setNotes]);

  const updateNote = useCallback(async (id: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<NoteItem> => {
    const response = await fetch(`/api/note-items/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify(body),
      signal,
    });
    const data = await readJsonResponse(response);
    if (!response.ok || !data.item) throw new Error(data.error || '更新记事失败');
    return acceptUpdate(id, normaliseNoteItem(data.item));
  }, [authHeaders, acceptUpdate]);

  const toggleCompleted = useCallback(async (note: NoteItem) => {
    try {
      await updateNote(note.id, { completed: !note.completed });
    } catch (toggleError) {
      setError(toggleError instanceof Error ? toggleError.message : '更新记事失败');
      throw toggleError;
    }
  }, [updateNote]);

  const edit = useCallback(async (note: NoteItem, content: string, images: NoteImage[]) => {
    const imagePlacements = images.map(({ id, textOffset }) => ({ id, textOffset }));
    request.assertCurrent();
    let item: NoteItem;
    try {
      // Let an already dispatched edit finish independently of closing the drawer.
      const result = await requestJson(`/api/note-items/${encodeURIComponent(note.id)}`, {
        method: 'PATCH', headers: authHeaders(), signal: AbortSignal.timeout(30_000),
        body: { content, imagePlacements, expectedContent: note.content, expectedRevision: note.contentRevision },
        fallback: '保存记事失败',
      });
      item = editedNote(result, note, content, images);
    } catch (cause) {
      request.assertCurrent();
      if (!definiteRejection(cause)) {
        void load();
        throw unknownWrite(cause);
      }
      if (cause.status === 404 || cause.status === 409) void load();
      throw cause;
    }
    request.assertCurrent();
    acceptUpdate(note.id, item);
  }, [request, authHeaders, load, acceptUpdate]);

  const addImages = useCallback(async (note: NoteItem, files: File[]) => {
    if (!files.length || files.some(file => !NOTE_IMAGE_TYPES.some(mime => mime === file.type) || !file.size || file.size > NOTE_IMAGE_MAX_BYTES)) {
      throw new Error('请拖入 10MB 以内的 JPEG、PNG 或 WebP 图片');
    }
    if (note.images.length + files.length > NOTE_IMAGE_MAX_COUNT || [...note.images, ...files].reduce((sum, file) => sum + file.size, 0) > NOTE_IMAGES_MAX_BYTES) {
      throw new Error('每条记事最多 3 张图片，合计不超过 20MB');
    }
    const authorization = getStoredAuthHeaders().Authorization;
    const checkAccount = () => {
      if (!authorization || getStoredAuthHeaders().Authorization !== authorization) throw new Error('账号已切换，请重新拖放图片');
    };
    const uploaded: NoteImage[] = [];
    try {
      for (const file of files) {
        checkAccount();
        uploaded.push(await uploadNoteImage(file));
      }
      checkAccount();
      const item = await updateNote(note.id, {
        imageIds: [...note.images, ...uploaded].map(image => image.id),
        expectedRevision: note.contentRevision,
      });
      checkAccount();
      return item;
    } catch (error) {
      if (getStoredAuthHeaders().Authorization === authorization) {
        await Promise.allSettled(uploaded.map(removeUnboundNoteImage));
      }
      throw error;
    }
  }, [updateNote]);

  const changeColor = useCallback(async (note: NoteItem, color: NoteItem['color']) => {
    try {
      await updateNote(note.id, { color });
    } catch (colorError) {
      setError(colorError instanceof Error ? colorError.message : '更新记事颜色失败');
      throw colorError;
    }
  }, [updateNote]);

  const merge = useCallback(async (source: NoteItem, target: NoteItem) => {
    try {
      const response = await fetch(`/api/note-items/${encodeURIComponent(source.id)}/merge`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ targetId: target.id }),
      });
      const data = await readJsonResponse(response);
      if (!response.ok || !data.source || !data.target) throw new Error(data.error || '合并记事失败');
      const mergedSource = normaliseNoteItem(data.source);
      const mergedTarget = normaliseNoteItem(data.target);
      setNotes(previous => previous.map(item => (
        item.id === mergedSource.id ? mergedSource : item.id === mergedTarget.id ? mergedTarget : item
      )));
      setError(null);
    } catch (mergeError) {
      setError(mergeError instanceof Error ? mergeError.message : '合并记事失败');
      throw mergeError;
    }
  }, [authHeaders, setNotes]);

  const createNote = useCallback(async (content: string, imageIds: string[] = [], saveAsOne = false) => {
    try {
      const created = await saveComposerNotes(request, content, imageIds, saveAsOne);
      const ids = new Set(created.map(note => note.id));
      setNotes(previous => [...created, ...previous.filter(note => !ids.has(note.id))]);
      setError(null);
    } catch (cause) {
      // Reload the board for comparison without repeating the write.
      if (uncertainWrite(cause)) void load();
      throw cause;
    }
  }, [request, setNotes, load]);

  const toggleDrawer = useCallback(() => setDrawerOpen(open => !open), []);
  const closeDrawer = useCallback(() => setDrawerOpen(false), []);
  const optimize = useCallback(async (note: NoteItem, signal?: AbortSignal): Promise<NoteItem> => {
    try {
      const response = await fetch(`/api/note-items/${encodeURIComponent(note.id)}/optimize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ expectedContent: note.content, expectedRevision: note.contentRevision }),
        signal,
      });
      const data = await readJsonResponse(response);
      if (!response.ok || !data.item) throw new Error(data.error || 'AI 优化失败，请重试');
      const item = normaliseNoteItem(data.item);
      setNotes(previous => previous.map(previousItem => previousItem.id === item.id ? item : previousItem));
      setError(null);
      return item;
    } catch (error) {
      if (!signal?.aborted) setError(error instanceof Error ? error.message : 'AI 优化失败，请重试');
      throw error;
    }
  }, [authHeaders, setNotes]);
  const revertOptimization = useCallback(async (note: NoteItem, signal?: AbortSignal): Promise<NoteItem> => {
    try {
      const response = await fetch(`/api/note-items/${encodeURIComponent(note.id)}/revert-optimization`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ expectedContent: note.content, expectedRevision: note.contentRevision }),
        signal,
      });
      const data = await readJsonResponse(response);
      if (!response.ok || !data.item) throw new Error(data.error || '撤回优化失败，请重试');
      const item = normaliseNoteItem(data.item);
      setNotes(previous => previous.map(previousItem => previousItem.id === item.id ? item : previousItem));
      setError(null);
      return item;
    } catch (error) {
      if (!signal?.aborted) setError(error instanceof Error ? error.message : '撤回优化失败，请重试');
      throw error;
    }
  }, [authHeaders, setNotes]);

  return {
    notes,
    loading,
    readError,
    lastRead,
    retry: load,
    initialNoteId,
    error,
    drawerOpen,
    pendingCount: loading || readError ? 0 : notes.filter(note => !note.completed).length,
    toggleDrawer,
    closeDrawer,
    createNote,
    toggleCompleted,
    edit,
    addImages,
    changeColor,
    merge,
    optimize,
    revertOptimization,
  };
}

export function AiNoteBoardHost({ controller, aiBusy = false }: {
  controller: AiNoteBoardController;
  aiBusy?: boolean;
}) {
  const { user } = useAuth();
  return (
    <>
      <NoteBoard
        key={user?.id}
        id="ai-note-board"
        notes={controller.notes}
        loading={controller.loading}
        error={controller.error}
        initialNoteId={controller.initialNoteId}
        readError={controller.readError}
        lastRead={controller.lastRead}
        onRetry={controller.retry}
        aiBusy={aiBusy}
        drawerOpen={controller.drawerOpen}
        onCloseDrawer={controller.closeDrawer}
        onToggleCompleted={controller.toggleCompleted}
        onEdit={controller.edit}
        onAddImages={controller.addImages}
        onColorChange={controller.changeColor}
        onMerge={controller.merge}
        onOptimize={controller.optimize}
        onRevertOptimization={controller.revertOptimization}
      />
    </>
  );
}
