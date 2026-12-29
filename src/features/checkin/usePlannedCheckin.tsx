import { useRef, useState } from 'react';
import { useReconnectRead } from '../../hooks/useReconnectRead';
import { usePageRequest } from '../../hooks/usePageRequest';
import { readCheckinSlot, savePlannedCheckin } from '../../services/checkin-slots';
import { Button } from '../../ui';
import { CHECKIN_OUTCOME_LABELS, checkinRecordSummary, type CheckinEntry, type CheckinRecord, type CheckinValues } from '../../utils/checkin';
import { checkinChanged, localCheckinTime } from './api';

type Check = { slot: CheckinEntry; timezone: string; state: 'unknown' | 'checking' | 'failed' | 'open' | 'existing'; record?: CheckinRecord };

function resultText(check: Check) {
  const { record, slot } = check;
  if (check.state === 'checking') return '正在核对打卡…';
  if (check.state === 'open') return '原时段尚未登记。';
  if (check.state === 'failed') return '未能核对原打卡时段，请稍后重试。';
  if (!record) return '打卡结果待核对，请先查看原时段。';
  const summary = [CHECKIN_OUTCOME_LABELS[record.outcome], checkinRecordSummary(record, slot.config.unit)].filter(Boolean);
  return '该时段已有记录，' + summary.join(' · ');
}

// Keep each unresolved slot separate. A new tap on another card must not
// forget an unresolved write or grant undo on someone else's completion.
export function usePlannedCheckin(mode: 'quick' | 'form' = 'quick') {
  const request = usePageRequest();
  const [checks, setChecks] = useState<Check[]>([]);
  const reading = useRef(new Set<string>());
  const blocked = (slot: CheckinEntry) => checks.some(item => item.slot.instanceId === slot.instanceId && item.state !== 'open');

  function show(check: Check) {
    setChecks(current => [...current.filter(item => item.slot.instanceId !== check.slot.instanceId && item.state !== 'open'), check]);
    if (mode === 'quick' && check.state === 'existing') checkinChanged('read');
  }
  async function verify({ slot, timezone }: Check) {
    if (reading.current.has(slot.instanceId)) return;
    reading.current.add(slot.instanceId);
    show({ slot, timezone, state: 'checking' });
    const found = await readCheckinSlot(request, undefined, slot, timezone).catch(() => undefined);
    reading.current.delete(slot.instanceId);
    if (!found || found === 'open') show({ slot, timezone, state: found || 'failed' });
    else show({ slot, timezone, state: 'existing', record: found });
  }
  useReconnectRead(checks.some(check => check.state === 'failed'), async () => {
    await Promise.all(checks.filter(check => check.state === 'failed').map(verify));
  });
  async function submit(slot: CheckinEntry, timezone: string, values: CheckinValues, actualAt?: string, remember?: boolean) {
    if (blocked(slot)) return;
    const receipt = await savePlannedCheckin(request, slot, timezone, values, actualAt, remember);
    if (receipt.state === 'created') {
      setChecks(current => current.filter(item => item.slot.instanceId !== slot.instanceId));
      return receipt.record;
    }
    show({ slot, timezone, ...receipt });
  }
  const feedback = checks.map(check => <div key={check.slot.instanceId} className="checkin-feedback checkin-receipt" role="status">
    <span>{check.slot.config.name} · {localCheckinTime(check.slot.startsAt, check.timezone).replace('T', ' ')} · {resultText(check)}</span>
    {check.state !== 'open' && <Button type="button" size="small" variant="quiet" loading={check.state === 'checking'}
      onClick={() => void verify(check)}>核对打卡</Button>}
  </div>);
  return { submit, blocked, feedback };
}
