import { useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { Dialog, SurfaceButton } from '../../ui';
import { quoteText, sparkline, type DotMarket, type MarketNote, type Quote } from '../../utils/dot-reader';

function Trend({quote:q}:{quote:Quote}) {
  return <svg viewBox="0 0 140 32" className={q.change ? q.change>0?'rd-up':'rd-down':''}
    role="img" aria-label={q.points.map(p=>p.date+' '+p.value).join('，')}>
    <title>{q.points.map(p=>p.date+' '+p.value).join(' · ')}</title>
    <polyline points={sparkline(q.points)} stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" fill="none"/>
  </svg>;
}

export function ReaderMarket({market,number,note}:{market:DotMarket;number:string;note?:MarketNote}) {
  const [symbol,select]=useState('');
  const active=market.quotes.find(q=>q.symbol===symbol);
  return <>
    <div className="rd-line"><h2><i aria-hidden>{number}</i>市场概览</h2></div>
    <div className="rd-quotes">
      {market.quotes.map(q=>{
        const t=quoteText(q);
        return <div key={q.symbol} className="rd-quote">
          <a href={q.source} target="_blank" rel="noopener noreferrer" title={q.provider}>
            {q.name}<ArrowUpRight size={14} aria-hidden/>
          </a>
          <div className="rd-price">
            <b>{t.value}</b>
            <span className={q.change ? q.change>0?'rd-up':'rd-down':''}>{t.change}</span>
          </div>
          {q.points.length>1 && <SurfaceButton className="rd-trend" aria-label={'查看'+q.name+'历史报价'}
            onClick={()=>select(q.symbol)}><Trend quote={q}/></SurfaceButton>}
          <small>{t.date.slice(5).replace('-','/')} · {q.unit} · {q.provider}
            {q.stale && ' · 数据滞后'}
            {q.corroboration && <> · <a href={q.corroboration} target="_blank" rel="noopener noreferrer">对照</a></>}
          </small>
        </div>;
      })}
    </div>
    {!!market.missing.length && <small className="rd-gap" role="status">{market.missing.join('、')}暂无报价</small>}
    {note && <p className="rd-note">{note.text} <a target="_blank" rel="noopener noreferrer" href={note.url}>
      {note.publisher} · {new Date(note.published_at).toLocaleDateString('zh-CN',{month:'numeric',day:'numeric',timeZone:'Asia/Shanghai'})}</a></p>}
    <Dialog open={!!active} onOpenChange={open=>{if (!open) select('');}} title={active?.name || '历史报价'}>
      {active && <div className="rd-history">
        <small>{active.provider} · {active.unit}</small>
        <Trend quote={active}/>
        {[...active.points].reverse().map(p=><div key={p.date}>
          <time dateTime={p.date}>{p.date}</time>
          <b>{quoteText({...active,points:[p]}).value}</b>
          <a href={p.source ?? active.source} target="_blank" rel="noopener noreferrer">来源</a>
          {p.corroboration && <a href={p.corroboration} target="_blank" rel="noopener noreferrer">对照</a>}
        </div>)}
      </div>}
    </Dialog>
  </>;
}
