import { scheduleFields } from '../../../utils/schedule-time';
import { hasFinalJsonStatus, requestJson } from '../../../services/json-client';
import type { DeliveryReceipt, ReceiptAction, ReceiptAttempt, ReceiptPage, ReceiptTime } from '../../../utils/notification-receipt';

export const channels = { email: '邮件', in_app: '站内', browser: '浏览器', push: '手机推送' };

export function receiptTime(value: ReceiptTime) {
  if (!value) return '未记录';
  // Project each instant in the current device zone. A legacy date alone has no time of day.
  const fields = scheduleFields(value);
  if (!fields) return '时间未知';
  const day = fields.date.replace(/-/g, '/');
  return fields.time ? day + ' ' + fields.time : day;
}

const states = {
  invalid: '回执异常', pending: '等待投递', sending: '投递中', failed: '投递失败', claimed: '正在准备', submitting: '正在提交',
  retry: '等待重试', requested: '已申请重试', paused: '已暂停', uncertain: '结果不明', review: '待核对',
  reviewed: '核对已结束', suppressed: '已停止', expired: '已过期', imported: '备份记录',
};
export const outcomes = {
  active: '处理中', accepted: '已接受', not_submitted: '未提交', rejected: '被拒绝', unknown: '结果不明', suppressed: '已停止',
};

export function receiptLabel(r: DeliveryReceipt) {
  if (r.state === 'imported') return states.imported;
  if (r.channel === 'push') {
    if (r.viewedAt) return '已点击';
    if (r.displayedAt) return '系统已展示';
    if (r.deviceReceiptAt) return '手机已收到';
    if (r.state === 'invalid') return states.invalid;
  } else if (r.channel !== 'email') {
    if (r.viewedAt) return '已点击';
    if (r.displayedAt) return r.channel === 'browser' ? '系统已展示' : '卡片已显示';
    if (r.browserObservations.some(o => o.errorAt)) return '弹窗报错';
    if (r.deviceReceiptAt) return r.channel === 'browser' ? '浏览器已领取' : '卡片已加载';
  }
  if (r.acceptedAt) return { email: 'SMTP 已接受', in_app: '已写入聊天', browser: '已进入弹窗队列', push: 'FCM 已接受' }[r.channel];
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
  if (r.state === 'imported' || r.state === 'invalid' || r.review || r.acceptedAt) return [];
  const options: Decision[] = [];
  if (r.actions.includes('pause')) options.push({
    action: 'pause', label: '暂停投递', confirmLabel: '确认暂停',
    description: '仅暂停这条通知。原截止时间不变，已经提交的请求无法撤回。',
  });
  if (r.actions.includes('resume')) options.push(r.requiresDuplicateConsent ? {
    action: 'resume', acceptDuplicate: true, label: '恢复投递', confirmLabel: '接受重复风险并恢复',
    description: r.channel === 'push'
      ? '上一次推送可能已经送达。请先查看这台手机的通知，恢复后可能再次收到同一条提醒。'
      : '上一次可能已经送达。请先检查收件箱，恢复后可能再次收到同一封邮件。',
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
function isPushReceipt(r: DeliveryReceipt) {
  if (typeof r.unavailable !== 'boolean' || !Number.isSafeInteger(r.previousAttempts) || r.previousAttempts < 0
      || r.deviceReceiptAt !== null || r.displayedAt !== null || r.viewedAt !== null || r.importedHistory !== null) return false;
  if (r.missingOccurrence || (r.state === 'sent' && !r.acceptedAt)) return false;
  if (r.state === 'invalid' || r.review || r.acceptedAt) return !r.actions.length && !r.requiresDuplicateConsent;
  if (r.actions.length && r.attempts.some(a => a.outcome === 'active' || a.outcome === 'accepted'
      || a.lateAcceptedAt !== null)) return false;
  const resume = r.actions.includes('resume');
  const uncertain = r.previousAttempts > 0 || r.attempts.some(a => a.outcome === 'unknown');
  return (!resume || (r.state === 'paused' && !!r.pausedAt && observed(r.pausedAt) && !r.unavailable && !r.actions.includes('pause')))
    && r.requiresDuplicateConsent === (resume && uncertain);
}

function isReceipt(r: DeliveryReceipt) {
  return !!r && typeof r.deliveryId === 'string' && !!r.deliveryId && typeof r.channel === 'string'
    && Object.hasOwn(channels, r.channel) && typeof r.state === 'string'
    && typeof r.revision === 'string' && /^[0-9a-f]{64}$/.test(r.revision)
    && Array.isArray(r.actions) && r.actions.every(a => ['pause', 'resume', 'review'].includes(a))
    && typeof r.requiresDuplicateConsent === 'boolean' && typeof r.missingOccurrence === 'boolean'
    && [r.acceptedAt, r.deviceReceiptAt, r.displayedAt, r.viewedAt].every(observed)
    && (r.acceptedAt ? r.acceptedBy === ({ email: 'smtp', push: 'fcm', in_app: 'in_app', browser: 'browser' })[r.channel]
      : r.acceptedBy === null)
    && (r.review === null || (!!r.review?.at && observed(r.review.at) && ['observed', 'stop'].includes(r.review.result)))
    && Array.isArray(r.attempts) && r.attempts.every(isAttempt)
    && (r.importedHistory === null || (Array.isArray(r.importedHistory) && r.importedHistory.every(isAttempt)))
    && (r.channel !== 'push' || isPushReceipt(r))
    && Array.isArray(r.browserObservations) && (r.channel === 'browser' || r.browserObservations.length === 0)
    && r.browserObservations.every(o =>
      !!o?.receivedAt && [o.receivedAt, o.issuedAt, o.displayedAt, o.viewedAt, o.errorAt].every(observed));
}

const pushReceipts = '/api/android-push/notifications';
export async function fetchReceipts(request: typeof fetch, attention: boolean, before: string | null, signal: AbortSignal,
  mobile = false): Promise<ReceiptPage> {
  const query = new URLSearchParams();
  if (attention) query.set('attention', '1');
  if (before) query.set('before', before);
  const endpoint = mobile ? pushReceipts : '/api/notifications/receipts';
  const { data: page, status } = await requestJson(endpoint + (query.size ? '?' + query : ''), {
    fetcher: request, signal, fallback: '无法读取投递记录',
  });
  if (!hasFinalJsonStatus(page, status) || !Array.isArray(page.items) || page.items.length > 10 || !page.items.every(row =>
      typeof row?.title === 'string' && typeof row.scheduledAt === 'string' && isReceipt(row.receipt)
      && mobile === (row.receipt.channel === 'push')
      && (!mobile || typeof row.deviceLabel === 'string' || (row.deviceLabel === null
        && !row.receipt.actions.includes('pause') && !row.receipt.actions.includes('resume'))))
      || new Set(page.items.map(row => row.receipt.deliveryId)).size !== page.items.length
      || (page.nextBefore !== null && ((!page.items.length && !(mobile && attention)) || typeof page.nextBefore !== 'string'
        || !page.nextBefore || page.nextBefore === before || page.nextBefore.length > 200))) {
    throw new Error('投递记录格式不完整');
  }
  return { items: page.items, nextBefore: page.nextBefore };
}

export async function sendDecision(request: typeof fetch, current: DeliveryReceipt, choice: Decision, signal: AbortSignal) {
  const { action, result, acceptDuplicate } = choice;
  const endpoint = current.channel === 'push' ? pushReceipts : '/api/notifications';
  const response = await request(endpoint + '/' + encodeURIComponent(current.deliveryId) + '/control', {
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
