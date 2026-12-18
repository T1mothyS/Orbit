import { dotEnabled } from './runtime/dot-local.js';
import { z } from 'zod';
import { canonicalSourceUrl, digestHash } from './digest-v2-contract.js';

export const DOT_SCOPE = 'daily_report:dot_draft';
export const DOT_TOOL = 'daily_report.dot_draft_v2';
export { dotEnabled };
export function dotAllowed(user: string) {
  return dotEnabled() && typeof user === 'string' && Boolean(user) && (process.env.ORBIT_DOT_USERS || '').split(',').map(s => s.trim()).includes(user);
}

const text = z.string().trim().min(1).max(3000).refine(s =>
  !/[\u0000-\u0008\u000b-\u001f\u007f]|(?:Bearer\s+|\bdrr_|\bsk-|(?:api[_-]?key|password|secret)\s*[:=]|\/(?:Users|home)\/|[a-z]:\\)/i.test(s));
const url = z.string().max(2048).regex(/^https:\/\/[^\s/]+(?:\/|$)/).refine(s => !!canonicalSourceUrl(s));
const timestamp = z.iso.datetime({ offset: true });
const levels = z.enum(['高', '中', '低']);
const category = z.enum(['人工智能与 AI Agent','科技与互联网','开源软件与开发工具','家庭服务器、PVE、NAS 和自托管服务',
  '自动化办公与个人知识管理','国内外重要动态','值得深入阅读的文章']);
