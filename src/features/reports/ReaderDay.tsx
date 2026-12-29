import { useEffect, useRef, useState } from 'react';
import { CalendarDays, Check, ChevronDown, CloudSun, Mail } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Button, Checkbox } from '../../ui';
import type { useReaderTodos } from './useReaderTodos';
import { usePageRequest } from '../../hooks/usePageRequest';
import type { DotDay } from '../../utils/dot-reader';
import { readDayBrief, readableDay, type DayBrief } from './reader-day';

interface DayProps {
  agenda: DotDay;
  todos: ReturnType<typeof useReaderTodos>;
  personalAvailable?: boolean;
  date: string;
  contentHash: string;
  number: string;
  refresh: () => void;
}

export function ReaderDay({agenda: day, personalAvailable, date, contentHash, number, refresh, todos}: DayProps) {
  const agenda: DotDay = readableDay(day) ? day : {
    events: [], tasks: [], remaining: 0, error: '日程与待办读取失败',
  };
  const request = usePageRequest();
  const agendaHeading = useRef<HTMLHeadingElement>(null);
  const mailHeading = useRef<HTMLHeadingElement>(null);
  const [personal, setPersonal] = useState<DayBrief>();
  const [attempt,retry] = useState(0);
  const [unavailable,setUnavailable] = useState(false);
  const { busy, checked, pending, run } = todos;
  const todoHeading = useRef<HTMLHeadingElement>(null);
  useEffect(()=>{
    if (personalAvailable !== true) { setPersonal(undefined); setUnavailable(false); return; }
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
    void readDayBrief(request, date, contentHash, controller.signal).then(data => {
      if (!controller.signal.aborted && !document.hidden) setPersonal(data);
    }).catch(() => {
      if (!controller.signal.aborted && !document.hidden) setUnavailable(true);
    });
    return stop;
  }, [request, date, contentHash, personalAvailable, attempt]);

  function retryBrief() {
    mailHeading.current?.focus();
    setPersonal(undefined);
    retry(n => n + 1);
  }

  const weather = personalAvailable === true && personal?.weather;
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
        <h3 ref={agendaHeading} tabIndex={-1}><CalendarDays size={18} aria-hidden/>今日日程</h3>
        {agenda.error ? <p role="status">{agenda.error} <Button variant="link" onClick={() => {
          agendaHeading.current?.focus();
          refresh();
        }}>刷新日程</Button></p> : <>
          {eventRows(events)}
          {!agenda.events.length && <p>今天暂无日程</p>}
          {!!ended.length && <details className="rd-ended"><summary>已结束 {ended.length} 项<ChevronDown size={15} aria-hidden/></summary>
            {eventRows(ended)}</details>}
        </>}
      </section>
      <section>
        <h3 ref={mailHeading} tabIndex={-1}><Mail size={18} aria-hidden/>邮件简报</h3>
        {personalAvailable !== true ? <Link className="rd-settings" to="/settings/reports">查看日报接收设置</Link> :
          unavailable ? <p role="status">个人简报暂不可用 <Button size="small" variant="link" onClick={retryBrief}>重试</Button></p> :
          !inbox ? <p role="status">正在读取未读邮件…</p> : <>
            {inbox.entries?.map((m,i)=>{
              const title = <><b>{m.sender || '未署名'}</b><span>{m.subject}</span></>;
              return m.action ? <details key={i} className="rd-mail">
                <summary>{title}<ChevronDown size={16} aria-hidden/></summary><p>{m.action}</p>
              </details> : <div key={i} className="rd-mail"><div>{title}</div></div>;
            })}
            <small className="rd-mail-total">{inbox.label}
              {/失败|部分|变更/.test(inbox.label) && <Button size="small" variant="link" onClick={retryBrief}>重试</Button>}
            </small>
          </>}
      </section>
    </div>
    {!agenda.error && <section className="rd-todos">
      <h3 ref={todoHeading} tabIndex={-1}><Check size={18} aria-hidden/>今日待办</h3>
      {agenda.tasks.map(t=><div key={t.id}>
        <Checkbox label={'完成待办 '+t.title} checked={checked(t.id)}
          disabled={!!busy || checked(t.id) || pending.some(item => item.id === t.id)} aria-busy={busy === t.id}
          onCheckedChange={v => { if (v) { todoHeading.current?.focus(); void run(t); } }}/>
        <Link to={t.href}>{t.title}</Link>{t.label!=='今日' && <small>{t.label}</small>}
      </div>)}
      {!agenda.tasks.length && <p>暂无待办</p>}
    </section>}
    {!agenda.error && !!agenda.remaining && <Link className="rd-more" to="/today">
      另有 {agenda.remaining} 项{!agenda.tasks.length ? '日程' : !agenda.events.length ? '待办' : ''}
    </Link>}
    <ReaderTodoFeedback todos={todos} focus={() => (todoHeading.current ?? agendaHeading.current)?.focus()} />
  </>;
}

export function ReaderTodoFeedback({ todos, focus }: { todos: DayProps['todos']; focus: () => void }) {
  return <>{todos.feedback.map(item => <div key={item.task.id} role="alert">
    “{item.task.title}”{item.pending ? '的完成结果尚未确认。' : item.message}
    <Button variant="link" disabled={!!todos.busy} aria-label={'核对状态 ' + item.task.title}
      onClick={() => { focus(); void todos.run(item.task, true); }}>核对状态</Button>
  </div>)}</>;
}
