import { createHash } from 'node:crypto';
import * as db from './db.js';
import * as store from './activity-store.js';
import { withPersistenceTransaction } from './persistence.js';
import { canDeliverDot } from './dot-daily.js';
import { parseEdition } from './dot-edition.js';
import { readPublicIssue, savePublicIssue, recentIssues } from './dot-snapshot.js';
import { selectPhotos, type DotPhotoOptions } from './dot-photos.js';
import { marketOverview } from './dot-market.js';
import { canStartWriter, runAdmittedContinuation } from './runtime/maintenance.js';

type Item = store.NotificationDelivery;
type Log = (message:string,error?:unknown,data?:Record<string,unknown>)=>void;
const hash = (body:string) => createHash('sha256').update(body).digest('hex');

function reservation(item:Item,number:number,contentHash:string,claimed=false) {
  const {userId,sourceId:date,id} = item;
  const key = number ? 'dot-update:'+userId+':'+date+':'+number : 'daily-report-v2:'+userId+':'+date+':email';
  if (item.channel!=='email' || item.kind!=='daily_report' || item.sourceType!=='dot_daily' ||
      !canDeliverDot(userId,date,db.getReminderEmail(userId))) return null;
  const held = store.editionReservation(userId,key);
  if (!held || held.id!==id || held.sourceType!=='dot_daily' || held.body!==item.body ||
      held.status!==(claimed?'sending':'pending') || held.attempts!==(claimed?1:0) || held.maxAttempts!==1) return null;
  const record = store.getDailyReportCandidate(userId,date,'cloud',contentHash);
  if (!record || record.deliveryStatus!=='received' || record.emailNotificationId!==id || record.markdown!==item.body) return null;
  return record;
}

export function stillClaimed(item:Item) {
  const edition = parseEdition(item.body);
  return !!edition && edition.date===item.sourceId &&
    !!reservation(item,edition.number,hash(item.body),true);
}

// Prepare at most one issue at a time. The unclaimed, durable queue item is the
// restart point. No SMTP attempt, private mail read or SQL transaction during I/O.
let preparing:Promise<void>|undefined;
export function prepareDot(item:Item, log?:Log, options:DotPhotoOptions={}): 'ready'|'pending'|'failed' {
  const edition = parseEdition(item.body);
  const fail = () => {
    if (!canStartWriter()) return;
    const held = store.getNotification(item.id,item.userId);
    if (held?.sourceType!=='dot_daily' || held.status!=='pending' || held.attempts) return;
    withPersistenceTransaction(()=>{
      if (store.claimNotification(item.id)) store.markNotificationFailed(item.id,'DOT_PREPARATION_FAILED');
    });
    log?.('日报内容准备失败，未发送',undefined,{event:'dot_preparation_failed',notificationId:item.id});
  };
  try {
    if (!edition || edition.date!==item.sourceId) throw Error('DOT_BAD_EDITION');
    const contentHash = hash(item.body);
    const bound = () => reservation(item,edition.number,contentHash);
    const record = bound();
    if (!record) throw Error('DOT_RESERVATION_INVALID');
    if (!edition.rich || readPublicIssue(record,edition.items.length)) return 'ready';
    if (preparing) return 'pending';
    preparing = runAdmittedContinuation(async ()=>{
      let interrupted = false, revoked = false;
      const permitted = () => {
        if (!canStartWriter()) interrupted = true;
        if (!interrupted && !canDeliverDot(item.userId,item.sourceId,db.getReminderEmail(item.userId))) revoked = true;
        return !interrupted && !revoked;
      };
      try {
        const {used,markets} = recentIssues(record);
        const [pictures,prices] = await Promise.allSettled([
          selectPhotos(edition.items,{...options,recent:used,permitted}),
          marketOverview(edition.date,edition.closes,options.fetcher,markets,Date.now(),permitted),
        ]);
        if (interrupted || !canStartWriter()) return;
        if (revoked) throw Error('DOT_RESERVATION_CHANGED');
        if (pictures.status!=='fulfilled' || prices.status!=='fulfilled') throw Error('DOT_PREPARATION_FAILED');
        const {value:photos} = pictures, {value:market} = prices;
        if (bound()?.id!==record.id) throw Error('DOT_RESERVATION_CHANGED');
        savePublicIssue(record,edition.items.length,photos,market);
        const saved = readPublicIssue(record,edition.items.length)!;
        log?.('日报图文与行情准备完成',undefined,{event:'dot_preparation_ready',notificationId:item.id,
          stories:edition.items.length,images:saved.media.length,illustrations:saved.media.filter(m=>'illustration' in m).length,
          photoFailures:saved.failures.length,quotes:market.quotes.length,missing:market.missing.length});
      } catch { if (!interrupted) fail(); }
    }).catch(()=>log?.('日报准备结果待核对',undefined,{event:'dot_preparation_unconfirmed',notificationId:item.id}))
      .finally(()=>{preparing=undefined;});
    return 'pending';
  } catch { fail(); return 'failed'; }
}

export async function waitForDotPreparation() { await preparing; }
