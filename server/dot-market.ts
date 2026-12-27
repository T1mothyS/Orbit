import { equitySymbols, type DotMarket, type IndexClose, type Quote } from '../src/utils/dot-reader.js';
import { isValidDateKey } from './date-key.js';
import { canonicalSourceUrl } from './digest-v2-contract.js';
import { directDigestFetcher } from './digest-v2-fetch.js';
import { verifiedReport } from './dot-market-reports.js';

const names = { SSEC: '上证指数', HSI: '恒生指数', IXIC: '纳斯达克综合', USDCNY: '美元兑人民币', XAUUSD: '黄金', BRENT: '布伦特原油' };
const brentApi = 'https://api.github.com/repos/datasets/oil-prices/contents/data/brent-daily.csv';
const brent = 'https://raw.githubusercontent.com/datasets/oil-prices/main/data/brent-daily.csv';
const fx = 'https://api.frankfurter.dev/v2/rates';
const dayMs = 86400000;

async function download(url: string, fetcher: typeof fetch, article=false) {
  const response = await fetcher(url, { redirect: 'error', signal: AbortSignal.timeout(article?5500:9000),
    headers:{'User-Agent':'OrbitPersonalReader/1.0 (daily reference series)',
      ...(url===brentApi ? {Accept:'application/vnd.github.raw+json'} : {})} });
  if (!response.ok || !response.body || article && !/^text\/html\b/i.test(response.headers.get('content-type') || '')) {
    await response.body?.cancel(); throw Error('MARKET_DATA_HTTP');
  }
  const reader = response.body.getReader(), parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const {done,value} = await reader.read();
      if (done) break;
      if ((size += value.byteLength) > 512000) throw Error('MARKET_DATA_LIMIT');
      parts.push(value);
    }
    const bytes=Buffer.concat(parts);
    const gb=article && /gb2312|gbk|gb18030/i.test(bytes.subarray(0,1024).toString('ascii')+response.headers.get('content-type'));
    return new TextDecoder(gb?'gb18030':'utf-8').decode(bytes);
  } finally { await reader.cancel(); }
}

function series(symbol: keyof typeof names, date: string, unit: string, provider: string, source: string,
                points: Quote['points'], corroboration?: string): Quote {
  const unique = new Map<string,Quote['points'][number]>();
  for (const p of points) {
    if (!isValidDateKey(p.date) || p.date > date || Date.parse(p.date) < Date.parse(date) - 20 * dayMs ||
        [0,6].includes(new Date(p.date).getUTCDay())) continue;
    if (!Number.isFinite(p.value) || p.value <= 0 || p.value > 1000000 ||
        (unique.has(p.date) && unique.get(p.date)?.value !== p.value)) throw Error('MARKET_DATA_CONFLICT');
    unique.set(p.date, p);
  }
  const sorted = [...unique.values()].sort((a,b) => a.date.localeCompare(b.date)).slice(-5);
  const last = sorted.at(-1), prev = sorted.at(-2);
  if (!last || Date.parse(date)-Date.parse(last.date) > 8*dayMs) throw Error('MARKET_DATA_OLD');
  const change = prev && Date.parse(last.date)-Date.parse(prev.date) <= 5*dayMs ?
    Number((100*(last.value/prev.value-1)).toFixed(2)) : null;
  return {symbol,name:names[symbol],unit,provider,source,corroboration,points:sorted,change,
    stale:Date.parse(date)-Date.parse(last.date) > 3*dayMs};
}

// Two distinct publisher groups must agree on a close. The reader independently
// verifies the number, symbol and session in at least one public article.
const publishers = ['reuters.com','apnews.com','cnbc.com','marketwatch.com','ft.com','bloomberg.com',
  'finance.yahoo.com','nasdaq.com','wsj.com','xinhua.cn','xinhuanet.com','news.cn','chinanews.com.cn',
  'cnstock.com','stcn.com','cs.com.cn','cctv.com','yicai.com','caixin.com','eastmoney.com','sina.com.cn',
  'rthk.hk','hket.com','scmp.com','hk01.com','aastocks.com','sse.com.cn','hsi.com.hk','hkex.com.hk'];
