import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { CheckCircle2, Circle, Edit3, MoreHorizontal, Trash2 } from 'lucide-react';
import { ActionRow, Button, Dialog, IconButton, Input, Menu, Select, useActionConfirmation } from '../ui';
import { useAuth } from '../hooks/useAuth';
import { usePageRequest } from '../hooks/usePageRequest';
import { useSnapshotRead } from '../hooks/useSnapshotRead';
import { deleteSchedule, setScheduleCompleted } from '../services/schedules';
import { readSuspended, readTaskHistory } from '../services/unscheduled';
import { requestError } from '../utils/request-error';
import { uncertainWrite } from '../utils/writeRecovery';
import { ScheduleEditModal, type ScheduleRefresh } from './calendar/ScheduleEditModal';
import type { Schedule } from './calendar/schedule-types';
import '../styles/unscheduled.css';

function TaskHistory({ id }: { id: string }) {
  const request = usePageRequest();
  const { user } = useAuth();
  const read = useCallback((signal: AbortSignal) => readTaskHistory(request, user?.id ?? '', id, signal),
    [request, user?.id, id]);
  const { data, loading, error, load } = useSnapshotRead(read);
  if (error) return <div role="alert">{error}<Button onClick={() => void load()}>重新读取</Button></div>;
  if (loading || !data) return <p role="status">读取中…</p>;
  return data.length === 0 ? <p>无完成记录；当前状态以待办为准。</p>
    : <>{data.map(item => <p key={item.id}>{item.completedAt}{item.reopenedAt ? '（已重新打开）' : ''}
      {item.note ? '：' + item.note : ''}</p>)}</>;
}

