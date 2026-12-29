import type * as activity from './activity-store.js';
import { isValidDateKey } from './date-key.js';

export interface CompletionFields {
  completedDate?: unknown;
  completedAt?: unknown;
  note?: unknown;
  amountCents?: unknown;
  currency?: unknown;
  billDate?: unknown;
}

export function validateProof(input: CompletionFields) {
  if (input.note != null && (typeof input.note !== 'string' || /[\0\uD800-\uDFFF]/u.test(input.note))) {
    throw new Error('完成备注格式不正确');
  }
  if (input.billDate != null && input.billDate !== '' && (typeof input.billDate !== 'string' || !isValidDateKey(input.billDate))) {
    throw new Error('账单日期格式不正确');
  }
  if (typeof input.note === 'string' && input.note.trim().length > 10_000) throw new Error('完成备注不能超过 10000 个字符');
  if (input.currency != null && input.currency !== ''
    && (typeof input.currency !== 'string' || !/^[A-Za-z]{3}$/.test(input.currency))) {
    throw new Error('币种代码必须是 3 位字母');
  }
  // Clients send integer cents or null. Number('') and rounding must not silently change a receipt.
  const cents = input.amountCents;
  if (cents != null && ((typeof cents !== 'number' && !(typeof cents === 'string' && /^\d+$/.test(cents.trim())))
    || !Number.isSafeInteger(Number(cents)) || Number(cents) < 0)) {
    throw new Error('金额必须是有效的非负整数');
  }
}

// A retry may omit proof fields. It must never overwrite them, even across entry points.
export function matches(input: CompletionFields, saved: activity.CompletionRecord) {
  return (input.note === undefined || (String(input.note ?? '').trim() || null) === saved.note)
    && (input.amountCents === undefined || (input.amountCents === null ? null : Number(input.amountCents)) === saved.amountCents)
    && (input.currency === undefined || String(input.currency || 'CNY').toUpperCase() === saved.currency)
    && (input.billDate === undefined || (String(input.billDate ?? '') || null) === saved.billDate);
}
