import { useId, useRef, useState } from 'react';
import { Bell } from 'lucide-react';
import type { ReminderChange, ScheduleReminder } from '../services/item-reminders';
import { Button, Checkbox, Input } from '../ui';
import { requestError } from '../utils/request-error';
import '../styles/chat-schedule-detail.css';

const options = [
  { minutes: null, label: '无需提醒' },
  { minutes: 15, label: '提前 15 分钟' },
  { minutes: 60, label: '提前 1 小时' },
];

function customMinutes(minutes: number | null) {
  return options.some(option => option.minutes === minutes) ? '' : String(minutes);
}

export function ScheduleReminderOptions({ reminder, explanation, blocked, multiple, onSave }: {
  blocked?: boolean;
  multiple?: boolean;
  reminder: ScheduleReminder;
  explanation?: string;
  onSave: (reminder: ScheduleReminder, change: ReminderChange) => Promise<void | string>;
}) {
  const id = useId();
  const current = reminder.enabled ? reminder.minutes : null;
  const [draft, setMinutes] = useState<string>();
  const minutes = draft ?? customMinutes(current);
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean; invalid?: boolean }>();

  async function save(next: number | null, strength?: boolean) {
    if (busy.current || blocked) return;
    busy.current = true;
    setSaving(true);
    setFeedback(undefined);
    try {
      const text = await onSave({ enabled: next !== null, minutes: next ?? reminder.minutes, strong: strength ?? reminder.strong },
        strength === undefined ? 'time' : 'strength');
      if (strength === undefined) setMinutes(undefined);
      setFeedback({ text: text || '提醒已保存' });
    } catch (error) {
      setFeedback({ text: requestError(error, '提醒未保存，请重试。', true), error: true });
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  return <section className="orbit-reminder" aria-label="主动聊天提醒">
    <div className="orbit-reminder-row">
      <h2 className="orbit-reminder-heading"><Bell size={17} aria-hidden="true" />主动聊天提醒</h2>
      {!explanation && <form className="orbit-reminder-options" aria-label="提醒时间" aria-busy={saving}
        onKeyDown={event => { if (event.key === 'Enter' && event.repeat) event.preventDefault(); }}
        onSubmit={event => {
        event.preventDefault();
        if (busy.current || blocked) return;
        const value = minutes.trim();
        if (!/^\d+$/.test(value) || Number(value) > 10080) {
          setFeedback({ text: '请输入 0–10080 之间的整数分钟。', invalid: true, error: true });
          return;
        }
        void save(Number(value));
      }}>
        {options.map(option => <Button key={option.label} aria-disabled={saving || blocked || undefined}
          aria-pressed={current === option.minutes} onClick={event => { if (event.detail < 2) void save(option.minutes); }}>{option.label}</Button>)}
        <label className="orbit-reminder-custom">
          <Input aria-label="自定义提醒分钟数" aria-invalid={feedback?.invalid || undefined}
            aria-describedby={feedback?.invalid ? id + '-feedback' : id + '-help'}
            inputMode="numeric" enterKeyHint="done" placeholder="自定义" value={minutes} readOnly={saving || blocked}
            data-current={(minutes !== '' && minutes === customMinutes(current)) || undefined}
            onChange={event => { setMinutes(event.target.value); setFeedback(undefined); }} />
          <span aria-hidden="true">分钟</span>
        </label>
      </form>}
    </div>
    <p className="orbit-reminder-help" id={id + '-help'}>
      {!explanation && customMinutes(current) && minutes !== customMinutes(current) && `当前提前 ${current} 分钟。`}
      {explanation || '自定义按回车保存。需开启对话列表中的「主动聊天提醒」。'}
    </p>
    {!explanation && multiple && <p className="orbit-reminder-help">此事项有多个提前时间。选择单个时间会替换原有设置。</p>}
    {!explanation && reminder.strong !== undefined && <label className="orbit-reminder-strong">
      <Checkbox label="设为 Android 强提醒" checked={reminder.strong} disabled={!reminder.enabled || saving || blocked}
        onCheckedChange={value => void save(reminder.minutes, value === true)} />
      <span>设为 Android 强提醒</span>
    </label>}
    {!explanation && <div aria-live="polite">
      {saving && <p className="orbit-reminder-feedback">正在保存提醒…</p>}
      {feedback && <p role={feedback.error ? 'alert' : undefined} id={id + '-feedback'} className={`orbit-reminder-feedback${feedback.error ? ' is-error' : ''}`}>{feedback.text}</p>}
    </div>}
  </section>;
}
