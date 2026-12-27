import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { loadImageProcessor } from './runtime/image-processor.js';
import type { DotPhoto, DotStory } from '../src/utils/dot-reader.js';
import { controlledMediaFetch, getDailyReportMediaPublicOrigin, type DailyReportMediaOptions } from './daily-report-media-service.js';
import { approvedCommonsRule, discoverCommonsFile, findDigestPhotos, type PhotoCandidate } from './digest-v2-photos.js';
import { approvedWebPhotoRule, inspectPhotoPage, photoPublicUrl } from './digest-v2-photo-sources.js';
import { transformDigestImage } from './digest-v2-media.js';
import { digestMediaFetcher } from './digest-v2-relay.js';
import { topicArt } from './dot-art.js';
import { archivePhoto } from './dot-archive.js';
import { pictureSubjects } from './dot-topics.js';

export type SelectedPhoto = { index: number; photo: DotPhoto; bytes: Buffer };
export type PhotoFailure = { index: number; reason: 'unavailable'|'no_match'|'download'|'timeout'|'storage'|'limited' };
export interface DotPhotoOptions {
  fetcher?: typeof fetch;
  lookup?: DailyReportMediaOptions['lookup'];
  deadlineMs?: number;
  recent?: Set<string>;
  intervalMs?: number;
  permitted?: () => boolean;
}
const subjectTerms: [RegExp, string][] = [
  [/芯片|晶圆|半导体/,'semiconductor wafer'], [/数据中心|服务器机房/,'data center servers'],
  [/风力发电|风电/,'wind turbines'], [/太阳能电池板|光伏/,'solar panels'], [/火箭发射|运载火箭/,'rocket launch'],
  [/空间站/,'space station'], [/工业机械臂|机械手臂/,'robot arm'], [/高铁/,'high speed train'],
  [/四旋翼无人机/,'quadcopter'], [/海底光缆/,'submarine cable'], [/电动汽车充电/,'electric vehicle charging'],
  [/数码相机/,'digital camera'], [/显卡/,'graphics card'], [/智能手机/,'smartphone'],
  [/入耳式耳机/,'earbuds'], [/电池组/,'battery cells'], [/机械硬盘/,'hard disk drive'],
  [/北京地铁/,'Beijing subway'], [/智能手表/,'smartwatch'], [/通信卫星/,'communications satellite'],
];
export function queryFor(story: DotStory) {
  // Only an editorial hint or a known visual subject can initiate a search.
  const words = pictureSubjects(story);
  const term = story.imageHints?.query ?? subjectTerms.find(([pattern]) => pattern.test(words))?.[1] ?? '';
  return term.normalize('NFKC').replace(/[^\p{L}\p{N} -]/gu,' ').trim().slice(0,100);
}

export function matchesPhoto(candidate: Pick<PhotoCandidate,'title'|'description'>, query: string) {
  const text = (candidate.title + ' ' + candidate.description).toLowerCase().replace(/[_-]/g,' ');
  const terms = query.toLowerCase().split(/[\s-]+/).filter(t=>t.length>=2 && !['of','the','in','and','for','on'].includes(t));
  const singular = (word:string) => word.length > 3 ? word.replace(/s$/,'') : word;
  const words = new Set((text.match(/[a-z0-9]+/g) ?? []).map(singular));
  const hits = terms.filter(t => /^[a-z0-9]+$/.test(t) ? words.has(singular(t)) : text.includes(t));
  if (!terms.length || hits.length < Math.ceil(terms.length * .75)) return false;
  // Historical plots, logos and old maps can look like current reporting in a headline.
  if (/\b(?:chart|graph|diagram|infographic|logo|flag|icon|map|screenshot|statistics|timeline|publications|schematic|wiring symbols|flowchart)\b|diagramm|servicemodelle|图表|示意图|统计图|图标/i.test(text)) return false;
  if (/\b(?:ai generated|synthetic image|midjourney|stable diffusion|generative ai)\b|人工智能生成/i.test(text)) return false;
  return true;
}

async function readCandidate(candidate: PhotoCandidate, fetcher: typeof fetch, lookup: DotPhotoOptions['lookup']) {
  const {pageUrl, imageUrl} = candidate;
  const rule = new URL(pageUrl).hostname === 'commons.wikimedia.org'
    ? await approvedCommonsRule(pageUrl,imageUrl,fetcher,candidate)
    : await approvedWebPhotoRule(pageUrl,imageUrl,{},fetcher,candidate);
  const credit = rule.credit;
  if (!credit || !photoPublicUrl(credit.sourcePage) || !photoPublicUrl(credit.licenseUrl) ||
      !credit.author || credit.author.length > 180 || !rule.imageUrls?.includes(imageUrl) ||
      credit.author!==candidate.author || credit.licenseUrl!==candidate.licenseUrl ||
      credit.licenseName!==candidate.licenseName) throw Error('IMAGE_RIGHTS');
  let content: Buffer | undefined;
  await controlledMediaFetch(imageUrl,{
    fetcher,lookup,timeoutMs:9500,
    authorizeUrl(url) {
      if (url.href !== imageUrl || url.protocol !== 'https:' || !rule.imageHosts.includes(url.hostname)) throw Error('IMAGE_ORIGIN');
    },
    persistMedia(bytes, file) { content = bytes; return file; },
  });
  if (!content) throw Error('NO_BYTES');
  const result = await transformDigestImage(content);
  const { width, height } = result.info;
  if (width < 480 || height < 300 || width / height < .6 || width / height > 2.8) throw Error('IMAGE_SHAPE');
  const bytes = result.data;
  const filename = createHash('sha256').update(bytes).digest('hex') + '.jpg';
  const photo = {filename,author:credit.author,license:credit.licenseName,licenseUrl:credit.licenseUrl,
    caption:credit.caption, page:credit.sourcePage};
  return { photo, bytes };
}