export function UnscheduledTodoDrawer({ onClose }: { onClose: () => void }) {
  const confirmation = useActionConfirmation();
  const request = usePageRequest();
  const read = useCallback((signal: AbortSignal) => readSuspended(request, signal), [request]);
  const { data, load, loading, error, lastRead } = useSnapshotRead(read);
  const searchId = useId();
  const [filter, setFilter] = useState('all');
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  const [editing, setEditing] = useState<Schedule | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [unknown, setUnknown] = useState(false);
  const retry = useRef<HTMLButtonElement>(null);
  const blocked = busy || loading || !!error;
  useEffect(() => { setUnknown(false); }, [lastRead]);
  useEffect(() => {
    if (error || message) retry.current?.scrollIntoView({ block: 'nearest' });
  }, [error, message]);

  const dismissEditor = (refresh?: ScheduleRefresh) => {
    setEditing(null);
    if (refresh) void refreshList(refresh === 'unknown');
  };
  const dismiss = () => {
    if (!busy && !editing) onClose();
  };

  async function refreshList(unconfirmed: boolean) {
    setSelected(null);
    setMessage('');
    setUnknown(unconfirmed);
    window.dispatchEvent(new Event('orbit:data-change'));
    return load();
  }

  async function mutate(row: Schedule, deleting = false) {
    if (writing.current || blocked) return false;
    writing.current = true;
    setBusy(true);
    setMessage('');
    try {
      if (deleting) await deleteSchedule(request, row.id);
      else await setScheduleCompleted(request, row.id, !row.is_completed);
      await refreshList(false);
    } catch (cause) {
      const problem = requestError(cause, '操作失败，请重试。');
      if (uncertainWrite(cause)) {
        // Never invert a second time. Only offer a retry after reading the
        // current task. A missing or renamed task also ends its old confirmation.
        const latest = await refreshList(true);
        if (!latest) return;
        const current = latest.find(item => item.id === row.id);
        if (!current || current.title !== row.title) {
          setMessage('原待办已变化，请核对最新列表。');
          return;
        }
        if (!deleting && current.is_completed !== row.is_completed) return;
      }
      setMessage(problem);
      return false;
    } finally {
      writing.current = false;
      setBusy(false);
    }
  }

  function askDelete(row: Schedule) {
    void confirmation.run({
      title: '删除待办？', description: `确定删除“${row.title}”吗？此操作无法撤销。`,
      confirmLabel: '删除待办', kind: 'popover',
      anchor: document.querySelector<HTMLElement>(`[data-confirm-anchor="${CSS.escape('todo-' + row.id)}"]`),
    }, () => mutate(row, true));
  }

  const rows = data ?? [];
  const completed = rows.filter(row => row.is_completed).length;
  const phrase = query.trim().toLocaleLowerCase();
  const visible = rows.filter(row => (filter === 'all' || row.is_completed === (filter === 'completed'))
    && [row.title, row.description, row.notes].some(text => (text || '').toLocaleLowerCase().includes(phrase)));
  const stale = lastRead ? `上次更新于 ${lastRead.toLocaleString('zh-CN', { hour12: false })}。` : '';
  return <Dialog open onOpenChange={open => { if (!open) dismiss(); }} title="无固定期限待办"
    description="没有执行期限；完成后仍可在这里查看和管理。" size="wide" busy={busy} canClose={editing ? () => false : undefined}
    footer={<>{data && <span className="oui-help">未完成 {rows.length - completed} 项 · 共 {rows.length} 项</span>}
      <Button disabled={busy} onClick={dismiss}>关闭</Button></>}>
    {confirmation.dialog}
    <div className="unscheduled-workspace">
      {data && <div className="unscheduled-filters">
        <label>状态<Select label="状态" value={filter} onValueChange={value => setFilter(value || 'all')} options={[
          { value: 'all', label: `全部（${rows.length}）` }, { value: 'pending', label: `未完成（${rows.length - completed}）` },
          { value: 'completed', label: `已完成（${completed}）` },
        ]} /></label>
        <label htmlFor={searchId}>搜索<Input id={searchId} value={query} onChange={e => setQuery(e.target.value)}
          placeholder="标题、描述或备注" /></label>
      </div>}
      {(error || message) && <div role="alert" className="unscheduled-read-error">
        {error ? <>{unknown && '操作结果尚未确认。'}{error} {stale}</> : message}
        <Button ref={retry} disabled={busy || loading} onClick={() => {
          setMessage(''); void load();
        }}>重新加载</Button>
      </div>}
      <div className="unscheduled-list" aria-busy={loading || busy}>
        {loading && <p role="status">{data ? '正在更新待办…' + stale : '正在加载待办…'}</p>}
        {data && (visible.length === 0 ? <p>没有符合条件的待办</p> : visible.map(row => <article key={row.id}>
          <div className="unscheduled-task-row">
            <IconButton label={`${row.is_completed ? '设为未完成' : '标记完成'}：${row.title}`} variant="quiet"
              aria-pressed={row.is_completed} disabled={blocked} onClick={() => void mutate(row)}>
              {row.is_completed ? <CheckCircle2 size={20} /> : <Circle size={20} />}
            </IconButton>
            <ActionRow compact title={row.title} aria-label={`详情：${row.title}`} aria-expanded={selected === row.id}
              aria-controls={'todo-detail-' + row.id} onClick={() => setSelected(selected === row.id ? null : row.id)}
              description={`${row.is_completed ? '已完成' : '未完成'} · ${{ high: '高', medium: '中', low: '低' }[row.priority]}优先级`} />
            <Menu label={`${row.title} 的更多操作`} trigger={<IconButton data-confirm-anchor={'todo-' + row.id}
              label={`更多操作：${row.title}`} variant="quiet" disabled={blocked}><MoreHorizontal size={20} /></IconButton>} items={[
              { id: 'edit', label: '编辑', icon: <Edit3 size={16} />, disabled: blocked, onSelect: () => {
                setMessage(''); setEditing(row);
              } },
              { id: 'delete', label: '删除', icon: <Trash2 size={16} />, danger: true, separatorBefore: true,
                disabled: blocked, onSelect: () => askDelete(row) },
            ]} />
          </div>
          {selected === row.id && <div className="unscheduled-details" id={'todo-detail-' + row.id}>
            <p>历史保存时间（不是执行期限）：{row.start_time}</p>
            {row.description && <p>描述：{row.description}</p>}{row.notes && <p>备注：{row.notes}</p>}
            <h4>完成记录</h4><TaskHistory id={row.id} />
          </div>}
        </article>))}
      </div>
    </div>
    {editing && <ScheduleEditModal key={editing.id} entry={{ schedule: editing }} request={request}
      onClose={dismissEditor} onSaved={() => { setEditing(null); void refreshList(false); }} />}
  </Dialog>;
}
