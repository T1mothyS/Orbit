export function recipientLabel(email: string) {
  const at = email.lastIndexOf('@');
  return email.length > 24 && at > 6 ? email.slice(0, 6) + '…' + email.slice(at) : email;
}

export function localDate(value: string) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '时间未知';
  return date.toLocaleDateString('sv-SE');
}

export function localMinute(value: string) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '时间未知';
  return localDate(value) + ' ' + date.toLocaleTimeString('zh-CN', { hour:'2-digit', minute:'2-digit', hour12:false });
}