let commonsCooldownUntil = 0;
// No image or redirect URL from the submission is trusted. Only public news
// subjects are used for search. Stop a rate-limited provider for this issue.
export async function selectPhotos(items: DotStory[], options: DotPhotoOptions = {}) {
  const chosen: SelectedPhoto[] = [], failures: PhotoFailure[] = [];
  const used = new Set(options.recent);
  const budget = AbortSignal.timeout(options.deadlineMs ?? 165000);
  const upstream = options.fetcher ?? digestMediaFetcher(() => {
    budget.throwIfAborted();
    if (options.permitted && !options.permitted()) throw Error('DOT_CANCELLED');
  }).fetcher;
  const blocked = new Set<string>();
  if (!options.fetcher && Date.now() < commonsCooldownUntil) blocked.add('wikimedia.org');
  let nextRequest = 0;
  let wikiFailures = 0;
  const fetcher: typeof fetch = async (input, init) => {
    const host = new URL(String(input)).hostname;
    const wiki = host.endsWith('.wikimedia.org');
    const provider = wiki ? 'wikimedia.org' : host;
    if (blocked.has(provider)) throw Error('PHOTO_LIMIT');
    const signal = AbortSignal.any([budget,...(init?.signal?[init.signal]:[])]);
    const headers = new Headers(init?.headers);
    if (wiki) {
      const wait = nextRequest - Date.now();
      if (wait > 0) await delay(wait, undefined, {signal});
      nextRequest = Date.now() + (options.intervalMs ?? 1900);
      const origin = getDailyReportMediaPublicOrigin();
      headers.set('user-agent','OrbitPersonalReader/1.0 (daily editorial illustrations' +
        (photoPublicUrl(origin + '/') ? ', '+origin : '') + ')');
    }
    signal.throwIfAborted();
    if (options.permitted && !options.permitted()) throw Error('DOT_CANCELLED');
    let response:Response;
    try {
      response = await upstream(input,{...init,headers,signal:AbortSignal.any([signal,AbortSignal.timeout(7000)])});
      if (wiki && response.ok) wikiFailures=0;
    } catch (error) {
      // Avoid a full issue's worth of repeated timeouts when a host is unreachable.
      if (wiki && ++wikiFailures>=2) blocked.add(provider);
      throw error;
    }
    if (response.status === 429 || response.status === 503) {
      blocked.add(provider);
      if (wiki && !options.fetcher) {
        const after = response.headers.get('retry-after') ?? '';
        const until = /^\d+$/.test(after) ? Date.now()+Number(after)*1000 : Date.parse(after);
        const now=Date.now();
        commonsCooldownUntil = Math.min(now+86400000,Math.max(now+15*60000,Number.isFinite(until) ? until : 0));
      }
      await response.body?.cancel();
      throw Error('PHOTO_LIMIT');
    }
    return response;
  };
  async function select(story: DotStory, index: number) {
    let reason: PhotoFailure['reason'] = 'no_match';
    try {
      budget.throwIfAborted();
      const page = story.imageHints?.page;
      const query = queryFor(story);
      const tryPhotos = async (photos:PhotoCandidate[]) => {
        const candidates = photos.filter(c=>matchesPhoto(c,query) && !used.has(c.pageUrl));
        for (const candidate of candidates.slice(0,2)) {
          budget.throwIfAborted();
          try {
            const found = await readCandidate(candidate, fetcher, options.lookup);
            if (used.has(found.photo.filename) || used.has(found.photo.page)) continue;
            used.add(found.photo.filename); used.add(found.photo.page);
            chosen.push({index,...found});
            return true;
          } catch { reason = 'download'; }
        }
        return false;
      };
      if (query && page && photoPublicUrl(page) && !new URL(page).search && !used.has(page)) {
        try {
          if (new URL(page).hostname==='commons.wikimedia.org') {
            const candidate = await discoverCommonsFile(page,fetcher);
            if (candidate && await tryPhotos([candidate])) return;
          } else if (new URL(page).origin===new URL(story.url).origin &&
              await tryPhotos((await inspectPhotoPage(page,fetcher)).candidates)) return;
        } catch { reason = 'unavailable'; }
      }
      if (query && !blocked.has('wikimedia.org')) {
        const result = (await findDigestPhotos([{storyId:String(index),query,providers:['commons']}],fetcher)).results[0];
        if (result.sources.some(s=>s.status==='failed')) reason='unavailable';
        if (await tryPhotos(result.candidates)) return;
      }
    } catch { reason = 'unavailable'; }
    const failure = ():PhotoFailure['reason'] => budget.aborted?'timeout':wikiFailures>=2?'unavailable':
      blocked.has('wikimedia.org')?'limited':reason;
    try {
      const archived = archivePhoto(story,used);
      if (archived) {
        chosen.push({index,...archived});
        if (failure()!=='no_match') failures.push({index,reason:failure()});
        return;
      }
    } catch { reason = 'storage'; }
    failures.push({index,reason:failure()});
    try {
      const art = await topicArt(story,used);
      if (art) chosen.push({index,...art});
    } catch { /* Keep the article and its recorded failure. */ }
  }
  for (let index=0;index<items.length;index++) {
    if (options.permitted && !options.permitted()) throw Error('DOT_CANCELLED');
    await select(items[index],index);
  }
  return { chosen, failures };
}

export async function mailPhoto(bytes: Buffer, lead:boolean) {
  const sharp = await loadImageProcessor();
  return sharp(bytes, {limitInputPixels:20_000_000}).resize({width:lead?900:480, height:lead?600:320,
    fit:'inside',withoutEnlargement:true}).jpeg({quality:74}).toBuffer();
}
