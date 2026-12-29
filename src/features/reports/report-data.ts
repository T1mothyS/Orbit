import { hasFinalJsonStatus, isRecord, requestJson, type JsonFetcher } from '../../services/json-client';
import { isValidDateKey } from '../../utils/date-key';
import { sections, type ReaderIssue } from '../../utils/dot-reader';

export type EmailStatus = 'DISABLED' | 'QUEUED' | 'SENT' | 'FAILED';
export type DailyReportSource = 'local' | 'cloud';
type DeliveryStatus = 'RECEIVED' | 'CANDIDATE';

export interface DailyReportSummary extends ReaderIssue {
  hours?: number[];
  day?: {label: string; rows: string[]};
  shadow?: boolean;
  mediaReceipt?: { imageCount: number; candidateImageCount: number; mediaFailureCount: number; noImageReason: string | null; consecutiveNoImageReports: number; warnings: string[] } | null;
  id: string;
  date: string;
  headline: string | null;
  heroImageUrl: string | null;
  heroImageVisualKind?: 'photo' | 'archive_photo' | 'illustration' | 'placeholder' | null;
  heroImageCredit?: string | null;
  heroImageSourceUrl?: string | null;
  heroImageLicenseUrl?: string | null;
  excerpt: string;
  contentHash: string;
  publishedAt: string;
  updatedAt: string;
  source: DailyReportSource;
  deliveryStatus: DeliveryStatus;
  emailStatus?: EmailStatus;
  emailNotificationId: string | null;
}

export function isPublished(item: DailyReportSummary) {
  return !item.shadow && item.deliveryStatus === 'RECEIVED';
}

export function normalizeReportSummary(value: any): DailyReportSummary {
  return {
    ...value,
    source: value?.source === 'cloud' ? 'cloud' : 'local',
    deliveryStatus: value?.deliveryStatus === 'RECEIVED' ? 'RECEIVED' : 'CANDIDATE',
  };
}

const invalid = () => new Error('日报列表不完整，请重新读取。');

/** Unknown or unconfirmed delivery must stay out of the reader. A missing
 * status is not an old spelling of RECEIVED. */
export function receivedSummaries(rows: unknown) {
  if (!Array.isArray(rows)) throw invalid();
  const items: DailyReportSummary[] = [];
  for (const row of rows) {
    if (!isRecord(row)) throw invalid();
    const item = normalizeReportSummary(row);
    if (!isPublished(item)) continue;
    if (typeof row.id !== 'string' || !row.id.trim() || typeof row.date !== 'string' || !isValidDateKey(row.date)
      || (row.source !== undefined && row.source !== 'local' && row.source !== 'cloud')
      || (row.hours != null && (!Array.isArray(row.hours) || row.hours.length !== 24
        || row.hours.some(value => !Number.isSafeInteger(value) || value < 0)))
      || (row.emailStatus != null && (typeof row.emailStatus !== 'string'
        || !['DISABLED', 'QUEUED', 'SENT', 'FAILED'].includes(row.emailStatus)))
      || [row.headline, row.excerpt, row.contentHash, row.heroImageCredit, row.updatedAt, row.publishedAt,
        row.emailNotificationId, row.heroImageUrl, row.heroImageSourceUrl, row.heroImageLicenseUrl].some(value =>
        value != null && typeof value !== 'string')
      || (row.dotUpdate !== undefined && (typeof row.dotUpdate !== 'number' || !Number.isSafeInteger(row.dotUpdate)
        || row.dotUpdate < 0 || !item.contentHash || !/^[a-f0-9]{64}$/.test(item.contentHash)))) throw invalid();
    items.push(item);
  }
  return items;
}

export async function readReportPage(fetcher: JsonFetcher, limit: number, offset: number, signal: AbortSignal) {
  const url = `/api/daily-reports?limit=${limit}&offset=${offset}&view=received`;
  const { data, status } = await requestJson(url, {
    fetcher, signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    fallback: offset ? '更多日报加载失败' : '日报加载失败',
  });
  const { dot, reports, hasMore, total } = data;
  if (!hasFinalJsonStatus(data, status) || !Array.isArray(reports)
    || (data.view !== undefined && data.view !== 'received')
    || (data.offset !== undefined && data.offset !== offset)
    || (data.limit !== undefined && data.limit !== limit)
    || (dot !== undefined && typeof dot !== 'boolean')
    || (hasMore !== undefined && typeof hasMore !== 'boolean')
    || reports.length > limit) throw invalid();
  const next = offset + reports.length;
  if (total !== undefined && (typeof total !== 'number' || !Number.isSafeInteger(total) || total < 0
    || (reports.length > 0 && total < next) || (hasMore !== undefined && hasMore !== (next < total)))) throw invalid();
  const more = hasMore ?? (total !== undefined && next < total);
  if (more && !reports.length) throw invalid();
  return {
    reports: receivedSummaries(reports), dot: dot === true, hasMore: more,
    // Count the raw page, including filtered rows and overlap with previous pages.
    offset: next,
  };
}

