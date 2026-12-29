import { useLayoutEffect, useRef, useState } from 'react';
import type { ReminderTask } from '../../reminder-types';
import { Button } from '../../ui';
import { configToForm, openPeriod, templates, type FormState } from './reminderForm';

type Group = { label: string; keys: Array<keyof FormState>; describe: (form: FormState) => string };
function rule(form: FormState) {
  const policy = form.advancePolicy === 'calendar' ? '按日历' : '按实际完成日';
  const unit = { day: '天', month: '月', year: '年' }[form.intervalUnit];
  const every = '每 ' + form.ruleInterval;
  const dates = {
    once: '单次',
    monthly: every + ' 个月的 ' + form.dayOfMonth + ' 日',
    yearly: every + ' 年的 ' + form.month + ' 月 ' + form.dayOfMonth + ' 日',
    interval: every + ' ' + unit,
  };
  return dates[form.frequency] + (form.frequency !== 'once' ? ' · ' + policy : '');
}

// A frequency change also changes which interval fields apply. Compare that
// group together so the merged draft cannot carry half of each rule.
function groups(type: FormState['type']): Group[] {
  const result: Group[] = [];
  const add = (label: string, key: keyof FormState, describe: Group['describe'] = form => form[key] || '未填写') =>
    result.push({ label, keys: [key], describe });
  add('任务名称', 'name');
  add('提醒时间', 'reminderTime');
  if (type === 'credit_card') {
    add('账单日', 'statementDay');
    add('还款日', 'paymentDay');
    add('还款月份', 'paymentMonthOffset', f => f.paymentMonthOffset === '1' ? '次月' : '当月');
  } else if (type === 'sim') {
    add('运营商', 'provider');
    add('号码', 'numberMasked');
    add('国家/地区', 'region');
    add('周期天数', 'intervalDays');
    add('上次操作日期', 'lastOperationDate');
  } else {
    add('本期到期日', 'anchorDate');
    result.push({ label: '周期规则', keys: ['frequency', 'ruleInterval', 'intervalUnit', 'month', 'dayOfMonth', 'advancePolicy'], describe: rule });
    add('事务模板', 'templateKey', f => templates.find(t => t.key === f.templateKey)?.name ?? f.templateKey);
  }
  if (type !== 'credit_card') add('建议操作', 'actionGuide');
  add('提前提醒天数', 'reminderOffsets', f => f.reminderOffsets || '未设置');
  add('优先级', 'priority', f => ({ high: '高', medium: '中', low: '低' })[f.priority]);
  return result;
}

function period(task: ReminderTask) {
  const cycle = task.currentCycle;
  if (!cycle) return '尚未生成';
  return cycle.dueDate + ' · ' + ({ pending: '待处理', completed: '已完成', expired: '已逾期', cancelled: '已停用' })[cycle.status];
}

export function ReminderComparison({ original, latest, draft, onCancel, onUpdate }: {
  original: ReminderTask; latest: ReminderTask; draft: FormState;
  onCancel: () => void; onUpdate: (form: FormState) => void;
}) {
  const [choices, setChoices] = useState<Record<string, 'mine' | 'latest'>>({});
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => { heading.current?.focus(); }, []);
  const base = configToForm(original), remote = configToForm(latest);
  const merged = { ...remote };
  const changes = groups(draft.type).flatMap(({ label, keys, describe }) => {
    const mine = describe(draft), current = describe(remote);
    const same = (a: FormState, b: FormState) => keys.length === 1
      ? a[keys[0]] === b[keys[0]] : describe(a) === describe(b);
    if (same(draft, remote)) return [];
    const changedPeriod = keys[0] === 'anchorDate' && (original.currentCycle?.id !== latest.currentCycle?.id || !openPeriod(latest));
    const choose = !same(draft, base) && (!same(remote, base) || changedPeriod);
    const selection = choose ? choices[label] : !same(draft, base) ? 'mine' : 'latest';
    if (selection === 'mine') for (const key of keys) Object.assign(merged, { [key]: draft[key] });
    return [{ label, mine, current, choose, selection, changedPeriod }];
  });

  return <>
    <div className="reminder-setup-body reminder-compare">
      <h3 ref={heading} tabIndex={-1}>对照最新内容</h3>
      <p>{latest.enabled ? '已启用' : '已暂停'} · {period(latest)}</p>
      {changes.length ? <p>仅一处改动的字段会自动合并。请核对草稿，更新后仍需保存。</p> :
        <p>最新内容与草稿一致。更新草稿后可以直接关闭。</p>}
      {changes.map(({ label, current, mine, choose, selection, changedPeriod }) =>
        <section key={label} aria-label={label}>
          <strong>{label}</strong>
          <p>最新　{current}</p>
          <p>我的　{mine}</p>
          {choose ? <>
            {changedPeriod && <p>原期次已变化，需采用新一期的到期日。</p>}
            <div className="reminder-recovery-actions">
              {!changedPeriod && <Button aria-pressed={selection === 'mine'} aria-label={'保留我的' + label}
                variant={selection === 'mine' ? 'primary' : 'secondary'} onClick={() => setChoices({ ...choices, [label]: 'mine' })}>保留我的</Button>}
              <Button aria-pressed={selection === 'latest'} aria-label={'采用最新' + label}
                variant={selection === 'latest' ? 'primary' : 'secondary'} onClick={() => setChoices({ ...choices, [label]: 'latest' })}>采用最新</Button>
            </div>
          </> : <p>{selection === 'mine' ? '保留我的' : '采用最新'}</p>}
        </section>)}
    </div>
    <div className="modal-foot">
      <Button variant="quiet" onClick={onCancel}>返回编辑</Button>
      <Button variant="primary" onClick={() => onUpdate(merged)} disabled={changes.some(row => !row.selection)}>更新草稿</Button>
    </div>
  </>;
}
