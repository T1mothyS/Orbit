import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { useSnapshotRead } from '../../hooks/useSnapshotRead';
import { useReconnectRead } from '../../hooks/useReconnectRead';
import { JsonRequestError, type JsonFetcher } from '../../services/json-client';
import { readScheduleForComparison, saveSchedule, type ScheduleSnapshot } from '../../services/schedules';
import { Button, Dialog, ReadFailure } from '../../ui';
import { requestError } from '../../utils/request-error';
import { SCHEDULE_CATEGORIES } from '../../utils/scheduleCategories';
import { scheduleDisplayDate } from '../../utils/schedule-time';
import { uncertainWrite } from '../../utils/writeRecovery';
import { compareSchedule, sameScheduleEdit, type ScheduleChoices, type ScheduleField } from '../../utils/schedule-changes';
import { ScheduleFormModal } from './ScheduleFormModal';
import type { Schedule } from './schedule-types';

type Review = {
  draft: Schedule;
  unknown: boolean;
  versioned: boolean;
  latest?: ScheduleSnapshot;
  busy?: boolean;
  error?: string;
};
type Comparison = ReturnType<typeof compareSchedule>;
export type ScheduleRefresh = 'changed' | 'unknown';

const labels = {
  title: '标题', location: '地点', notes: '备注', priority: '优先级', category: '分类', timing: '时间安排',
};

function describe(item: Schedule, field: ScheduleField): string {
  if (field === 'priority') return { high: '高', medium: '中', low: '低' }[item.priority];
  if (field === 'category') return SCHEDULE_CATEGORIES.find(c => c.id === item.category)?.name ?? item.category;
  if (field !== 'timing') return item[field] || '未填写';
  if (item.is_unscheduled) return '无固定期限待办';
  const format = (value: string) => item.all_day ? value.slice(0, 10) : value.replace('T', ' ');
  const range = format(item.start_time) + (item.end_time ? ' 至 ' + format(item.end_time) : '');
  return [
    (item.all_day ? '全天' : '') + (item.type === 'todo' ? '待办' : '日程'), range,
    item.reminders.length ? '提前 ' + item.reminders.join('、') + ' 分钟提醒' : '不提醒',
    item.is_repeated && '重复',
  ].filter(Boolean).join(' · ');
}

function ScheduleReview({ review, comparison, matched, onChoose }: {
  review: Review; comparison?: Comparison; matched: boolean;
  onChoose: (field: ScheduleField, choice: 'mine' | 'latest') => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => { heading.current?.focus(); }, [review.latest, review.error]);
  const latest = review.latest?.schedule;
  const message = matched && latest
    ? sameScheduleEdit(review.draft, latest) ? '最新内容与草稿一致' : '最新记录已包含你的修改'
    : latest ? '对照最新内容'
    : review.unknown ? '保存结果待核对' : '日程已变化，未保存本次修改';
  return <div className="schedule-review">
    <h4 ref={heading} tabIndex={-1}>{review.unknown && !latest && !review.error
      ? <span role="alert">{message}</span> : message}</h4>
    {!latest && <p>已保留“{review.draft.title}”的草稿。读取最新内容不会重新提交。</p>}
    {review.error && <p role="alert" className="orbit-inline-error">{review.error}</p>}
    {latest && <>
      <p>最新内容为“{latest.title}” · {latest.is_completed ? '已完成' : '未完成'}</p>
      {matched ? <p>无需再次提交。</p> : comparison?.aligned
        ? <p>所选内容与最新记录一致。更新草稿后无需再次提交。</p>
        : <p>只有一边修改的字段会自动合并。两边都改过的字段请逐项选择。更新草稿后仍需保存。</p>}
      {comparison?.changes.map(({ field, choice, conflict }) =>
          <section key={field} aria-label={labels[field]}>
            <strong>{labels[field]}</strong>
            <p>我的草稿　{describe(review.draft, field)}</p>
            <p>最新内容　{describe(latest, field)}</p>
            {field === 'timing' && comparison.clearsReminder && choice !== 'latest'
              && <p>最新记录是定时事项。改为全天会取消提醒。</p>}
            {field === 'timing' && (latest.is_repeated || review.draft.is_repeated)
              && <p>重复设置跟随最新内容。改为无固定期限待办会取消重复。</p>}
            {conflict ? <div className="schedule-review-choices">
              <Button aria-pressed={choice === 'mine'} onClick={() => onChoose(field, 'mine')}>保留我的{labels[field]}</Button>
              <Button aria-pressed={choice === 'latest'} onClick={() => onChoose(field, 'latest')}>采用最新{labels[field]}</Button>
            </div> : <p>{choice === 'mine' ? '保留我的草稿' : '采用最新内容'}</p>}
          </section>)}
    </>}
  </div>;
}

type EditProps = {
  entry: ScheduleSnapshot; request: JsonFetcher; accountTimezone?: string;
  method?: 'PUT' | 'PATCH';
  onClose: (refresh?: ScheduleRefresh) => void; onSaved: (updated: Schedule) => void;
};

export function ScheduleEditModal(props: EditProps) {
  return props.entry.remindersOmitted ? <CompleteDetail {...props} /> : <Editor {...props} />;
}

