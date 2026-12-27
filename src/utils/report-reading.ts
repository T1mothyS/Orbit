interface ReportIdentity {
  id: string;
  contentHash?: string;
  shadow?: boolean;
  deliveryStatus: string;
}

const storageKey = (userId: string) => 'orbit:report-reads:' + userId;
export const reportVersion = (report: ReportIdentity) => report.id + ':' + (report.contentHash || '');

export function reportReads(userId: string): string[] {
  try {
    const values = JSON.parse(localStorage.getItem(storageKey(userId)) || '[]');
    if (Array.isArray(values)) return values.filter(value => typeof value === 'string');
  } catch { /* Reading remains available without browser storage. */ }
  return [];
}

export function markReportRead(userId: string, report: ReportIdentity) {
  if (!report.id || report.shadow || report.deliveryStatus !== 'RECEIVED') return;
  const key = reportVersion(report);
  const recent = reportReads(userId).filter(value => value !== key);
  try { localStorage.setItem(storageKey(userId), JSON.stringify([key, ...recent.slice(0, 99)])); }
  catch { /* Private browsing may disable persistence. */ }
}
