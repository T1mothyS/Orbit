import type { DeliveryReceipt, ReceiptAction, ReceiptAttempt, ReceiptPage, ReceiptTime } from '../../../utils/notification-receipt';

export const channels = { email: '邮件', in_app: '站内', browser: '浏览器' };
const format = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
export function receiptTime(value: ReceiptTime) {
  if (!value) return '未记录';
  const instant = Date.parse(value);
  return Number.isFinite(instant) ? format.format(instant) : '时间未知';
}

const states = {
  pending: '等待投递', sending: '投递中', failed: '投递失败', claimed: '正在准备', submitting: '正在提交',
  retry: '等待重试', requested: '已申请重试', paused: '已暂停', uncertain: '结果不明', review: '待核对',
  reviewed: '核对已结束', suppressed: '已停止', expired: '已过期', imported: '备份记录',
};
export const outcomes = {
  active: '处理中', accepted: '已接受', not_submitted: '未提交', rejected: '被拒绝', unknown: '结果不明', suppressed: '已停止',
};

export function receiptLabel(r: DeliveryReceipt) {
  if (r.state === 'imported') return states.imported;
  if (r.channel !== 'email') {
    if (r.viewedAt) return '已点击';
    if (r.displayedAt) return r.channel === 'browser' ? '系统已展示' : '卡片已显示';
    if (r.browserObservations.some(o => o.errorAt)) return '弹窗报错';
    if (r.deviceReceiptAt) return r.channel === 'browser' ? '浏览器已领取' : '卡片已加载';
  }
  if (r.acceptedAt) return { email: 'SMTP 已接受', in_app: '已写入聊天', browser: '已进入弹窗队列' }[r.channel];
  if (r.state === 'sent') return '缺少接收回执';
  // The existing gate stays "retry" after the last attempt. A null date
  // alone can also mean an interrupted job is immediately claimable.
  if (['retry', 'requested'].includes(r.state) && !r.actions.includes('pause')) return '已停止自动重试';
  return Object.hasOwn(states, r.state) ? states[r.state as keyof typeof states] : '状态未知';
}

export type Decision = {
  label: string;
  description: string;
  confirmLabel: string;
  action: ReceiptAction;
  result?: 'observed' | 'stop';
  acceptDuplicate?: true;
};
export function decisions(r: DeliveryReceipt): Decision[] {
  if (r.state === 'imported' || r.acceptedAt) return [];
  const options: Decision[] = [];
  if (r.actions.includes('pause')) options.push({
    action: 'pause', label: '暂停投递', confirmLabel: '确认暂停',
    description: '仅暂停这条通知。原截止时间不变，已经提交的请求无法撤回。',
  });
  if (r.actions.includes('resume')) options.push(r.requiresDuplicateConsent ? {
    action: 'resume', acceptDuplicate: true, label: '恢复投递', confirmLabel: '接受重复风险并恢复',
    description: '上一次可能已经送达。请先检查收件箱，恢复后可能再次收到同一封邮件。',
  } : {
    action: 'resume', label: '恢复投递', confirmLabel: '确认恢复',
    description: '仅恢复这条通知。系统仍会检查当前偏好、剩余次数和原截止时间。',
  });
  if (r.actions.includes('review')) options.push({
    action: 'review', result: 'observed', label: '我已收到', confirmLabel: '确认已收到',
    description: '请先核实已收到这条通知。确认后停止补投，只记录你的核对结果。',
  }, {
    action: 'review', result: 'stop', label: '停止补投', confirmLabel: '确认停止补投',
    description: '即使没有收到，也结束这条通知的核对。此操作无法撤销，已提交的请求仍可能送达。',
  });
  return options;
}

function observed(value: ReceiptTime) {
  return value === null || (typeof value === 'string' && value.length === 24 && Number.isFinite(Date.parse(value))
    && new Date(value).toISOString() === value);
}

function isAttempt(a: ReceiptAttempt) {
  return !!a && Number.isInteger(a.number) && typeof a.outcome === 'string' && Object.hasOwn(outcomes, a.outcome);
}
function isReceipt(r: DeliveryReceipt) {
  return !!r && typeof r.deliveryId === 'string' && !!r.deliveryId && typeof r.channel === 'string'
    && Object.hasOwn(channels, r.channel) && typeof r.state === 'string'
    && typeof r.revision === 'string' && /^[0-9a-f]{64}$/.test(r.revision)
    && Array.isArray(r.actions) && r.actions.every(a => ['pause', 'resume', 'review'].includes(a))
    && typeof r.requiresDuplicateConsent === 'boolean' && typeof r.missingOccurrence === 'boolean'
    && [r.acceptedAt, r.deviceReceiptAt, r.displayedAt, r.viewedAt].every(observed)
    && (r.acceptedAt ? r.acceptedBy === (r.channel === 'email' ? 'smtp' : r.channel) : r.acceptedBy === null)
    && (r.review === null || (!!r.review?.at && observed(r.review.at) && ['observed', 'stop'].includes(r.review.result)))
    && Array.isArray(r.attempts) && r.attempts.every(isAttempt)
    && (r.importedHistory === null || (Array.isArray(r.importedHistory) && r.importedHistory.every(isAttempt)))
    && Array.isArray(r.browserObservations) && (r.channel === 'browser' || r.browserObservations.length === 0)
    && r.browserObservations.every(o =>
      !!o?.receivedAt && [o.receivedAt, o.issuedAt, o.displayedAt, o.viewedAt, o.errorAt].every(observed));
}

export async function fetchReceipts(request: typeof fetch, attention: boolean, before: string | null, signal: AbortSignal) {
  const query = new URLSearchParams();
  if (attention) query.set('attention', '1');
  if (before) query.set('before', before);
  const response = await request('/api/notifications/receipts' + (query.size ? '?' + query : ''), {
    cache: 'no-store', signal,
  });
  if (!response.ok) throw new Error('无法读取投递记录');
  const page: ReceiptPage = await response.json();
  if (!Array.isArray(page?.items) || page.items.length > 10 || !page.items.every(row =>
      typeof row?.title === 'string' && typeof row.scheduledAt === 'string' && isReceipt(row.receipt))
      || new Set(page.items.map(row => row.receipt.deliveryId)).size !== page.items.length
      || (page.nextBefore !== null && (!page.items.length || typeof page.nextBefore !== 'string'
        || !page.nextBefore || page.nextBefore === before || page.nextBefore.length > 200))) {
    throw new Error('投递记录格式不完整');
  }
  return page;
}

export async function sendDecision(request: typeof fetch, current: DeliveryReceipt, choice: Decision, signal: AbortSignal) {
  const { action, result, acceptDuplicate } = choice;
  const response = await request('/api/notifications/' + encodeURIComponent(current.deliveryId) + '/control', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
    body: JSON.stringify({ action, result, acceptDuplicate, revision: current.revision, confirm: true }),
  });
  if ([401, 403, 404, 409].includes(response.status)) return null;
  if (!response.ok) throw new Error('无法确认操作结果');
  const { receipt }: { receipt: DeliveryReceipt } = await response.json();
  if (!isReceipt(receipt) || receipt.deliveryId !== current.deliveryId || receipt.channel !== current.channel
      || current.revision === receipt.revision || (action === 'pause' && receipt.state !== 'paused')
      || (action === 'resume' && !['pending', 'failed', 'retry', 'requested', 'uncertain'].includes(receipt.state))
      || (action === 'review' && (receipt.state !== 'reviewed' || receipt.review?.result !== result))) {
    throw new Error('无法核对操作结果');
  }
  return receipt;
}
