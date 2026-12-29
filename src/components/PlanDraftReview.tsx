import { useLayoutEffect, useRef } from 'react';
import { Button, Textarea } from '../ui';
import { fieldNames, type Choices, type PlanDraft, type reviewDraft } from './plan-draft';

export function PlanDraftReview({ comparison, checked, matched, busy, read, choose, merge, close }: {
  comparison: ReturnType<typeof reviewDraft>;
  checked: boolean;
  matched: boolean;
  busy: boolean;
  read: () => void;
  choose: (choices: Choices) => void;
  merge: (draft: PlanDraft) => void;
  close: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const title = comparison.kind === 'moved' ? '计划条目已变化' : matched ? '最新草稿已包含你的修改'
    : comparison.kind === 'compare' ? '计划草稿已更新' : checked ? '尚未核实，请稍后再核对。' : '保存结果待核对';
  useLayoutEffect(() => { heading.current?.focus(); }, [title]);

  return <div className="schedule-review">
    <h4 ref={heading} tabIndex={-1}>{title}</h4>
    {comparison.kind === 'moved' ? <>
      <p>原条目已无法对应。请复制需要保留的内容，关闭编辑后查看最新计划。</p>
      <Textarea aria-label="待保留的草稿内容" readOnly value={comparison.text} rows={5} />
      <Button onClick={close}>查看最新计划</Button>
    </> : matched ? <>
      <p>请核对当前内容，无需重复保存。</p>
      <Button onClick={close}>查看最新草稿</Button>
    </> : comparison.kind === 'current'
      ? <Button loading={busy} disabled={busy} onClick={read}>核对修改</Button>
      : <>
        <p>请核对改动。生成草稿后须再点击保存。</p>
        {comparison.changes.map(({ field, mine, latest, conflict, choice }) =>
          <section key={field} aria-label={fieldNames[field]}>
            <strong>{fieldNames[field]}</strong>
            <p>最新内容　{latest}</p>
            <p>我的草稿　{mine}</p>
            {conflict ? <div className="schedule-review-choices">
              <Button aria-pressed={choice === 'mine'} onClick={() => choose({ [field]: 'mine' })}>保留我的{fieldNames[field]}</Button>
              <Button aria-pressed={choice === 'latest'} onClick={() => choose({ [field]: 'latest' })}>采用最新{fieldNames[field]}</Button>
            </div> : <p>{choice === 'mine' ? '保留我的草稿' : '采用最新内容'}</p>}
          </section>)}
        <Button variant="primary" disabled={!comparison.ready}
          onClick={event => { if (event.detail <= 1) merge(comparison.combined); }}>使用新版生成草稿</Button>
      </>}
  </div>;
}
