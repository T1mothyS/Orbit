import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { loadImageProcessor } from './runtime/image-processor.js';
import { groups, quoteText, sparkline, weatherText, type DotDay, type DotPersonal, type DotStory, type DotMarket } from '../src/utils/dot-reader.js';
import { safeOrbitLink } from '../src/utils/orbit-links.js';
import { escapeHtml as esc } from './markdown-renderer.js';
import { getDailyReportCandidate } from './activity-store.js';
import { dailyReportMediaRoot, validateDailyReportMediaBuffer } from './daily-report-media-service.js';
import { mailPhoto } from './dot-photos.js';
import { dotDay, dotPersonal } from './dot-personal.js';
import { readerContents, readPublicIssue } from './dot-snapshot.js';
import type { Edition } from './dot-edition.js';

interface Attachment {filename:string; cid:string; content:Buffer; contentType:string}
const ink = '#162337', soft = '#52647b', blue = '#1849b3';
const border = 'border-top:1px solid #dbe2ea;';
const trim = (s:string,n:number) => [...s].length>n ? [...s].slice(0,n).join('')+'…' : s;
const link = (href:string, text:string, color=blue) =>
  '<a style="color:'+color+';text-decoration:none" href="'+esc(href)+'">'+esc(text)+'</a>';
const label = (title:string, id:string) =>
  '<h2 id="'+id+'" style="'+border+'padding:18px 0 0;margin:20px 0 12px;font-size:21px">'+esc(title)+'</h2>';
const minor = (text:string) => '<span style="font-size:13px;color:'+soft+'">'+text+'</span>';
const time = (s:string) => new Date(s).toLocaleString('zh-CN',{
  timeZone:'Asia/Shanghai', month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23',
});
const row = (name:string, value:string) =>
  '<div style="padding:5px 0">'+minor(esc(name))+'　'+value+'</div>';

function agenda(day:DotDay, personal:DotPersonal, origin:string) {
  const item = (title:string,href?:string) => {
    const target = href?.startsWith('/') ? safeOrbitLink(href,origin) : null;
    return target ? link(origin+target,title,ink) : esc(title);
  };
  const weather = weatherText(personal.weather);
  const events = day.events.map(e=>row([e.time,e.ended?'已结束':'',e.conflict?'时间重叠':''].filter(Boolean).join(' '),
    item(e.title,e.href)+(e.location?'　'+minor(esc(e.location)):'') )).join('');
  const tasks = day.tasks.map(t=>row(t.label,item(t.title,t.href))).join('');
  const inbox = personal.inbox;
  const mail = (inbox.entries ?? []).map(m=>row(m.sender,esc(m.subject)+(m.action?'　'+minor(esc(m.action)):''))).join('');
  return label('我的一天','day') + (weather ? '<div style="color:'+soft+'">'+esc(weather)+'</div>' : '') +
    (day.error ? esc(day.error) : '<h3 style="margin:12px 0 2px;font-size:16px">今日日程</h3>' + (events || minor('暂无日程'))) +
    '<h3 style="margin:12px 0 2px;font-size:16px">邮件简报</h3>'+minor(esc(inbox.label))+mail+
    (day.error ? '' : '<h3 style="margin:12px 0 2px;font-size:16px">今日待办</h3>'+(tasks || minor('暂无待办')))+
    (day.remaining ? link(origin+'/today','另有 '+day.remaining+' 项 ↗') : '');
}