export interface DailyReport extends DailyReportSummary {
  html: string;
}

const invalidDetail = () => new Error('日报正文或版次与当前选择不符，请重新读取。');

// Only the display contract is checked here. Content preparation stays on the server.
function readableMarket(value: unknown) {
  if (!isRecord(value) || !Array.isArray(value.missing) || !value.missing.every(text)
    || !Array.isArray(value.quotes)) return false;
  return value.quotes.every(q => isRecord(q) && [q.symbol, q.name, q.unit, q.provider, q.source].every(text)
    && (q.change == null || Number.isFinite(q.change)) && (q.stale === undefined || typeof q.stale === 'boolean')
    && (q.corroboration == null || text(q.corroboration))
    && Array.isArray(q.points) && q.points.length > 0 && q.points.every(point => isRecord(point)
      && text(point.date) && isValidDateKey(point.date) && Number.isFinite(point.value)
      && (point.source == null || text(point.source)) && (point.corroboration == null || text(point.corroboration))));
}

function text(value: unknown): value is string {
  return typeof value === 'string';
}

function readableStory(value: unknown) {
  if (!isRecord(value)) return false;
  if (typeof value.title !== 'string' || !value.title.trim() || typeof value.url !== 'string'
    || typeof value.publisher !== 'string' || typeof value.time !== 'string') return false;
  if ([value.summary, value.why, value.category, value.followUp].some(item => item != null && typeof item !== 'string')) return false;
  if (value.paragraphs != null && (!Array.isArray(value.paragraphs) || value.paragraphs.some(p => typeof p !== 'string'))) return false;
  if (value.sources != null && (!Array.isArray(value.sources) || value.sources.some(s =>
    !isRecord(s) || typeof s.url !== 'string' || typeof s.publisher !== 'string'))) return false;
  const image = value.image;
  if (image != null && (!isRecord(image) || !text(image.filename) || !image.filename.trim()
    || [image.caption, image.author, image.page, image.license, image.licenseUrl].some(v => v != null && !text(v)))) return false;
  return value.section == null || sections.some(key => key === value.section);
}

/** A dated URL may refer to the preferred issue, a named source, or an exact
 * edition. Confirm the selection before replacing the reader or marking a read. */
export async function readReportDetail(fetcher: JsonFetcher, date: string | undefined,
  source?: DailyReportSource, edition?: string | null, signal?: AbortSignal) {
  if (!date || !isValidDateKey(date)) throw new Error('日报日期无效');
  const query = new URLSearchParams();
  if (source) query.set('source', source);
  query.set('view', 'received');
  if (edition) query.set('edition', edition);
  const { data, status } = await requestJson(`/api/daily-reports/${date}?${query}`, {
    fetcher, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
    fallback: '日报加载失败',
  });
  if (!hasFinalJsonStatus(data, status) || (data.view !== undefined && data.view !== 'received')
    || !('report' in data)) throw invalidDetail();
  const reports = receivedSummaries(data.reports === undefined ? [] : data.reports);
  if (reports.some(item => item.date !== date)) throw invalidDetail();
  const [item] = receivedSummaries(data.report === null ? [] : [data.report]);
  if (!item) return { report: null, reports };
  if (item.date !== date || (source && item.source !== source) || (edition && item.contentHash !== edition)) throw invalidDetail();
  const { stories, rich, hours, day, mediaReceipt, market, marketNote } = item;
  if (stories && reports.length > 1) {
    const hashes = new Set(reports.map(summary => summary.contentHash));
    if (hashes.size !== reports.length || reports.some(summary => !summary.contentHash)
      || new Set(reports.map(summary => summary.id)).size !== reports.length
      || !reports.some(summary => summary.source === item.source
        && summary.id === item.id && summary.contentHash === item.contentHash)) throw invalidDetail();
  }
  const html = isRecord(data.report) ? data.report.html : undefined;
  if ((rich !== undefined && typeof rich !== 'boolean')
    || (stories !== undefined && (!Array.isArray(stories) || !stories.length || !stories.every(readableStory)))
    || (rich && (!stories || !item.contentHash))
    || (market != null && !readableMarket(market))
    || (marketNote != null && (!isRecord(marketNote)
      || ![marketNote.text, marketNote.publisher, marketNote.url, marketNote.published_at].every(text)))
    || (day != null && (typeof day.label !== 'string' || !Array.isArray(day.rows) || day.rows.some(row => typeof row !== 'string')))
    || (mediaReceipt != null && !Array.isArray(mediaReceipt.warnings))) throw invalidDetail();
  if ((!stories || (!rich && !hours)) && (typeof html !== 'string' || !html.trim())) throw invalidDetail();
  const report: DailyReport = { ...item, html: typeof html === 'string' ? html : '' };
  return { report, reports };
}
