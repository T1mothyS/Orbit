import { Button, IconButton, ReadFailure, SurfaceButton, Tooltip, useActionConfirmation } from '../ui';
import { ReturnToToday } from './ReturnToToday';
import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { usePageRequest } from '../hooks/usePageRequest';
import { useSnapshotRead } from '../hooks/useSnapshotRead';
import { readProposalReview, readResearch, type ResearchRun, type ThesisProposal } from '../services/research';

const runStatus: Record<ResearchRun['status'], string> = {
  pending: '待研究', claimed: '研究中', completed: '已完成', failed: '失败',
};
const proposalStatus: Record<ThesisProposal['status'], string> = {
  draft: '待确认草稿', confirmed: '已确认', rejected: '已拒绝',
};
function dateTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).format(date);
}
async function responseError(response: Response): Promise<Error> {
  try { return new Error((await response.json()).error || '研究记录读取失败'); }
  catch { return new Error('研究记录读取失败'); }
}

export function ResearchPage() {
  const { authHeaders } = useAuth();
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const confirmation = useActionConfirmation(selected ?? undefined);
  const [busy, setBusy] = useState(false);
  const request = usePageRequest();
  const read = useCallback((signal: AbortSignal) => readResearch(request, signal), [request]);
  const { data, load, loading, error: readError, lastRead, isCurrent } = useSnapshotRead(read);
  const { runs = [], proposals = [] } = data || {};
  const stale = loading || !!readError;
  const retained = stale && lastRead && (runs.length || proposals.length)
    ? ' 仍显示上次读取的内容（' + lastRead.toLocaleString('zh-CN', { hour12: false }) + '），暂时只读。' : '';
  const selectedProposal = proposals.find(item => item.id === selected);
  const selectedRun = runs.find(item => item.id === selectedProposal?.runId);
  const readReview = useCallback((signal: AbortSignal) => selectedProposal
    ? readProposalReview(request, selectedProposal, selectedRun, signal)
    : Promise.resolve(null), [request, selectedProposal, selectedRun]);
  const review = useSnapshotRead(readReview);
  const details = review.data;
  const source = details?.source || selectedRun;
  const { context, versions = [] } = details || {};
  const historyReady = !stale && !review.loading && !review.error && !!details;
  // The history endpoint returns the current version first. Both decisions
  // require the same base as the draft, including an initially empty history.
  const changedBase = historyReady && selectedProposal?.status === 'draft'
    && selectedProposal.baseVersionId !== (versions[0]?.id ?? null);
  const canDecide = historyReady && !busy && !changedBase;

  useEffect(() => {
    if (!stale && selected && !selectedProposal) setSelected(null);
  }, [stale, selected, selectedProposal]);

  const decide = async (proposal: ThesisProposal, decision: 'confirm' | 'reject') => {
    if (!canDecide || !isCurrent() || !review.isCurrent() || proposal.status !== 'draft') return;
    const action = decision === 'confirm' ? '确认这份观点并写入正式观点历史' : '拒绝这份观点草稿';
    await confirmation.run({ title: "确认观点决定？", description: `${action}？`, confirmLabel: "确认决定" }, async () => {
      setBusy(true);
      try {
        const response = await fetch(`/api/research/proposals/${encodeURIComponent(proposal.id)}/decision`, {
          method: 'POST',
          headers: { ...authHeaders(), 'Content-Type': 'application/json' },
          body: JSON.stringify({ decision, expectedBaseVersionId: proposal.baseVersionId, confirm: true }),
        });
        if (!response.ok) throw await responseError(response);
        await load();
      } finally { setBusy(false); }
    });
  };
  useEffect(() => { if (selected) reviewHeading.current?.focus(); }, [selected]);
  return (
    <div className="oui-root research-page">{confirmation.dialog}
      <ReturnToToday title="研究与观点" heading={heading} actions={
        <Tooltip content="刷新"><IconButton variant="quiet" label="刷新" onClick={() => void load()} disabled={busy} loading={loading}>
          <RefreshCw size={20} aria-hidden="true" />
        </IconButton></Tooltip>
      } />
      {readError && <ReadFailure message={readError + retained} onRetry={() => {
        heading.current?.focus();
        void load();
      }} />}
      {loading && <div className="research-state" role="status">正在加载研究记录…{retained}</div>}
      {(!stale || runs.length > 0 || proposals.length > 0) && <>
        <div className={`research-grid${selectedProposal ? ' has-review' : ''}`}>
          <section aria-labelledby="research-history-title">
            <h2 id="research-history-title">研究历史</h2>
            {runs.length === 0 ? !stale && <div className="research-state">尚无研究记录。自动研究暂未启用。</div> : (
              <ol className="research-list">
                {runs.map(run => <li key={run.id} className="research-card">
                  <div className="research-card-top"><strong>{run.subjectTitle}</strong><span>{runStatus[run.status]}</span></div>
                  <p>{run.question}</p>
                  {run.resultBody && <details className="research-result"><summary>查看研究结果</summary><div>{run.resultBody}</div></details>}
                  <small>{dateTime(run.createdAt)}{run.eventRevisionId && <> · 事件修订 {run.eventRevisionId}</>}</small>
                </li>)}
              </ol>
            )}
          </section>
          <section aria-labelledby="research-proposals-title">
            <h2 id="research-proposals-title">观点提案</h2>
            {proposals.length === 0 ? !stale && <div className="research-state">尚无观点提案。</div> : (
              <ol className="research-list">
                {proposals.map(proposal => <li key={proposal.id} className="research-card">
                  <SurfaceButton className="research-proposal-open" aria-expanded={selected === proposal.id}
                    disabled={busy || stale} onClick={() => setSelected(selected === proposal.id ? null : proposal.id)}>
                    <strong>{runs.find(run => run.id === proposal.runId)?.subjectTitle || proposal.subjectKey}</strong>
                    <span>{proposalStatus[proposal.status]}</span>
                  </SurfaceButton>
                  <p>{proposal.body}</p>
                  <small>{dateTime(proposal.createdAt)}</small>
                </li>)}
              </ol>
            )}
          </section>
          {selectedProposal && <section className="research-review" aria-labelledby="research-review-title">
            <h2 ref={reviewHeading} tabIndex={-1} id="research-review-title">核对提案</h2>
            {!stale && (review.error ? <ReadFailure message={review.error} onRetry={() => {
              reviewHeading.current?.focus();
              void review.load();
            }} /> : !historyReady && <p role="status">正在读取观点历史…</p>)}
            {source && <>
              <p className="research-review-label">研究问题</p><p>{source.question}</p>
              <p className="research-review-label">研究结果</p><p>{source.resultBody || '暂无结果'}</p>
            </>}
            <p className="research-review-label">绑定的事件证据</p>
            {details && (context ? <div className="research-evidence">
              <strong>{context.eventTitle} · 第 {context.revisionNo} 版</strong>
              {context.evidence.length === 0 ? <p>该修订没有可显示的来源。</p> : <ul>
                {context.evidence.map(item => <li key={item.id}>
                  {item.url ? <a href={item.url} target="_blank" rel="noopener noreferrer">{item.publisherKey} · 查看来源</a> : <span>{item.publisherKey} · 来源链接不可用</span>}
                  <span>{item.reviewState === 'verified' ? '已核对' : '需复核'}{item.publishedAt ? ` · ${item.publishedAt}` : ' · 发布时间未知'}</span>
                  <p>{item.sourceFact}</p>
                </li>)}
              </ul>}
            </div> : <p>未绑定 V3 事件证据，请自行核对研究结论。</p>)}
            <p className="research-review-label">建议观点</p><p>{selectedProposal.body}</p>
            <p className="research-review-label">已确认观点历史</p>
            {details && (versions.length === 0 ? <p>此前尚无已确认观点。</p> : <ol className="research-version-list">
              {versions.map(version => <li key={version.id}><span>{dateTime(version.confirmedAt)}</span><p>{version.body}</p></li>)}
            </ol>)}
            {changedBase && <p role="status">这份草稿与当前观点版本不符。请刷新核对，若观点已更新，请重新研究。</p>}
            {selectedProposal.status === 'draft' && <div className="research-actions">
              <Button variant="primary" disabled={!canDecide} onClick={() => void decide(selectedProposal, 'confirm')}>确认观点</Button>
              <Button disabled={!canDecide} onClick={() => void decide(selectedProposal, 'reject')}>拒绝草稿</Button>
            </div>}
          </section>}
        </div>
        <p className="research-note">研究结果会保留在历史记录中。观点提案经你确认后才会生效。</p>
      </>}
    </div>
  );
}