async function marketRows(market:DotMarket, note:Edition['marketNote'], attachments:Attachment[]) {
  let html = label('市场概览','market');
  for (const q of market.quotes) {
    const t = quoteText(q);
    const color = q.change ? (q.change>0?'#a52d27':'#00744f') : soft;
    let graphic = '';
    if (q.points.length>1) {
      const cid = q.symbol+'@orbit';
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="280" height="64" viewBox="0 0 140 32">'+
        '<polyline stroke-width="2.5" fill="none" stroke="'+color+'" points="'+sparkline(q.points)+'"/></svg>';
      const sharp = await loadImageProcessor();
      const content = await sharp(Buffer.from(svg)).png().toBuffer().catch(()=>null);
      if (content) {
        attachments.push({filename:q.symbol+'.png',contentType:'image/png',cid,content});
        graphic = '　<img src="cid:'+cid+'" width="72" style="vertical-align:middle" alt="'+q.points.length+' 个报价日"/>';
      }
    }
    html += '<div style="padding:7px 0"><b>'+esc(q.name)+'　'+esc(t.value)+'</b> '+minor(esc(q.unit))+
      '　<span style="color:'+color+'">'+t.change+'</span>'+graphic+'<br>'+minor(esc(t.date)+(q.stale?' · 数据滞后':'')+' · '+
      link(q.source,q.provider)+(q.corroboration?' · '+link(q.corroboration,'对照来源'):'') )+'</div>';
  }
  if (market.missing.length) html+=minor(esc(market.missing.join('、')+' 暂缺报价'));
  if (note) html+='<p>'+esc(note.text)+'　'+minor(link(note.url,note.publisher)+' · '+time(note.published_at))+'</p>';
  return html;
}

function photoBytes(story:DotStory) {
  const filename = story.image!.filename;
  if (!/^[a-f0-9]{64}\.jpg$/.test(filename)) throw Error('DOT_MEDIA_NAME');
  const bytes = readFileSync(path.join(dailyReportMediaRoot(false),filename));
  if (validateDailyReportMediaBuffer(bytes,'image/jpeg').filename!==filename) throw Error('DOT_MEDIA_CORRUPT');
  return bytes;
}

