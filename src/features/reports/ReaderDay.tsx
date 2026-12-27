import { useEffect, useRef, useState } from 'react';
import { CalendarDays, Check, ChevronDown, CloudSun, Mail } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Button, Checkbox } from '../../ui';
import { useAuth } from '../../hooks/useAuth';
import { weatherText, type DotDay, type DotPersonal } from '../../utils/dot-reader';

interface DayProps {
  agenda: DotDay;
  personalAvailable?: boolean;
  date: string;
  contentHash: string;
  number: string;
  refresh: () => void;
}

export function ReaderDay({agenda,personalAvailable,date,contentHash,number,refresh}: DayProps) {
  const { authHeaders } = useAuth();
  const [personal,setPersonal] = useState<DotPersonal>();
  const [attempt,retry] = useState(0);
  const [unavailable,setUnavailable] = useState(false);
  const [busy,setBusy] = useState('');
  const [error,setError] = useState('');
  const lock = useRef(false);
  useEffect(()=>{
    if (!personalAvailable) { setPersonal(undefined); return; }
    const controller = new AbortController();
    const changed=()=>{
      if (document.hidden) {
        controller.abort();
        setPersonal(undefined);
      }
      else retry(n=>n+1);
    };
    document.addEventListener('visibilitychange',changed);
    const stop=()=>{
      controller.abort();
      document.removeEventListener('visibilitychange',changed);
    };
    if (document.hidden) return stop;
    setPersonal(undefined);
    setUnavailable(false);
    const query = new URLSearchParams({edition:contentHash});
    void fetch('/api/daily-reports/'+encodeURIComponent(date)+'/personal?'+query,{
      headers:authHeaders(),cache:'no-store',
      signal:AbortSignal.any([controller.signal,AbortSignal.timeout(30000)]),
    }).then(async response=>{
      if (!response.ok) throw Error();
      const data = await response.json() as DotPersonal;
      if (!controller.signal.aborted && !document.hidden) setPersonal(data);
    }).catch(()=>{if (!controller.signal.aborted) setUnavailable(true);});
    return stop;
  },[authHeaders,date,contentHash,personalAvailable,attempt]);

  async function complete(id:string) {
    if (lock.current) return;
    lock.current=true;
    setBusy(id); setError('');
    try {
      const response = await fetch('/api/schedules/'+encodeURIComponent(id)+'/toggle',{
        method:'POST', headers:{...authHeaders(),'Content-Type':'application/json'},
        body:JSON.stringify({completed:true}),signal:AbortSignal.timeout(15000),
      });
      if (!response.ok) throw Error();
      window.dispatchEvent(new Event('orbit:data-change'));
    } catch { setError('未能确认待办状态，请刷新核对'); refresh(); }
    finally { lock.current=false; setBusy(''); }
  }

  const weather = personalAvailable && personal && weatherText(personal.weather);
  const inbox = personal?.inbox;
  const events = agenda.events.filter(e=>!e.ended);
  const ended = agenda.events.filter(e=>e.ended);
  const eventRows = (items:DotDay['events']) => items.map((e,i)=><div key={i} className="rd-event">
    <time>{e.time}</time>
    <span>{e.href ? <Link to={e.href}>{e.title}</Link> : e.title}
      {e.conflict && <small className="rd-conflict">时间重叠</small>}</span>
    {e.location && <small>{e.location}</small>}
  </div>);
  return <>
    <div className="rd-line">
      <h2><i aria-hidden>{number}</i>我的一天</h2>
      {weather && <small><CloudSun size={17} aria-hidden/>{weather}</small>}
    </div>
    <div className="rd-personal">
      <section>
        <h3><CalendarDays size={18} aria-hidden/>今日日程</h3>
        {agenda.error ? <p role="status">{agenda.error}</p> : <>
          {eventRows(events)}
          {!agenda.events.length && <p>今天暂无日程</p>}
          {!!ended.length && <details className="rd-ended"><summary>已结束 {ended.length} 项<ChevronDown size={15} aria-hidden/></summary>
            {eventRows(ended)}</details>}
        </>}
      </section>
      <section>
        <h3><Mail size={18} aria-hidden/>邮件简报</h3>
        {!personalAvailable ? <Link className="rd-settings" to="/settings/reports">查看日报接收设置</Link> :
          unavailable ? <p role="status">个人简报暂不可用 <Button size="small" variant="link" onClick={()=>retry(x=>x+1)}>重试</Button></p> :
          !inbox ? <p role="status">正在读取未读邮件…</p> : <>
            {inbox.entries?.map((m,i)=>{
              const title = <><b>{m.sender || '未署名'}</b><span>{m.subject}</span></>;
              return m.action ? <details key={i} className="rd-mail">
                <summary>{title}<ChevronDown size={16} aria-hidden/></summary><p>{m.action}</p>
              </details> : <div key={i} className="rd-mail"><div>{title}</div></div>;
            })}
            <small className="rd-mail-total">{inbox.label}
              {/失败|部分|变更/.test(inbox.label) && <Button size="small" variant="link" onClick={()=>{setPersonal(undefined);retry(x=>x+1);}}>重试</Button>}
            </small>
          </>}
      </section>
    </div>
    {!agenda.error && <section className="rd-todos">
      <h3><Check size={18} aria-hidden/>今日待办</h3>
      {agenda.tasks.map(t=><div key={t.id}>
        <Checkbox label={'完成待办 '+t.title} checked={false} disabled={!!busy} aria-busy={busy===t.id}
          onCheckedChange={v=>{if(v) void complete(t.id);}}/>
        <Link to={t.href}>{t.title}</Link>{t.label!=='今日' && <small>{t.label}</small>}
      </div>)}
      {!agenda.tasks.length && <p>暂无待办</p>}
      {!!agenda.remaining && <Link className="rd-more" to="/today">另有 {agenda.remaining} 项</Link>}
    </section>}
    {error && <div role="alert">{error} <Button variant="link" onClick={refresh}>刷新</Button></div>}
  </>;
}