// Allow legacy details to be viewed. Editing one requires the actual
// offsets before the form can show "no reminder" or submit a full draft.
function CompleteDetail(props: EditProps) {
  const { entry, request, onClose } = props;
  const read = useCallback(async (signal: AbortSignal) => {
    const current = await readScheduleForComparison(request, entry.schedule.id, signal);
    if (entry.expectedState && !current.expectedState) throw new Error('缺少日程版本，请稍后重试。');
    return current;
  }, [entry.schedule.id, entry.expectedState, request]);
  const { data, error, load } = useSnapshotRead(read);
  if (data) return <Editor {...props} entry={data} />;
  return <Dialog open title="编辑前核对日程" onOpenChange={open => { if (!open) onClose(); }}>
    {error ? <ReadFailure message={error} onRetry={() => void load()} /> : <p role="status">正在读取提醒设置…</p>}
  </Dialog>;
}

/** Holds a fixed edit baseline until the reader explicitly accepts a comparison.
 * A list row has no revision, so compare it with a fresh detail before writing. */
function Editor({ entry, request, accountTimezone, onClose, onSaved, method }: EditProps) {
  const [base, setBase] = useState(entry);
  const [initial, setInitial] = useState(entry.schedule);
  const [revision, setRevision] = useState(0);
  const [review, setReview] = useState<Review>();
  const [choices, setChoices] = useState<ScheduleChoices>({});
  const checking = useRef(false);

  const save = async (fields: Partial<Schedule> & { reminder_enabled?: boolean }) => {
    if (review) return;
    const draft = { ...initial, ...fields };
    if (revision > 0 && sameScheduleEdit(draft, base.schedule)) {
      onSaved(base.schedule);
      return;
    }
    let target = base;
    if (!base.expectedState) {
      try { target = await readScheduleForComparison(request, base.schedule.id); }
      catch (cause) { throw new Error('保存前未能核对日程，尚未提交。' + requestError(cause, '请稍后重试。')); }
      if (!sameScheduleEdit(base.schedule, target.schedule)) {
        setReview({ draft, unknown: false, versioned: !!target.expectedState, latest: target });
        return;
      }
      setBase(target);
    }
    const versioned = !!target.expectedState;
    let saved: Schedule;
    try {
      saved = await saveSchedule(request, target, fields, method);
    } catch (cause) {
      const conflict = cause instanceof JsonRequestError && cause.status === 409;
      if (!conflict && !uncertainWrite(cause)) throw cause;
      setReview({ draft, unknown: !conflict, versioned });
      return;
    }
    if (sameScheduleEdit(draft, saved)) onSaved(saved);
    else setReview({ draft, unknown: true, versioned });
  };

  const check = useCallback(async () => {
    if (!review || checking.current) return;
    checking.current = true;
    setReview({ ...review, busy: true, error: '' });
    try {
      const latest = await readScheduleForComparison(request, base.schedule.id);
      if (review.versioned && !latest.expectedState) throw new Error('缺少日程版本，请稍后重试。');
      setReview({ ...review, latest, error: '' });
    } catch (cause) {
      setReview({ ...review, error: requestError(cause, '暂时无法核对，请稍后重试。') });
    } finally { checking.current = false; }
  }, [base.schedule.id, request, review]);
  useReconnectRead(!!review?.error, check);

  const latest = review?.latest;
  const comparison = review && latest && compareSchedule(base.schedule, review.draft, latest.schedule, choices);
  // A successful write can be followed by another change before we re-read it.
  // Keep manual choices editable until explicitly accepted.
  const matched = !!comparison?.aligned && !comparison.changes.some(change => change.conflict);
  const accept = () => {
    if (!latest || !comparison?.ready) return;
    setBase(latest);
    setInitial(comparison.merged);
    setChoices({});
    setReview(undefined);
    setRevision(value => value + 1);
  };

  const close = () => {
    if (matched && latest) onSaved(latest.schedule);
    else if (review?.unknown && !latest) onClose('unknown');
    else onClose(review || revision > 0 ? 'changed' : undefined);
  };
  return <ScheduleFormModal key={revision} defaultDate={scheduleDisplayDate(initial)}
    editingSchedule={initial} baselineSchedule={base.schedule} accountTimezone={accountTimezone}
    onClose={close} confirmDiscard={!matched} onSave={save}
    review={review && {
      busy: !!review.busy,
      showDraft: review.unknown && !latest,
      body: <ScheduleReview review={review} comparison={comparison} matched={matched}
        onChoose={(field, choice) => setChoices(previous => ({ ...previous, [field]: choice }))} />,
      action: !latest ? <Button variant="primary" disabled={review.busy} onClick={() => void check()}>
        {review.busy ? '核对中…' : review.unknown ? '核对日程' : '对照最新内容'}
      </Button> : matched ? <Button variant="primary" onClick={() => onSaved(latest.schedule)}>
        {review.unknown ? '已保存，关闭' : '确认并关闭'}
      </Button>
        : <Button variant="primary" disabled={!comparison?.ready} onClick={accept}>更新草稿</Button>,
    }} />;
}
