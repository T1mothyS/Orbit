import { useEffect, useRef, useState } from 'react';
import { usePageRequest } from '../hooks/usePageRequest';
import { readConversations, type OrbitConversation } from '../services/conversations';
import { Button } from '../ui';

type Props = {
  title: string;
  onClear: () => void;
  onRead?: () => Promise<OrbitConversation[] | undefined>;
};

function matchTime(row: OrbitConversation) {
  for (const instant of [row.created_at, row.updated_at]) {
    if (!instant || !Number.isFinite(Date.parse(instant))) continue;
    return <time dateTime={instant}>{instant === row.created_at ? '创建' : '更新'}于 {new Date(instant).toLocaleString('zh-CN', { hour12: false })}</time>;
  }
  return '时间未知';
}

// A matching name is a lead, never permission to select a conversation
// or to post the unsent Home message to it.
export function ConversationCreationCheck({ title, onClear, onRead }: Props) {
  const request = usePageRequest();
  const active = useRef<AbortController>();
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [matches, setMatches] = useState<OrbitConversation[]>();
  useEffect(() => () => active.current?.abort(), []);

  async function check() {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setLoading(true);
    setFailed(false);
    setMatches(undefined);
    try {
      const rows = onRead ? await onRead() : await readConversations(request, controller.signal);
      if (controller.signal.aborted) return;
      if (!rows) return setFailed(true);
      setMatches(rows.filter(row => !row.is_main && row.title === title));
    } catch {
      if (!controller.signal.aborted) setFailed(true);
    } finally {
      active.current = undefined;
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  return <div className="orbit-dialog-row" role="alert">
    <span>{!onRead && '消息未发送。'}{failed ? '读取失败，请再核对历史对话。'
      : matches === undefined ? '创建结果待确认，请先核对历史对话。'
      : matches.length ? `找到 ${matches.length} 条同名对话，${onRead ? '请到「历史对话」辨认' : '请核对下方记录'}，避免重复新建。`
      : '没有找到同名对话。如有需要，可重新提交。'}</span>
    {!onRead && !!matches?.length && <ul className="home-creation-matches" aria-label="同名对话" tabIndex={0}>
      {matches.map(row => <li key={row.id}>{row.title}<br />{matchTime(row)}</li>)}
    </ul>}
    {matches?.length !== 0 && <Button size="small" loading={loading} onClick={() => void check()}>核对新对话</Button>}
    {matches !== undefined && <Button size="small" onClick={onClear}>
      {matches.length ? '确认是其他对话' : '返回编辑'}
    </Button>}
  </div>;
}
