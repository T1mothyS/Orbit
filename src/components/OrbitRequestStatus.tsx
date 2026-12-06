import { ORBIT_QUIPS, nextQuipDelay, shuffledQuips } from '../utils/orbit-quips';
import { Button, IconButton, Tooltip, TooltipProvider } from '../ui';
import { AlertCircle, Ban, CheckCircle2, ChevronDown, Clock, Info, LoaderCircle, RotateCw, Sparkles, Square } from 'lucide-react';
import { ChatMarkdown } from './ChatMarkdown';
import {useEffect,useRef,useState} from 'react';
import type {OrbitRequest} from '../hooks/useOrbitChat';
export function OrbitRequestStatus({request,onAction}:{request:OrbitRequest;onAction:(verb:'cancel'|'retry'|'continue')=>Promise<void>|void}) {
  const activeRequest=['queued','running'].includes(request.state);
  const bag=useRef<string[]>([]),last=useRef('');
  const [quip,setQuip]=useState('');
  const [fading,setFading]=useState(false);
  const [hidden,setHidden]=useState(document.hidden);
  useEffect(()=>{
    if(!activeRequest){setQuip('');setFading(false);return;}
    bag.current=[];
    const next=()=>{if(!bag.current.length)bag.current=shuffledQuips(last.current);last.current=bag.current.shift()!;setQuip(last.current);};
    next();let timer:ReturnType<typeof setTimeout>|undefined,fadeTimer:ReturnType<typeof setTimeout>|undefined;
    const clear=()=>{clearTimeout(timer);clearTimeout(fadeTimer);};
    const schedule=()=>{
      const delay=nextQuipDelay();
      fadeTimer=setTimeout(()=>setFading(true),delay-200);
      timer=setTimeout(()=>{next();setFading(false);schedule();},delay);
    };
    const visibility=()=>{clear();setHidden(document.hidden);setFading(false);if(!document.hidden)schedule();};
    visibility();document.addEventListener('visibilitychange',visibility);
    return()=>{clear();document.removeEventListener('visibilitychange',visibility);};
  },[request.id,activeRequest]);
  const [busy,setBusy]=useState(false),busyRef=useRef(false),[actionError,setActionError]=useState('');
  const act=async(verb:'cancel'|'retry'|'continue')=>{
    if(busyRef.current)return;busyRef.current=true;setBusy(true);setActionError('');
    try{await onAction(verb);}catch(error){setActionError(error instanceof Error?error.message:'操作未完成，请重试。');}
    finally{busyRef.current=false;setBusy(false);}
  };
  const [now,setNow]=useState(Date.now());
  useEffect(()=>{if(request.state!=='running')return;setNow(Date.now());const t=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(t);},[request.state,request.startedAt]);
  const step=request.state==='running'?request.steps?.find(s=>s.state==='running'):undefined;
  const started=request.startedAt?Date.parse(request.startedAt):now;
  const elapsed=Math.max(0,Math.floor((now-started)/1000));
  const label=({queued:'已加入队列',running:'正在处理',cancelled:'已停止',completed:'已完成',failed:'处理失败',interrupted:'已中断',partial:'已取得部分资料'} as Record<string,string>)[request.state]||'状态更新中';
  const failed=['failed','interrupted'].includes(request.state);
  const hasBody=activeRequest||(request.state==='partial'&&!!request.partialReply)||failed||request.state==='partial'||!!actionError;
  const hasDetails=!!request.steps?.length||!!request.errorInfo||!!request.evidence?.length;
  const stateIcon=failed?<AlertCircle size={14} className="orbit-request-state-icon" aria-hidden="true"/>
    :request.state==='queued'?<Clock size={14} className="orbit-request-state-icon" aria-hidden="true"/>
    :request.state==='running'?<Sparkles size={14} className="orbit-request-state-icon" aria-hidden="true"/>
    :request.state==='partial'?<Info size={14} className="orbit-request-state-icon" aria-hidden="true"/>
    :request.state==='completed'?<CheckCircle2 size={14} className="orbit-request-state-icon" aria-hidden="true"/>
    :<Ban size={14} className="orbit-request-state-icon" aria-hidden="true"/>;
  return <section className="orbit-request" data-request-id={request.id} data-state={request.state} aria-busy={activeRequest||undefined}>
    <div className="orbit-request-content">
      <div className="orbit-request-header">
        <div className="orbit-request-heading">
          {stateIcon}
          <strong role="status">{step?.label||label}</strong>
          {request.state==='running'&&<time className="orbit-request-elapsed" aria-label={`已运行 ${elapsed} 秒`}>{elapsed} 秒</time>}
        </div>
        <div className="orbit-request-actions">
          {activeRequest?<TooltipProvider><Tooltip content={request.state==='queued'?'取消排队':'停止生成'}><IconButton label={request.state==='queued'?'取消排队':'停止生成'} variant="quiet" className="orbit-stop-button" disabled={busy} onClick={()=>void act('cancel')}><Square size={14} fill="currentColor" aria-hidden="true"/></IconButton></Tooltip></TooltipProvider>
            :failed?<TooltipProvider><Tooltip content={busy?'正在重试…':'重试'}><IconButton label={busy?'正在重试…':'重试'} variant="quiet" className="orbit-retry-button" disabled={busy} onClick={()=>void act('retry')}><RotateCw size={15} className={busy?'orbit-retry-spinning':undefined} aria-hidden="true"/></IconButton></Tooltip></TooltipProvider>
            :request.canContinue?<Button variant="secondary" size="small" disabled={busy} onClick={()=>void act('continue')}>{busy?'正在继续…':'继续查询'}</Button>:null}
        </div>
      </div>
      {hasBody&&<div className="orbit-request-body">
        {activeRequest&&<div className="orbit-request-quip" data-paused={hidden||undefined} aria-label="等待俏皮话" aria-live="off"><LoaderCircle className="orbit-quip-loading" size={14} aria-hidden="true"/><div className="orbit-quip-copy"><span className="orbit-quip-text" data-fading={fading||undefined}>“{quip}”</span>{ORBIT_QUIPS.map(text=><span className="orbit-quip-size" key={text} aria-hidden="true">“{text}”</span>)}</div></div>}
        {request.state==='partial'&&request.partialReply&&<ChatMarkdown text={request.partialReply}/>}
        {failed&&<p className="orbit-request-error" role="alert">{request.errorInfo?.message||'本次处理未完成，请重试。'}</p>}
        {request.state==='partial'&&<p className="orbit-request-notice">本次查询尚未完成；已取得的资料保留在下方。</p>}
        {actionError&&<p className="orbit-request-action-error" role="alert">{actionError}</p>}
      </div>}
      {hasDetails&&<details className="orbit-request-details">
        <summary>
          <span>处理详情{request.steps?.length?` · ${request.steps.length} 步`:''}</span>
          <ChevronDown size={14} className="orbit-request-chevron" aria-hidden="true"/>
        </summary>
        <div className="orbit-request-details-body">
          {request.steps?.map(s=><p key={s.id} className="orbit-request-step">{s.label} · {({completed:'完成',failed:'失败',running:'未完成'} as Record<string,string>)[s.state]||s.state}{s.query&&` · ${s.query}`}</p>)}
          {request.evidence?.map((e,i)=><details key={i} className="orbit-request-evidence"><summary>{e.tool} · {Object.values(e.args).join(' · ')}</summary><pre>{e.data}</pre></details>)}
          {request.errorInfo&&<p className="orbit-request-diagnostic">诊断编号：{request.errorInfo.requestId||request.id} · {request.errorInfo.code} · {request.errorInfo.stage}</p>}
        </div>
      </details>}
    </div>
  </section>;
}