export async function renderReaderLetter(edition:Edition, stories:DotStory[], market:DotMarket, day:DotDay,
    personal:DotPersonal, reportUrl:string, readPhoto=photoBytes) {
  const attachments:Attachment[]=[];
  const origin = new URL(reportUrl).origin;
  const articles = new Map<number,string>();
  let imageBytes=0;
  const credits:string[]=[];
  for (const [i,s] of stories.entries()) {
    const p = s.image;
    if (!p) continue;
    try {
      const content = await mailPhoto(readPhoto(s),i===0);
      if (imageBytes+content.length>4*1024*1024) throw Error('DOT_PHOTO_LIMIT');
      imageBytes+=content.length;
      const cid='article-'+i+'@orbit';
      attachments.push({filename:'article-'+i+'.jpg',contentType:'image/jpeg',cid,content});
      const credit = p.illustration ? esc(p.caption) :
        '资料照 · '+link(p.page,p.author,soft)+' · '+link(p.licenseUrl,p.license,soft)+' · 已缩放';
      credits.push([p.caption,p.author,p.page,p.license,p.licenseUrl].filter(Boolean).join(' '));
      articles.set(i,'<img src="cid:'+cid+'" alt="'+esc(trim(p.caption,100))+'" width="600" '+
        'style="display:block;border-radius:10px;width:100%;height:auto;margin:8px 0 2px"/>'+minor(credit));
    } catch { articles.set(i,minor('配图暂不可用')); }
  }
  const daily = agenda(day,personal,origin);
  const prices = await marketRows(market,edition.marketNote,attachments);
  const collection=groups(stories);
  const weekend = [0,6].includes(new Date(edition.date).getUTCDay());
  const name = (key:string,title:string) => key==='extra' && weekend?'周末阅读':title;
  const nav = collection.flatMap(g=>{
    const links=[link('#'+g.key,name(g.key,g.title))];
    return g.key==='lead'?[...links,link('#day','我的一天'),link('#market','市场概览')]:links;
  }).join('　');
  function render(compact:boolean) {
    const html = collection.map(g=>{
      const storiesHtml=g.stories.map(s=>{
        const i=stories.indexOf(s),href=reportUrl+'&article='+i;
        const credit = compact && s.image ? minor(link(href,'图片及署名 ↗')) : '';
        const figure = compact && s.image && articles.get(i)?.startsWith('<img') ?
          articles.get(i)!.split('/>')[0]+'/>'+credit : articles.get(i) || '';
        return '<div style="padding:10px 0 16px;'+(i?border:'')+'">'+
          minor([s.category,trim(s.publisher,46),time(s.time)].filter(Boolean).map(x=>esc(x!)).join(' · '))+
          '<h3 style="margin:6px 0 10px;line-height:1.4;font-size:'+(i?20:27)+'px">'+link(href,trim(s.title,100),ink)+'</h3>'+
          figure+'<p style="margin:9px 0 5px">'+esc(trim(s.summary,compact?95:i?180:280))+'</p>'+
          minor(link(href,'阅读全文 ↗')+(compact?'':'　'+link(s.url,'来源 ↗',soft)))+'</div>';
      }).join('');
      return label(name(g.key,g.title),g.key)+storiesHtml+(g.key==='lead'?daily+prices:'');
    }).join('');
    return '<div style="background:#f4f6f9;padding:12px 0"><table role="presentation" width="100%" '+
      'style="max-width:660px;margin:auto;background:#fff;color:'+ink+';font:15px/1.7 sans-serif;table-layout:fixed;overflow-wrap:anywhere"><tr><td style="padding:22px">'+
      '<div style="font-size:20px;font-weight:bold">'+link(reportUrl,edition.title,ink)+'</div>'+
      '<div style="font-size:14px;margin-top:9px;line-height:2">'+nav+'</div>'+html+
      link(reportUrl,'在 Orbit 阅读本期 ↗')+'</td></tr></table></div>';
  }
  let html=render(false);
  if (Buffer.byteLength(html)>94*1024) html=render(true);
  const text=[edition.title,reportUrl,
    ...collection.flatMap(g=>[name(g.key,g.title),...g.stories.map(s=>
      [s.title,s.summary,s.publisher+' '+s.url,reportUrl+'&article='+stories.indexOf(s)].join('\n')),
      ...(g.key==='lead'?['我的一天',weatherText(personal.weather),day.error,
        ...day.events.map(e=>[e.time,e.ended?'已结束':'',e.conflict?'时间重叠':'',e.title,e.location].filter(Boolean).join(' ')),
        personal.inbox.label,...(personal.inbox.entries ?? []).map(m=>[m.sender,m.subject,m.action].filter(Boolean).join(' ')),
        ...day.tasks.map(t=>t.label+' '+t.title),day.remaining?'另有 '+day.remaining+' 项 '+origin+'/today':'','市场概览',
        ...market.quotes.map(q=>[q.name,quoteText(q).value,q.unit,quoteText(q).change,quoteText(q).date,
          q.stale?'数据滞后':'',q.provider,q.source,q.corroboration].filter(Boolean).join(' ')),
        market.missing.length?'暂缺报价 '+market.missing.join('、'):'',edition.marketNote?.text,edition.marketNote?.url]:[])]),
    ...credits].filter(Boolean).join('\n\n');
  return {subject:edition.title,html,text,attachments};
}

export async function readerLetter(userId:string,recipient:string,body:string,edition:Edition,reportUrl:string) {
  const hash = createHash('sha256').update(body).digest('hex');
  const record = getDailyReportCandidate(userId,edition.date,'cloud',hash);
  if (!record || record.deliveryStatus!=='received' || record.markdown!==body || !record.emailNotificationId)
    throw Error('DOT_REPORT_MISMATCH');
  const snapshot = readPublicIssue(record,edition.items.length);
  if (!snapshot) throw Error('DOT_UNPREPARED');
  const personal = await dotPersonal(userId,recipient,edition.date);
  return renderReaderLetter(edition,readerContents(edition,snapshot).stories,snapshot.market,
    dotDay(userId,edition.date),personal,reportUrl);
}
