import { useRef, useState } from 'react';
import { Send } from 'lucide-react';
import { isRecord, requestJson, type JsonFetcher } from '../../services/json-client';
import { Button, InlineNotice, Textarea } from '../../ui';
import { definiteRejection } from '../../utils/writeRecovery';
import type { LibraryDetail } from './library-shared';

type Feedback = { kind: 'saved' | 'rejected' | 'check' | 'review'; text: string }
  | { kind: 'stale'; text: string; comments: LibraryDetail['comments'] };

export function LibraryCommentComposer({ id, request, comments, reload }: {
  id: string;
  request: JsonFetcher;
  comments: LibraryDetail['comments'];
  reload: () => Promise<boolean | undefined>;
}) {
  const [text, setText] = useState('');
  const [saving, setSaving] = useState(false);
  const [notice, setFeedback] = useState<Feedback>();
  const feedback = notice?.kind === 'stale' && notice.comments !== comments ? undefined : notice;
  const revision = useRef(0);
  const draft = useRef<HTMLTextAreaElement>(null);
  const check = feedback?.kind === 'check';

  const add = async () => {
    if (saving || check || !text.trim()) return;
    const submitted = revision.current;
    setSaving(true);
    setFeedback(undefined);
    try {
      const { status, data } = await requestJson(`/api/library/${encodeURIComponent(id)}/comments`, {
        method: 'POST', body: { content: text }, fetcher: request,
        nestedError: true, signal: AbortSignal.timeout(20_000), fallback: '添加评论失败',
      });
      const { comment } = data;
      if (status !== 201 || data.success !== true || data.error || !isRecord(comment)
        || typeof comment.id !== 'string' || !comment.id.trim() || comments.some(item => item.id === comment.id)
        || comment.entryId !== id || comment.content !== text.trim()) {
        throw new Error('评论回执不完整');
      }
      // A later draft can even have the same text as the submitted one.
      const edited = revision.current !== submitted;
      if (!edited) setText('');
      setFeedback({ kind: 'saved', text: edited ? '上一条评论已添加，当前输入已保留。' : '评论已添加。' });
      if (await reload() === false) {
        setFeedback({ kind: 'stale', comments, text: '评论已添加，列表暂未更新。请在页首重试读取。' });
      }
    } catch (error) {
      // The route also maps unexpected server exceptions to 400 LIBRARY_ERROR.
      setFeedback(definiteRejection(error) && error.code !== 'LIBRARY_ERROR'
        ? { kind: 'rejected', text: error.message }
        : { kind: 'check', text: '评论尚未确认，请先检查最新评论，避免重复添加。' });
    } finally {
      setSaving(false);
    }
  };

  const review = async () => {
    if (saving || !check) return;
    setSaving(true);
    const read = await reload();
    setSaving(false);
    if (read) {
      setFeedback({ kind: 'review', text: '已重新读取。请核对评论列表，确认是否仍需添加。' });
      if (document.activeElement === document.body) draft.current?.focus();
    } else {
      setFeedback({ kind: 'check', text: '重新读取失败，评论尚未确认。请稍后再试。' });
    }
  };

  return <div className="library-comment-box">
    <div className="library-comment-compose">
      <Textarea ref={draft} aria-label="评论内容" value={text} onChange={event => {
        revision.current++;
        setText(event.target.value);
        if (!check) setFeedback(undefined);
      }} rows={3} placeholder="记录一个补充、反例或下一步验证点" />
      <Button variant="primary" leadingIcon={<Send size={14} aria-hidden="true" />}
        onClick={() => void add()} disabled={check || saving || !text.trim()} loading={saving && !check}>
        {saving && !check ? '保存中…' : '添加评论'}
      </Button>
    </div>
    {check ? <InlineNotice tone="danger" title={feedback.text}>
      <Button variant="link" loading={saving} onClick={() => void review()}>重新读取评论</Button>
    </InlineNotice> : feedback && <InlineNotice tone={feedback.kind === 'rejected' ? 'danger' : feedback.kind === 'saved' ? 'success' : 'warning'} title={feedback.text} />}
  </div>;
}