const article = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]{1,100}$/), category, title: text, published_at: z.union([timestamp, z.iso.date()]),
  published_precision: z.enum(['source_date','timestamp']),
  sources: z.array(z.strictObject({ name: text, url, role: z.enum(['primary','corroborating']) })).min(1).max(12),
  fact: text, abstract_zh: text, analysis: text, relevance: text, priority: levels,
  keywords: z.array(text).min(1).max(20), confidence: z.strictObject({ level: levels, basis: text }), image_url: url.nullable()
});
const input = z.strictObject({
  dry_run: z.boolean(),
  edition: z.strictObject({
    schema_version: z.literal('experiment/v1'), mode: z.literal('local_validation_only'),
    profile: z.literal('scheduled_smoke_test_3_items').optional(),
    edition_id: z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/),
    edition_date: z.iso.date(), timezone: z.literal('Asia/Shanghai'),
    window: z.strictObject({ start: timestamp, end: timestamp, date_only_policy: text }),
    summary: z.array(text).min(1).max(12), items: z.array(article).min(3).max(15),
    personal: z.strictObject({ fictional: z.literal(true), tasks: z.array(z.strictObject({ time: timestamp, title: text, note: text })).max(12) })
  })
});
export const DOT_SCHEMA = z.toJSONSchema(input, { target: 'draft-7', io: 'input' });
type Edition = z.infer<typeof input>['edition'];
const day = (ms: number) => new Date(ms + 8 * 3600000).toISOString().slice(0,10);
function validate(e: Edition) {
  if (e.profile ? e.items.length !== 3 : e.items.length < 10) throw new Error('DOT_ITEM_COUNT');
  const start = Date.parse(e.window.start), end = Date.parse(e.window.end);
  if (!(end > start && end - start <= 48 * 3600000 && day(end) === e.edition_date)) throw new Error('DOT_WINDOW');
  const seen = new Set<string>();
  for (const story of e.items) {
    const dateOnly = story.published_precision === 'source_date';
    const ms = Date.parse(story.published_at);
    if (dateOnly !== (story.published_at.length === 10) || (dateOnly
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

// Local, single process only. No DB, files, remote fetch, editorial publication or delivery.
type Draft = { edition: Pick<Edition, 'edition_date' | 'summary' | 'items'>; id: string; hash: string; created: number; user: string };
const drafts = new Map<string, Draft>();
const aliases = new Map<string, string>();
function purge() {
  for (const [k,v] of drafts) if (Date.now() - v.created >= 86400000 || !dotAllowed(v.user)) drafts.delete(k);
  for (const [key, target] of aliases) if (!drafts.has(target)) aliases.delete(key);
}
export function acceptDot(user: string, args: unknown) {
  if (!dotAllowed(user)) throw new Error('DOT_DISABLED');
  const result = input.safeParse(args);
  if (!result.success) throw new Error('DOT_FORMAT');
  const { dry_run, edition } = result.data;
  validate(edition);
  if (Buffer.byteLength(JSON.stringify(edition)) > 192000) throw new Error('DOT_TOO_LARGE');
  const display = { edition_date: edition.edition_date, summary: edition.summary,
    items: edition.items.map(story => ({ ...story, image_url: null,
      sources: story.sources.map(source => ({ ...source, url: canonicalSourceUrl(source.url) })) })) };
  const hash = digestHash(display);
  const id = 'dot-' + digestHash([user, edition.edition_date, edition.edition_id]);
  const receipt = { contentHash: hash, count: edition.items.length, sent: false, published: false };
  if (dry_run) return { ...receipt, status: 'VALIDATED' };
  purge();
  const old = drafts.get(aliases.get(id) ?? id);
  if (old && old.hash !== hash) throw new Error('DOT_EDITION_CONFLICT');
  const duplicate = [...drafts.values()].find(d => d.user === user && d.hash === hash);
  if (duplicate) {
    if (!old) {
      if (aliases.size >= 128) throw new Error('DOT_CAPACITY');
      aliases.set(id, duplicate.id);
    }
    return { ...receipt, status: 'ALREADY_SAVED', previewUrl: `/reports/${edition.edition_date}?shadow=${duplicate.id}` };
  }
  if (drafts.size >= 64) throw new Error('DOT_CAPACITY');
  drafts.set(id, { user, hash, id, created: Date.now(), edition: display });
  return { ...receipt, status: 'DRAFT_SAVED', previewUrl: `/reports/${edition.edition_date}?shadow=${id}` };
}

const esc = (s: string) => s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');
function summary(d: Draft) {
  const at = new Date(d.created).toISOString();
  return { id: d.id, date: d.edition.edition_date, headline: 'Dot 草稿 · '+d.edition.items[0].title,
    excerpt: d.edition.summary[0], heroImageUrl: null, contentHash: d.hash, publishedAt: at, updatedAt: at,
    source: 'cloud', deliveryStatus: 'CANDIDATE', emailStatus: 'DISABLED', emailNotificationId: null, shadow: true };
}
export function dotList(user: string) {
  purge();
  return [...drafts.values()].filter(d => d.user === user).map(summary);
}
export function dotView(user: string, date: string, id: string) {
  purge();
  const draft = drafts.get(id);
  if (!draft || draft.user !== user || draft.edition.edition_date !== date) return null;
  const e = draft.edition;
  const stories = e.items.map(s => `<section><h2>${esc(s.title)}</h2>
    <p>${esc(s.category)} · ${esc(s.published_at)} · 优先级${esc(s.priority)}</p>
    <p><strong>事实</strong> ${esc(s.fact)}</p><p>${esc(s.abstract_zh)}</p>
    <p><strong>分析</strong> ${esc(s.analysis)}</p><p>${esc(s.relevance)}</p>
    <p>可信度${esc(s.confidence.level)} · ${esc(s.confidence.basis)}</p>
    <p>${s.sources.map(x => `<a href="${esc(canonicalSourceUrl(x.url))}" target="_blank" rel="noopener noreferrer">${esc(x.name)}</a>`).join(' · ')}</p></section>`);
  const html = `<article><h2>Dot 本地预览 · 未发布</h2><p>仅显示日期的来源未核实具体时间。草稿不会发信或写入日程。</p>
    ${e.summary.map(s => '<p>'+esc(s)+'</p>').join('')}${stories.join('')}</article>`;
  return { ...summary(draft), html, markdown: '' };
}
