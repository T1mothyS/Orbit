import { createHash } from 'node:crypto';
import { z } from 'zod';
import { inspect, news } from './dot-once.js';
import { canonicalSourceUrl } from './digest-v2-contract.js';
import { photoPublicUrl } from './digest-v2-photo-sources.js';
import { equitySymbols, sections, type IndexClose, type DotStory } from '../src/utils/dot-reader.js';

// Optional fields extend the public submission only. The owner-once schema stays unchanged.
const link = news.shape.url.refine(s => !!photoPublicUrl(s) && !/[()[\]<>"']/.test(s) &&
  !/(^|\.)(example|example\.(com|org|net))$/.test(new URL(s).hostname));
const word = (max: number) => news.shape.title.max(max);
const article = news.extend({
  section: z.enum(sections).optional(),
  category: word(24).optional(),
  priority: z.number().int().min(1).max(99).optional(),
  paragraphs: z.array(word(1200)).min(1).max(12).optional(),
  sources: z.array(z.strictObject({ publisher: word(100), url: link })).max(5).optional(),
  imageHints: z.strictObject({ query: word(100).min(2), page: link.optional() }).optional(),
  topics: z.array(word(36)).max(6).optional(),
  eventKey: word(100).optional(),
  followUp: word(300).optional(),
});
const normalizeKey = (s:string) => s.normalize('NFKC').toLowerCase().replace(/[\p{P}\s]+/gu,'');
const submission = z.strictObject({
  date: z.iso.date(), items: z.array(article).min(1).max(27),
  marketNote: z.strictObject({text:word(320),publisher:word(80),url:link,published_at:news.shape.published_at}).optional(),
  closes: z.array(z.strictObject({
    symbol: z.enum(equitySymbols), date: z.iso.date(), close: z.number().positive().max(1000000), url: link,
  })).max(30).optional(),
  update: z.number().int().min(1).max(99).optional(),
});
export const dailyEditionSchema = z.toJSONSchema(submission, {target:'draft-7', io:'input'});
// Permit malformed URLs through the diagnostic transport only. Both tools use submission.parse.
export const preflightSchema = z.toJSONSchema(submission, {
  target: 'draft-7', io: 'input',
  override({ zodSchema, jsonSchema }) {
    if (zodSchema === link || zodSchema === news.shape.url) delete jsonSchema.pattern;
  },
});
const marker = '<!-- orbit.dot.v2 -->\n';

export interface Edition {
  date: string;
  title: string;
  number: number;
  items: DotStory[];
  rich?: boolean;
  closes?: IndexClose[];
  marketNote?: z.infer<typeof submission>['marketNote'];
}

export class EditionFieldError extends Error {
  constructor(readonly path: string, code: string) { super(code); }
}

function checkedDraft(draft: z.infer<typeof submission>) {
  const events = new Set<string>();
  const titles = new Set<string>();
  let leads = 0;
  const primary = new Set<string>();
  for (const [i, item] of draft.items.entries()) {
    const at = 'items[' + i + ']';
    if (!link.safeParse(item.url).success || primary.has(canonicalSourceUrl(item.url))) throw new EditionFieldError(at + '.url', 'INVALID_SOURCE');
    primary.add(canonicalSourceUrl(item.url));
    const key = item.eventKey ? normalizeKey(item.eventKey) : '';
    const title = normalizeKey(item.title);
    if (!title || (item.eventKey && (!key || events.has(key))) || titles.has(title)) throw new EditionFieldError(at + (titles.has(title) || !title ? '.title' : '.eventKey'), 'DUPLICATE');
    if (key) events.add(key);
    titles.add(title);
    if (item.section === 'lead') leads++;
    const urls = new Set([canonicalSourceUrl(item.url)]);
    for (const [j, source] of (item.sources ?? []).entries()) {
      const url = canonicalSourceUrl(source.url);
      if (!url || urls.has(url)) throw new EditionFieldError(at + '.sources[' + j + '].url', 'DUPLICATE_SOURCE');
      urls.add(url);
    }
    if ((item.paragraphs ?? []).join('').length > 5000) throw new EditionFieldError(at + '.paragraphs', 'ARTICLE_LENGTH');
    if ((item.section==='deep' || item.section==='focus') && !item.paragraphs?.length) throw new EditionFieldError(at + '.paragraphs', 'ARTICLE_INCOMPLETE');
  }
  if (leads > 3) throw new EditionFieldError('items', 'LEAD_LIMIT');
  return draft;
}

function titleFor(date: string, update?: number) {
  return 'Orbit 个人日报 · ' + date + (update ? ' · 加更 ' + update : '');
}

function excludeRepeats(draft:z.infer<typeof submission>, previous:DotStory[]) {
  const urls = new Set(previous.map(item=>canonicalSourceUrl(item.url)));
  const titles = new Set(previous.map(item=>normalizeKey(item.title)));
  const events = new Set(previous.flatMap(item=>item.eventKey?[normalizeKey(item.eventKey)]:[]));
  const items = draft.items.filter(item=>{
    if (urls.has(canonicalSourceUrl(item.url)) || titles.has(normalizeKey(item.title))) return false;
    // A continuing story needs fresh reporting and a stated development.
    return !item.eventKey || !events.has(normalizeKey(item.eventKey)) || !!item.followUp;
  });
  if (!items.length) throw Error('NO_NEW_ARTICLES');
  return {...draft,items};
}

export function inspectEdition(input: unknown, previous?: (date:string)=>DotStory[]) {
  const draft = submission.parse(input);
  const { date, update: number } = draft;
  const items = draft.items.map(({title,summary,why,published_at,publisher,url}) =>
    ({title,summary,why,published_at,publisher,url}));
  // Retain all former date, time, source, recipient and URL checks.
  const checked = inspect({date, items});
  if (draft.marketNote) {
    const age = Date.now()-Date.parse(draft.marketNote.published_at);
    if (!Number.isFinite(age) || age < 0 || age > 86400000) throw new EditionFieldError('marketNote.published_at', 'MARKET_WINDOW');
  }
  const rich = !!draft.marketNote || !!draft.closes?.length || draft.items.some(item => Object.keys(item).length > 6);
  // All original inputs must pass the contract before optional history filtering.
  if (rich) checkedDraft(draft);
  const accepted = rich && !number && previous ? excludeRepeats(draft,previous(date)) : draft;
  const body = rich
    ? '# ' + titleFor(date, number) + '\n' + marker + JSON.stringify(accepted)
    : checked.body.replace('\n', (number ? ' · 加更 ' + number : '') + '\n');
  return { date, count:accepted.items.length, body, number, contentHash: createHash('sha256').update(body).digest('hex') };
}

function parseRich(body: string): Edition | null {
  const at = body.indexOf('\n');
  if (at < 0 || !body.startsWith(marker, at + 1) || body.length > 800_000) return null;
  try {
    const draft = checkedDraft(submission.parse(JSON.parse(body.slice(at + 1 + marker.length))));
    const title = titleFor(draft.date, draft.update);
    if (body.slice(0, at) !== '# ' + title) return null;
    const explicit = draft.items.some(item => item.section === 'lead');
    const items: DotStory[] = draft.items.map(({published_at, ...item}, i) => ({
      ...item, time: published_at,
      section: !explicit && i === 0 ? 'lead' : item.section ?? 'brief',
    }));
    items.sort((a,b) => sections.indexOf(a.section!) - sections.indexOf(b.section!) ||
      (a.priority ?? 99) - (b.priority ?? 99));
    return { date: draft.date, title, number: draft.update ?? 0, items, rich: true, closes: draft.closes, marketNote:draft.marketNote };
  } catch { return null; }
}

export function parseEdition(body: string): Edition | null {
  if (body.startsWith('# Orbit 个人日报 · ')) return parseRich(body);
  const [heading, ...parts] = body.split('\n\n');
  const match = /^# AI 与科技日报 · (\d{4}-\d{2}-\d{2})(?: · 加更 ([1-9]\d?))?$/.exec(heading);
  if (!match || !parts.length || parts.length % 4 || parts.length > 108) return null;
  const items = [];
  for (let i = 0; i < parts.length; i += 4) {
    const prefix = '## ' + (1 + i / 4) + '. ';
    const source = /^\[([^\]\n]+)\]\((https:\/\/[^\s()]+)\) · (\S+)$/.exec(parts[i + 3]);
    if (!parts[i].startsWith(prefix) || !parts[i + 2].startsWith('为什么值得看 · ') ||
        !source || !Number.isFinite(Date.parse(source[3]))) return null;
    items.push({ title: parts[i].slice(prefix.length), summary: parts[i + 1],
      why: parts[i + 2].slice('为什么值得看 · '.length), publisher: source[1], url: source[2], time: source[3] });
  }
  return { date: match[1], title: heading.slice(2), number: Number(match[2] || 0), items };
}
export function publicationHours(edition: Edition) {
  const hours = Array<number>(24).fill(0);
  for (const item of edition.items) hours[new Date(Date.parse(item.time) + 8 * 3600000).getUTCHours()]++;
  return hours;
}

export function editionMarkdown(edition: Edition) {
  return ['# '+edition.title,...edition.items.map(item=>[
    '## '+item.title,item.summary,...item.paragraphs ?? [],item.why,item.followUp,
    '['+item.publisher+']('+item.url+') · '+item.time,
    ...(item.sources ?? []).map(s=>'['+s.publisher+']('+s.url+')'),
  ].filter(Boolean).join('\n\n'))].join('\n\n');
}
