import { z } from 'zod';
import { canonicalSourceUrl, digestHash } from './digest-v2-contract.js';
const text = z.string().trim().min(1).max(3000).refine(s =>
  !/[\u0000-\u0008\u000b-\u001f\u007f]|(?:Bearer\s+|\bdrr_|\bsk-|(?:api[_-]?key|password|secret)\s*[:=]|\/(?:Users|home)\/|[a-z]:\\)/i.test(s));
export const sourceAddress = z.string().max(2048).regex(/^https:\/\/[^\s/@?#\\]+(?:\/[^\s#\\]*)?$/).refine(s =>
  !/[\u0000-\u0020\u007f]|%(?:0[0-9a-f]|1[0-9a-f]|7f)/i.test(s) && !!canonicalSourceUrl(s) && !new URL(s).hostname.endsWith('.'));
const timestamp = z.iso.datetime({ offset: true });
const levels = z.enum(['高', '中', '低']);
const category = z.enum(['人工智能与 AI Agent','科技与互联网','开源软件与开发工具','家庭服务器、PVE、NAS 和自托管服务',
  '自动化办公与个人知识管理','国内外重要动态','值得深入阅读的文章']);
const article = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]{1,100}$/), category, title: text, published_at: z.union([timestamp, z.iso.date()]),
  published_precision: z.enum(['source_date','timestamp']),
  sources: z.array(z.strictObject({ name: text, url: sourceAddress, role: z.enum(['primary','corroborating']) })).min(1).max(12),
  fact: text, abstract_zh: text, analysis: text, relevance: text, priority: levels,
  keywords: z.array(text).min(1).max(20), confidence: z.strictObject({ level: levels, basis: text }), image_url: z.null()
});
const input = z.strictObject({
  dry_run: z.literal(true),
  edition: z.strictObject({
    schema_version: z.literal('experiment/v1'), mode: z.literal('validation_only'),
    profile: z.literal('scheduled_smoke_test_3_items').optional(),
    edition_id: z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/),
    edition_date: z.iso.date(), timezone: z.literal('Asia/Shanghai'),
    window: z.strictObject({ start: timestamp, end: timestamp, date_only_policy: text }),
    summary: z.array(text).min(1).max(12), items: z.array(article).min(3).max(15),
    personal: z.strictObject({ fictional: z.literal(true), tasks: z.array(z.string()).max(0) })
  })
});
export const DOT_SCHEMA = z.toJSONSchema(input, { target: 'draft-7', io: 'input' });
type Edition = z.infer<typeof input>['edition'];
const day = (ms: number) => new Date(ms + 8 * 3600000).toISOString().slice(0,10);
function validate(e: Edition) {
  if (e.profile ? e.items.length !== 3 : e.items.length < 10) throw new Error('DOT_ITEM_COUNT');
  const start = Date.parse(e.window.start), end = Date.parse(e.window.end);
  if (!Number.isFinite(start) || !Number.isFinite(end) || !(end > start && end - start <= 48 * 3600000 && day(end) === e.edition_date)) throw new Error('DOT_WINDOW');
  const seen = new Set<string>();
  for (const story of e.items) {
    const dateOnly = story.published_precision === 'source_date';
    const ms = Date.parse(story.published_at);
    if (!Number.isFinite(ms) || dateOnly !== (story.published_at.length === 10) || (dateOnly
        ? story.published_at < day(start) || story.published_at > day(end) : ms < start || ms > end)) throw new Error('DOT_DATE');
    if (!story.sources.some(s => s.role === 'primary')) throw new Error('DOT_PRIMARY');
    if (new Set(story.keywords).size !== story.keywords.length) throw new Error('DOT_KEYWORDS');
    for (const key of ['id:'+story.id, 'title:'+story.title.normalize('NFKC').toLowerCase().replace(/\s+/g,''),
      ...story.sources.map(s => 'url:'+canonicalSourceUrl(s.url))]) {
      if (seen.has(key)) throw new Error('DOT_DUPLICATE');
      seen.add(key);
    }
  }
}


export function inspect(args:unknown) {
  const result = input.safeParse(args);
  if (!result.success) throw Error('DOT_FORMAT');
  const {edition}=result.data;
  if (edition.items.some(x=>x.image_url!==null)) throw Error('DOT_MEDIA');
  validate(edition);
  const normalized = edition.items.map(story=>({...story,sources:story.sources.map(source=>({...source,url:canonicalSourceUrl(source.url)}))}));
  return { editionHash:digestHash(edition), date:edition.edition_date, count:edition.items.length, contentHash:digestHash([edition.edition_date,edition.summary,normalized]) };
}