function publisher(url: string) {
  if (!canonicalSourceUrl(url)) return;
  const host = new URL(url).hostname;
  const match = publishers.find(p => host === p || host.endsWith('.' + p));
  return match && ['xinhua.cn','xinhuanet.com','news.cn'].includes(match) ? 'xinhua' : match;
}
async function indices(symbol: IndexClose['symbol'], date: string, entries: IndexClose[],
    past:DotMarket[], now:number, read:(url:string)=>Promise<string>) {
  // Before the exchange closes, a same-day intraday print cannot be a closing value.
  const closed = (day:string) => {
    const at = symbol==='IXIC' ? 'T16:00:00-04:00' : symbol==='HSI' ? 'T16:10:00+08:00' : 'T15:00:00+08:00';
    if (symbol!=='IXIC') return Date.parse(day+at) <= now;
    const ny = new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit',
      hour:'2-digit',hourCycle:'h23'}).formatToParts(now);
    const parts = Object.fromEntries(ny.map(p=>[p.type,p.value]));
    const today = [parts.year,parts.month,parts.day].join('-');
    return day<today || day===today && Number(parts.hour)>=16;
  };
  const rows = entries.filter(r => r.symbol === symbol && publisher(r.url) && isValidDateKey(r.date) &&
    r.date <= date && closed(r.date) && ![0,6].includes(new Date(r.date).getUTCDay()));
  const days = [...new Set(rows.map(r => r.date))].sort().reverse();
  const points: Quote['points'] = [];
  const old = past.flatMap(m=>m.quotes.filter(q=>q.symbol===symbol).flatMap(q=>q.points))
    .filter(p=>p.source && p.corroboration && p.date<=date);
  for (const day of days.slice(0,5)) {
    const same = rows.filter(r => r.date === day);
    if (new Set(same.map(r=>r.close)).size !== 1 || new Set(same.map(r=>publisher(r.url))).size < 2) {
      if (day===days[0]) throw Error('INDEX_CLOSE_UNCONFIRMED');
      break;
    }
    const saved = old.find(p=>p.date===day && p.value===same[0].close);
    if (saved) { points.push(saved); continue; }
    const first = await verifiedReport(same,read);
    if (!first) {
      if (day===days[0]) throw Error('INDEX_CLOSE_UNCONFIRMED');
      break;
    }
    const second = same.find(r=>publisher(r.url)!==publisher(first.url))!;
    points.push({date:day,value:first.close,source:first.url,corroboration:second.url});
  }
  if (points.length && points.length===days.length) {
    for (const p of old) if (p.date < days[0] && !days.includes(p.date)) points.push(p);
  }
  const first = points[0];
  if (!first?.source || !first.corroboration) throw Error('INDEX_CLOSE_MISSING');
  const result = series(symbol,date,'点','收盘报道',first.source,points,first.corroboration);
  // Never present a distant cached observation as yesterday's close.
  if (days.length===1 && result.points.length>1) result.change = null;
  return result;
}

export async function marketOverview(date: string, closes: IndexClose[] = [], upstream?: typeof fetch,
  past:DotMarket[]=[], now=Date.now(), permitted?:()=>boolean): Promise<DotMarket> {
  const budget=AbortSignal.timeout(45000);
  const check = () => {
    budget.throwIfAborted();
    if (permitted && !permitted()) throw Error('DOT_CANCELLED');
  };
  const request = upstream ?? directDigestFetcher(check);
  const fetcher:typeof fetch = async (input,init)=>{
    check();
    return request(input,{...init,signal:init?.signal ? AbortSignal.any([budget,init.signal]) : budget});
  };
  const start = new Date(Date.parse(date)-18*dayMs).toISOString().slice(0,10);
  const rates = async (base: 'USD'|'XAU', quote: 'CNY'|'USD') => {
    const currency = base === 'USD';
    const raw = await download(fx + '?base=' + base + '&quotes=' + quote + (currency?'&providers=ECB':'') +
      '&from=' + start + '&to=' + date,fetcher);
    const values: unknown = JSON.parse(raw);
    if (!Array.isArray(values) || values.length > 30 || values.some(v => v?.base !== base || v?.quote !== quote ||
       typeof v.date !== 'string' || typeof v.rate !== 'number')) throw Error('MARKET_DATA_INVALID');
    return series(currency?'USDCNY':'XAUUSD',date,currency?'人民币':'美元/盎司',
      currency?'ECB 参考汇率':'Frankfurter 参考价','https://frankfurter.dev/currencies/'+base.toLowerCase()+'/'+quote.toLowerCase()+'/',
      values.map(v=>({date:v.date,value:v.rate})));
  };
  const oil = async () => {
    // One public series via two official file endpoints. Never splice futures
    // or a different quote series into gaps in the EIA spot history.
    const raw = await download(brentApi,fetcher).catch(()=>download(brent,fetcher));
    const [header,...lines] = raw.trim().split(/\r?\n/);
    if (header !== 'Date,Price') throw Error('MARKET_DATA_INVALID');
    const points = lines.slice(-60).map(line=>{
      if (!/^\d{4}-\d\d-\d\d,\d+(?:\.\d+)?$/.test(line)) throw Error('MARKET_DATA_INVALID');
      return {date:line.slice(0,10),value:Number(line.slice(11))};
    });
    return series('BRENT',date,'美元/桶','EIA 现货价','https://www.eia.gov/dnav/pet/hist/RBRTED.htm',points);
  };
  const pages=new Map<string,Promise<string>>();
  function read(url:string) {
    budget.throwIfAborted();
    if (!pages.has(url)) pages.set(url,download(url,fetcher,true));
    return pages.get(url)!;
  }
  const results = await Promise.allSettled([...equitySymbols.map(s=>indices(s,date,closes,past,now,read)),
    rates('USD','CNY'),rates('XAU','USD'),oil()]);
  const quotes = results.flatMap(r=>r.status==='fulfilled'?[r.value]:[]);
  return { quotes, missing:Object.entries(names).filter(([symbol])=>!quotes.some(q=>q.symbol===symbol)).map(([,name])=>name) };
}
