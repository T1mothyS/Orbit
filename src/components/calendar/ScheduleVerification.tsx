import { useState } from 'react';
import type { JsonFetcher } from '../../services/json-client';
import { readScheduleCandidates, type ScheduleCandidate } from '../../services/schedules';
import { Button } from '../../ui';

type Pending = Pick<ScheduleCandidate, 'title' | 'start_time' | 'is_unscheduled'>;

// A manual create has no server revision to query. Keep it locked until
// a complete list arrives and the user can identify any similar entries.
export function useScheduleVerification(request: JsonFetcher, report: (message: string) => void) {
  const [pending, setPending] = useState<Pending>();
  const [matches, setMatches] = useState<ScheduleCandidate[]>([]);

  function hold(draft: Pending) {
    setPending(draft);
    report('保存结果待核对，填写的内容已保留。');
  }
  function resume() {
    setPending(undefined);
    setMatches([]);
    report('');
  }
  async function check() {
    if (!pending) return;
    setMatches([]);
    try {
      const candidates = await readScheduleCandidates(request);
      const found = candidates.filter(item =>
        item.title === pending.title || (!pending.is_unscheduled && item.start_time === pending.start_time));
      if (found.length) {
        setMatches(found);
        report('找到相似日程，请核对后再决定。');
      } else {
        setPending(undefined);
        report('未查到相同标题或时间的日程，可以重新提交。');
      }
    } catch { report('暂时无法核对，连接恢复后请再试。'); }
  }
  return { pending, matches, hold, check, resume };
}

export function ScheduleMatches({ matches, onResume, onVerified, confirmLabel = '已保存，关闭' }: {
  matches: ScheduleCandidate[];
  onResume: () => void;
  onVerified: () => void;
  confirmLabel?: string;
}) {
  if (!matches.length) return null;
  return <div className="schedule-verification" role="region" tabIndex={0} aria-label="核对已保存的日程">
    {matches.map(item => <p key={item.id}><strong>{item.title}</strong> · {item.is_unscheduled ? '待安排' : item.start_time.replace('T', ' ')}
      {item.location && ' · ' + item.location}{item.notes && ' · ' + item.notes}</p>)}
    <Button type="button" variant="quiet" onClick={onResume}>都不是本次新增</Button>
    <Button type="button" variant="quiet" onClick={onVerified}>{confirmLabel}</Button>
  </div>;
}
