import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { useSnapshotRead } from '../../../hooks/useSnapshotRead';
import { readScheduleCatalog, readScheduleModel, saveScheduleModel } from '../../../services/schedule-model';
import { Button, InlineNotice, IconButton, Tooltip } from '../../../ui';
import { uncertainWrite } from '../../../utils/writeRecovery';
import { SettingsPicker } from '../SettingsPicker';
import { SettingRow } from '../SettingFields';
import { useSettingsActive, useSettingsFeedback, useSettingsRequest, useSettingsState } from '../SettingsState';
import type { SettingsAuthHeaders } from '../types';

const presets = [
  { id: 'glm-5.1', name: 'GLM 5.1（推荐）' },
  { id: 'glm-4', name: 'GLM 4' },
  { id: 'deepseek-v3', name: 'DeepSeek V3' },
  { id: 'kimi-k2', name: 'Kimi K2' },
  { id: 'qwen2.5', name: 'Qwen 2.5' },
];

export function ModelSettings(_props: { authHeaders: SettingsAuthHeaders }) {
  const request = useSettingsRequest();
  const { request: write } = useSettingsState();
  const active = useSettingsActive();
  const feedback = useSettingsFeedback();
  const [choosing, setChoosing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const saveLock = useRef(false);
  const manualRefresh = useRef(false);
  const readSelection = useCallback((signal: AbortSignal) =>
    active ? readScheduleModel(request, signal) : Promise.resolve(null), [active, request]);
  const readOptions = useCallback((signal: AbortSignal) => {
    const refresh = manualRefresh.current;
    manualRefresh.current = false;
    return active ? readScheduleCatalog(request, refresh, signal) : Promise.resolve(null);
  }, [active, request]);
  const preference = useSnapshotRead(readSelection);
  const catalog = useSnapshotRead(readOptions);
  const selected = preference.data;
  const models = catalog.data?.length ? catalog.data : presets;
  const options = !selected || models.some(item => item.id === selected)
    ? models : [...models, { id: selected, name: selected }];
  const current = options.find(item => item.id === selected);
  const locked = saving || preference.loading || !selected || !!preference.error;
  const message = catalog.error ? catalog.data?.length && catalog.lastRead
    ? '模型列表未更新。仍显示上次读取的列表（' + catalog.lastRead.toLocaleString('zh-CN', { hour12: false }) + '）。'
    : '暂时无法读取模型列表。以下为预设和当前选择。'
    : catalog.data?.length === 0 ? '服务未列出模型。以下为预设和当前选择。' : '';

  // A save can finish after leaving and reopening this category. The old
  // reader would replace the new selection with a snapshot it cannot use.
  const activeRead = useRef<typeof preference.load>();
  const entry = useRef<HTMLElement>(null);
  const retryButton = useRef<HTMLButtonElement>(null);
  const retryFocus = useRef(false);
  useLayoutEffect(() => {
    if (!active) { setChoosing(false); return; }
    activeRead.current = preference.load;
    return () => { activeRead.current = undefined; };
  }, [active, preference.load]);
  useLayoutEffect(() => {
    if (!active || choosing) retryFocus.current = false;
    if (!retryFocus.current || preference.loading) return;
    retryFocus.current = false;
    if (document.activeElement === document.body) {
      (preference.error ? retryButton.current : entry.current)?.focus();
    }
  }, [active, choosing, preference.loading, preference.error]);

  async function refreshModels() {
    if (catalog.loading || saveLock.current) return;
    manualRefresh.current = true;
    const updated = await catalog.load();
    if (updated?.length) feedback.success('模型列表已刷新');
  }

  async function select(model: string) {
    if (locked || catalog.loading || !preference.isCurrent() || saveLock.current) return;
    if (model === selected) { setChoosing(false); setSaveError(''); return; }
    saveLock.current = true;
    setSaving(true);
    setSaveError('');
    try {
      await saveScheduleModel(write, model);
      if (activeRead.current !== preference.load) {
        await activeRead.current?.();
      } else if (preference.update(() => model)) {
        setChoosing(false);
        feedback.success('AI 模型已保存');
      }
    } catch (reason) {
      const failure = reason instanceof Error ? reason.message : '模型保存失败';
      if (uncertainWrite(reason)) {
        const read = activeRead.current;
        const actual = await read?.();
        if (actual === model) {
          setChoosing(false);
          if (read === preference.load) feedback.success('已核对当前日程模型');
        } else if (actual || !read) {
          setSaveError(failure + '。请确认当前日程模型。');
        }
      } else setSaveError(failure);
    } finally {
      saveLock.current = false;
      setSaving(false);
    }
  }

  const retry = preference.error && <div className="settings-status" role="alert">
    {preference.error}
    <Button ref={retryButton} variant="quiet" onClick={() => {
      retryFocus.current = !choosing;
      void preference.load();
    }}>重试模型设置</Button>
  </div>;
  return <>
    <SettingRow ref={entry} id="setting-ai-ixhew3" label="日程解析模型" aria-label="日程 AI 模型"
      description="识别和整理日程，对话模型单独选择。" aria-haspopup="dialog"
      value={preference.error ? '读取失败' : preference.loading ? '读取中…' : current?.name || '未选择'}
      disabled={locked} onPress={() => { setSaveError(''); setChoosing(true); }} />
    {!choosing && retry}
    {!choosing && saveError && <InlineNotice tone="danger" title={saveError} />}
    {active && choosing && <SettingsPicker title="日程 AI 模型" placeholder="搜索日程模型"
      onClose={() => { setChoosing(false); setSaveError(''); }}
      busy={saving} selected={selected ? ['workbuddy', selected] : undefined}
      groups={[{ id: 'workbuddy', name: 'WorkBuddy', options: options.map(item => ({
        ...item, disabled: locked || catalog.loading,
      })) }]}
      onSelect={(_, id) => void select(id)}
      header={<Tooltip content="刷新模型列表">
        <IconButton variant="quiet" label="刷新模型列表" loading={catalog.loading}
          disabled={catalog.loading || saving} onClick={() => void refreshModels()}><RefreshCw size={16} /></IconButton>
      </Tooltip>}>
      {retry}
      {preference.loading && <p role="status">正在核对当前日程模型…</p>}
      {saveError && <InlineNotice tone="danger" title={saveError} />}
      {message && <InlineNotice tone={catalog.error ? 'danger' : 'warning'} title={message} />}
    </SettingsPicker>}
  </>;
}
