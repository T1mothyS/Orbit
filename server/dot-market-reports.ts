import type { IndexClose } from '../src/utils/dot-reader.js';

// The list is intentionally much shorter than the corroborating publishers.
// Only public article paths with no parameters are eligible for a server read.
const articleRules: [RegExp, RegExp][] = [
  [/^(?:www\d?|imgs)\.(?:news\.cn|xinhuanet\.com)$/, /^\/(?:[\w-]+\/){0,4}20\d{6}\/[a-z0-9]{10,48}\/c\.html$/i],
  [/^(?:finance|fund|hk)\.eastmoney\.com$/, /^\/a\/20\d{14,24}\.html$/],
  [/^finance\.sina\.com\.cn$/, /^\/(?:[\w-]+\/){0,5}20\d\d-\d\d-\d\d\/doc-[a-z0-9]+\.shtml$/i],
  [/^www\.stcn\.com$/, /^\/article\/detail\/\d+\.html$/],
  [/^www\.cnstock\.com$/, /^\/commonDetail\/\d+$/],
  [/^www\.yicai\.com$/, /^\/news\/\d+\.html$/],
  [/^www\.chinanews\.com\.cn$/, /^\/(?:cj|gj)\/20\d\d\/\d\d-\d\d\/\d+\.shtml$/],
];
export function canCheckReport(url: string) {
  try {
    const u = new URL(url);
    return u.protocol==='https:' && !u.port && !u.username && !u.password && !u.search && !u.hash &&
      articleRules.some(([host,article])=>host.test(u.hostname) && article.test(u.pathname));
  } catch { return false; }
}

const names = {SSEC:'上证指数|上证综指|沪指|沪综指', HSI:'恒生指数|恒指|恒生指數', IXIC:'纳斯达克综合指数|纳斯达克指数|纳指|纳斯达克综指'};
// Match the last stated session, even if the article also has a publication
// timestamp. A partial date needs a full year/date anchor from the same report.
function matchesSession(context:string,row:IndexClose) {
  const [year,month,day]=row.date.split('-').map(Number);
  const next=new Date(Date.parse(row.date)+86400000);
  let dated=false, matches=false;
  const dates=/(?<!\d)(?:(\d{4})(?:年|-|\/)(\d{1,2})(?:月|-|\/)(\d{1,2})(?:日|(?=\D|$))|(\d{1,2})月(\d{1,2})日|(\d{1,2})日(?!前|内|均线))/g;
  for (const date of context.matchAll(dates)) {
    if (date[1]) {
      matches=+date[1]===year && +date[2]===month && +date[3]===day;
      // US closes are usually covered in China the next morning. The US
      // dateline must still name the actual session before its price.
      dated=matches || row.symbol==='IXIC' && +date[1]===next.getUTCFullYear() &&
        +date[2]===next.getUTCMonth()+1 && +date[3]===next.getUTCDate();
    } else if (date[4]) matches=dated && +date[4]===month && +date[5]===day;
    else matches=matches && +date[6]===day;
  }
  return matches;
}

export function confirmsClose(source:string, row:IndexClose) {
  // Ignore scripts, embeds, styles, comments, links and data attributes. Keep
  // the article text only in memory. A price by itself is never evidence.
  const input = source.slice(0,240000);
  const tokens = /<!--|<(script|style|noscript|iframe|svg)\b|<[^>]{0,4096}>/gi;
  let visible='',start=0;
  for (let match=tokens.exec(input); match; match=tokens.exec(input)) {
    visible+=input.slice(start,match.index)+' ';
    if (visible.length>24000) break;
    if (match[1] || match[0]==='<!--') {
      const end=match[1] ? new RegExp('</'+match[1]+'\\s*>','ig') : /-->/g;
      end.lastIndex=tokens.lastIndex;
      if (!end.exec(input)) { start=input.length; break; }
      tokens.lastIndex=end.lastIndex;
    }
    start=tokens.lastIndex;
  }
  if (visible.length<=24000) visible+=input.slice(start);
  const text=visible.replace(/&nbsp;|\s+/gi,' ').replace(/(?<!\d) +| +(?!\d)/g,'')
    .replace(/(\d),(?=\d{3}\.)/g,'$1').slice(0,4800);
  const value=row.close.toFixed(2);
  if (Number(value)!==row.close) return false;
  // Only a change in this index can intervene. A second name, an intraday
  // quote or a previous price cannot supply the close of the first index.
  const delta='(?:(?:小幅|大幅|微)?(?:上|下|收)?[涨跌]\\d{1,6}(?:\\.\\d{1,4})?(?:%|％|点)[,，]?)?';
  const quote=new RegExp('(?:'+names[row.symbol]+')(?:收盘|收市|全日)?'+delta+
    '(收于|报收于?|收在|收报|收盘为|收盤報|終報|报)'+value.replace('.','\\.')+'点','g');
  for(const match of text.matchAll(quote)) {
    const context=text.slice(Math.max(0,match.index!-600),match.index!);
    if (!matchesSession(context,row)) continue;
    const sentence=context.slice(-180).split(/[。！？]/).at(-1)!;
    if (/(?:盘中|午间|午盘|早盘|开盘|低开|高开|开市|昨日|昨天|前收|上周|上一交易日)/.test(sentence)) continue;
    if (match[1]!=='报' || /收盘|收市/.test(sentence+match[0])) return true;
  }
  return false;
}

type Read = (url:string)=>Promise<string>;
export async function verifiedReport(rows:IndexClose[],read:Read) {
  for (const row of rows) {
    if (!canCheckReport(row.url)) continue;
    try {
      if (confirmsClose(await read(row.url),row)) return row;
    } catch { /* Another independent publisher may carry the same close. */ }
  }
  return undefined;
}
