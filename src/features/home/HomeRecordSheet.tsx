import { useEffect, useState } from 'react';
import { usePageRequest } from '../../hooks/usePageRequest';
import { readCheckinSlot, sameOpenSlot } from '../../services/checkin-slots';
import type { HomeRules } from '../../services/home';
import { isOpenCheckinForHome } from '../../utils/checkin';
import type { HomeRecommendation } from '../../utils/home';
import type { RecordTarget } from '../checkin/api';
import { RecordSheet } from '../checkin/RecordSheet';

// Keep the form mounted across reads. A late response only confirms its own snapshot.
export function HomeRecordSheet({ target, snapshot, recommendation, loading, error, slow, retry, onClose, onSaved }: {
  target: RecordTarget;
  snapshot?: HomeRules;
  recommendation?: HomeRecommendation;
  loading: boolean;
  error: boolean;
  slow: boolean;
  retry: () => void;
  onClose: () => void;
  onSaved: () => void;
}) {
  const fetcher = usePageRequest();
  const [checked, setChecked] = useState<{ snapshot: HomeRules; open: boolean }>();
  const original = target.instance;
  const current = snapshot && snapshot.timezone === target.timezone && !loading && !error
    && original && isOpenCheckinForHome(original, Date.now());
  const visible = current && [...snapshot.items, ...(recommendation?.items ?? [])]
    .some(item => item.checkin && sameOpenSlot(item.checkin, original));
  useEffect(() => {
    if (!current || visible) return;
    const controller = new AbortController();
    const { signal } = controller;
    void readCheckinSlot(fetcher, signal, original, snapshot.timezone).catch(() => undefined).then(result => {
      if (!signal.aborted) setChecked({ snapshot, open: result === 'open' });
    });
    return () => controller.abort();
  }, [current, original, visible, snapshot, fetcher]);
  const paused = loading ? { message: '正在更新首页，已保留所填内容。', retry: slow ? retry : undefined }
    : error ? { message: '暂时无法更新首页，请重试后再保存。', retry }
    : current && !visible && checked?.snapshot !== snapshot ? { message: '正在核对打卡时段。' }
    : current && (visible || checked?.open) ? undefined
    : { message: '未能核对原打卡时段，请重试或到打卡页查看。', retry };
  return <RecordSheet target={target} onClose={onClose} onSaved={onSaved} paused={paused}
    deadline={original && Date.parse(original.endsAt)} />;
}
