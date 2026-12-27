import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import * as store from './activity-store.js';
import { withPersistenceTransaction } from './persistence.js';
import { photoPublicUrl } from './digest-v2-photo-sources.js';
import { storeProvidedDailyReportMedia, verifyStoredDailyReportMedia } from './daily-report-media-service.js';
import type { SelectedPhoto, PhotoFailure } from './dot-photos.js';
import type { DotMarket, DotStory } from '../src/utils/dot-reader.js';
import type { Edition } from './dot-edition.js';

const file = z.string().regex(/^[0-9a-f]{64}\.jpg$/);
const link = z.string().refine(url=>!!photoPublicUrl(url));
const label = z.string().min(1).max(300);
const index = z.number().int().min(0).max(26);
const shared = {index, filename:file, publicUrl:z.string(), caption:label};
const media = z.union([
  z.strictObject({...shared,author:label,page:link,license:label,licenseUrl:link}),
  z.strictObject({...shared,illustration:z.literal(true),author:z.literal('Orbit'),
    page:z.literal(''),license:z.literal(''),licenseUrl:z.literal('')}),
]).refine(m=>m.publicUrl==='/daily-report-media/'+m.filename);
const quote = z.strictObject({
  symbol:z.enum(['SSEC','HSI','IXIC','USDCNY','XAUUSD','BRENT']), name:label, unit:label, provider:label,
  source:link, corroboration:link.optional(), stale:z.boolean(), change:z.number().finite().nullable(),
  points:z.array(z.strictObject({date:z.iso.date(),value:z.number().positive().max(1_000_000),
    source:link.optional(),corroboration:link.optional()})).min(1).max(5),
}).refine(q=>q.points.every((p,i)=>i===0 || p.date>q.points[i-1].date));
const issue = z.strictObject({
  format:z.literal('orbit.dot.v1'), reportId:z.string(), contentHash:z.string().regex(/^[0-9a-f]{64}$/),
  status:z.literal('READY'),
  publication:z.strictObject({
    media:z.array(media).max(27),
    market:z.strictObject({quotes:z.array(quote).max(6),missing:z.array(label).max(6)}),
    failures:z.array(z.strictObject({index,reason:z.enum(['unavailable','limited','timeout','download','no_match','storage'])})).max(27),
  }),
});
type Report = store.DailyReportRecord;
type Snapshot = z.infer<typeof issue>['publication'];
const key = (hash:string) => createHash('sha256').update('orbit.dot.public.v1:'+hash).digest('hex');

export function readPublicIssue(record: Report, count: number): Snapshot | null {
  const row = store.findDigestArtifact(record.userId,record.reportDate,'production',key(record.contentHash));
  if (!row) return null;
  const payload = issue.parse(JSON.parse(row.payload_json));
  const {media,market,failures} = payload.publication;
  if (payload.contentHash!==record.contentHash || payload.reportId!==record.id ||
      media.some(m=>m.index>=count) || failures.some(f=>f.index>=count) ||
      new Set(media.map(m=>m.index)).size!==media.length || new Set(media.map(m=>m.filename)).size!==media.length ||
      new Set([...media,...failures].map(m=>m.index)).size!==count ||
      market.quotes.some(q=>q.points.some(p=>p.date>record.reportDate)) ||
      new Set(market.quotes.map(q=>q.symbol)).size!==market.quotes.length) throw Error('DOT_BAD_SNAPSHOT');
  return payload.publication;
}

export function recentIssues(record:Report) {
  const used = new Set<string>();
  const markets: DotMarket[] = [];
  const days = Array.from({length:13},(_,i)=>new Date(Date.parse(record.reportDate)-i*86400000).toISOString().slice(0,10));
  for (const row of days.flatMap(day=>store.receivedCloudEditions(record.userId,day))) {
    if (row.id===record.id) continue;
    try {
      const snapshot = store.findDigestArtifact(row.userId,row.reportDate,'production',key(row.contentHash));
      if (!snapshot) continue;
      const payload = issue.parse(JSON.parse(snapshot.payload_json));
      if (payload.reportId!==row.id || payload.contentHash!==row.contentHash) continue;
      markets.push(payload.publication.market);
      if (Date.parse(record.reportDate)-Date.parse(row.reportDate)>3*86400000) continue;
      for (const m of payload.publication.media) {
        if (m.page) used.add(m.page);
        used.add(m.filename);
      }
    } catch { /* A corrupt prior issue cannot contribute prices or image references. */ }
  }
  return {used,markets};
}

// Only public material belongs in the immutable issue. The existing digest artifact
// store supplies account ownership, backup/restore, media references and deletion.
export function savePublicIssue(record: Report, count: number, photos: {chosen:SelectedPhoto[]; failures:PhotoFailure[]}, market:DotMarket) {
  if (readPublicIssue(record,count)) return;
  const media = [], failures = [...photos.failures];
  for (const {index,photo,bytes} of photos.chosen) {
    try {
      storeProvidedDailyReportMedia(photo.filename,bytes,'image/jpeg');
      verifyStoredDailyReportMedia(photo.filename);
      media.push({index,...photo,publicUrl:'/daily-report-media/'+photo.filename});
    } catch {
      const previous = failures.find(f=>f.index===index);
      if (previous) previous.reason='storage';
      else failures.push({index,reason:'storage'});
    }
  }
  const payload = issue.parse({format:'orbit.dot.v1',reportId:record.id,contentHash:record.contentHash,
    status:'READY',publication:{media,market,failures}});
  const runId = randomUUID(), created_at = new Date().toISOString();
  const fields = {user_id:record.userId,report_date:record.reportDate,created_at};
  withPersistenceTransaction(()=>{
    store.createDigestRun({...fields,id:runId,snapshot_json:null,manifest_json:'{"format":"orbit.dot.v1"}',expires_at:created_at});
    store.saveDigestArtifact({...fields,id:randomUUID(),run_id:runId,mode:'production',content_hash:key(record.contentHash),
      payload_json:JSON.stringify(payload)});
    if (!readPublicIssue(record,count)) throw Error('DOT_SNAPSHOT_NOT_SAVED');
  });
}

export function readerContents(edition:Edition, snapshot:Snapshot|null) {
  const stories:DotStory[] = edition.items.map(({imageHints,eventKey,priority,...story},index)=>{
    const m = snapshot?.media.find(m=>m.index===index);
    if (!m) return story;
    const {publicUrl,index:position,...image} = m;
    return {...story,image};
  });
  return {stories,market:snapshot?.market,marketNote:edition.marketNote,
    photoCount:snapshot?.media.length, mediaFailures:snapshot?.failures.length};
}
