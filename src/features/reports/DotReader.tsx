import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight, ArrowUpRight, Bookmark, Moon, Sun, ThumbsDown, ThumbsUp } from 'lucide-react';
import { Button, Dialog, IconButton, Select, SurfaceButton, Tooltip } from '../../ui';
import { groups, type DotStory } from '../../utils/dot-reader';
import { usePageRequest } from '../../hooks/usePageRequest';
import { readReportDetail, type DailyReport } from './report-data';
import { useAuth } from '../../hooks/useAuth';
import { ReaderDay, ReaderTodoFeedback } from './ReaderDay';
import { useReaderTodos } from './useReaderTodos';
import { ReaderMarket } from './ReaderMarket';
import { useReaderMarks } from './useReaderMarks';
import './reader.css';

interface Props {
  report:DailyReport;
  editions:{contentHash:string;dotUpdate?:number}[];
  goBack:()=>void; dark:boolean; toggleTheme:()=>void;
}

function dateLabel(s:string) {
  const date = new Date(s+'T12:00:00+08:00');
  return s.slice(5).replace('-','/')+' · '+date.toLocaleDateString('zh-CN',{weekday:'short',timeZone:'Asia/Shanghai'});
}

function Picture({story,important=false}:{story:DotStory;important?:boolean}) {
  const [broken,setBroken]=useState(false);
  const photo=story.image;
  if (!photo) return null;
  return broken ? <small className="rd-missing">配图未能加载</small> :
    <img className="rd-pic" src={'/daily-report-media/'+photo.filename} alt={photo.caption}
      loading={important?'eager':'lazy'} decoding="async" onError={()=>setBroken(true)}/>;
}

function Credit({story}:{story:DotStory}) {
  const p=story.image;
  if (!p) return null;
  return <figcaption>{p.illustration ? p.caption : <>
    {p.caption} · <a target="_blank" rel="noopener noreferrer" href={p.page}>{p.author}</a>
    {' · '}<a target="_blank" rel="noopener noreferrer" href={p.licenseUrl}>{p.license}</a> · 已缩放</>}
  </figcaption>;
}

function StoryButton({story,open,view}:{story:DotStory;open:()=>void;view:'brief'|'side'|'feature'}) {
  return <SurfaceButton className={'rd-story rd-'+view} onClick={open} aria-label={'阅读 '+story.title}>
    {view==='feature' && <Picture story={story}/>}
    <span className="rd-story-text">
      <strong>{story.title}</strong>
      {view!=='side' && <span className="rd-summary">{story.summary}</span>}
      <small>{story.category ?? story.publisher}</small>
    </span>
    {view!=='feature' && <Picture story={story}/>}
  </SurfaceButton>;
}

function Article({story,number}:{story:DotStory;number:number}) {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(()=>{
    const container = ref.current?.closest('.oui-popup-body');
    if (container) container.scrollTop=0;
  },[number]);
  const sources=[{publisher:story.publisher,url:story.url},...story.sources ?? []];
  const prose=[...new Set([story.summary,...story.paragraphs ?? [],story.why,story.followUp].filter(Boolean))];
  return <article ref={ref} className="rd-article">
    <h2>{story.title}</h2>
    <small>{story.publisher} · {new Date(story.time).toLocaleString('zh-CN',{
      timeZone:'Asia/Shanghai',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23',
    })}</small>
    {story.image && <figure><Picture key={story.image.filename} story={story} important/><Credit story={story}/></figure>}
    {prose.map((p,i)=><p key={i}>{p}</p>)}
    <div className="rd-sources">{sources.map(s=>
      <a key={s.url} target="_blank" rel="noopener noreferrer" href={s.url}>{s.publisher}<ArrowUpRight size={15} aria-hidden/></a>)}
    </div>
  </article>;
}

function useSections(keys:string) {
  const nav=useRef<HTMLElement>(null);
  const [active,setActive]=useState('lead');
  useLayoutEffect(()=>{
    const element=nav.current;
    const scroller=element?.closest('main');
    if (!element || !scroller) return;
    const sections=[...scroller.querySelectorAll<HTMLElement>('[data-section]')];
    let frame=0;
    const update=()=>{
      frame=0;
      const y=element.getBoundingClientRect().bottom+40;
      let current=sections[0];
      for (const section of sections) {
        if (section.getBoundingClientRect().top>y) break;
        current=section;
      }
      if (scroller.scrollTop>0 && scroller.scrollHeight-scroller.clientHeight-scroller.scrollTop<2) current=sections[sections.length-1];
      if (current) setActive(current.dataset.section!);
    };
    const onScroll=()=>{if (!frame) frame=requestAnimationFrame(update);};
    update();
    scroller.addEventListener('scroll',onScroll,{passive:true});
    window.addEventListener('resize',onScroll);
    return ()=>{scroller.removeEventListener('scroll',onScroll);window.removeEventListener('resize',onScroll);cancelAnimationFrame(frame);};
  },[keys]);
  useEffect(()=>{
    const element=nav.current;
    const target=element?.querySelector<HTMLElement>('[aria-current]');
    if (!element || !target) return;
    const outer=element.getBoundingClientRect(),inner=target.getBoundingClientRect();
    if (inner.left<outer.left || inner.right>outer.right) element.scrollLeft+=inner.left-outer.left-20;
  },[active,keys]);
  function jump(key:string) {
    const target=document.getElementById('rd-'+key);
    if (!target) return;
    target.scrollIntoView({block:'start'});
    target.focus({preventScroll:true});
  }
  return {nav,active,jump};
}

export function DotReader({report,editions,goBack,dark,toggleTheme}:Props) {
  const {user}=useAuth();
  const request=usePageRequest();
  const [params,setParams]=useSearchParams();
  const {contentHash,date,source,id}=report;
  const [issue,setIssue]=useState(report);
  const [loadError,setLoadError]=useState(false);
  const requests=useRef(0);
  const stories=issue.stories!;
  const [current,setCurrent]=useState<number|'saved'|null>(()=>{
    const index=params.get('article');
    return index && /^(0|[1-9]\d?)$/.test(index) && +index<stories.length? +index : null;
  });
  const [fromSaved,setFromSaved]=useState(false);
  const selected=typeof current==='number'?stories[current]:undefined;
  const {saved,votes,change,temporary}=useReaderMarks(user!.id,contentHash);
  const refresh=useCallback(async ()=>{
    const generation=++requests.current;
    try {
      const {report:updated}=await readReportDetail(request,date,source,contentHash);
      if (!updated?.rich || updated.id!==id || !updated.stories?.length) throw Error();
      if (generation===requests.current) {setIssue(updated);setLoadError(false);}
    } catch {
      if (generation===requests.current) {
        setLoadError(true);
        setIssue(previous=>({...previous,agenda:undefined,personalAvailable:false}));
      }
    }
  },[request,contentHash,date,source,id]);

  useEffect(()=>{
    const check=()=>{if (!document.hidden) void refresh();};
    const timer=issue.preparation==='preparing' || issue.emailStatus==='QUEUED' ? window.setInterval(check,20000) : undefined;
    const untilTomorrow=Date.parse(date+'T00:00:00+08:00')+86400000-Date.now();
    const midnight=issue.agenda && untilTomorrow>0 ? window.setTimeout(()=>{
      setIssue(previous=>({...previous,agenda:undefined,personalAvailable:false}));
      check();
    },untilTomorrow+500) : undefined;
    document.addEventListener('visibilitychange',check);
    window.addEventListener('orbit:data-change',check);
    return ()=>{
      window.clearInterval(timer);
      window.clearTimeout(midnight);
      document.removeEventListener('visibilitychange',check);
      window.removeEventListener('orbit:data-change',check);
      requests.current++;
    };
  },[date,issue.preparation,issue.emailStatus,!!issue.agenda,refresh]);

  // The agenda is temporarily hidden when an issue refresh fails. Keep
  // unresolved actions with this edition while the reader is still open.
  const todos = useReaderTodos(issue.agenda, refresh, loadError);
  const checkOnly = loadError && !issue.agenda && todos.feedback.length > 0;
  useLayoutEffect(() => {
    if (checkOnly && document.activeElement === document.body) document.getElementById('rd-check')?.focus();
  }, [checkOnly]);
  const collection=groups(stories);
  const weekend=[0,6].includes(new Date(date).getUTCDay());
  const [main,...side]=collection[0].stories;
  const sections:{key:string;name:string;body:(ordinal:string)=>ReactNode}[]=[
    {key:'lead',name:'今日头条',body:()=><div className={'rd-lead'+(main.image?'':' rd-no-image')}>
      {main.image && <SurfaceButton className="rd-main-image" aria-label={'打开头条 '+main.title} onClick={()=>setCurrent(0)}>
        <Picture story={main} important/>
      </SurfaceButton>}
      <div className="rd-lead-body">
        <h1><SurfaceButton onClick={()=>setCurrent(0)}>{main.title}</SurfaceButton></h1>
        <p>{main.summary}</p>
        <small>{[main.category,main.publisher,main.image && (main.image.illustration?'AI 专题插画':'资料照')].filter(Boolean).join(' · ')}</small>
        {side.map(s=><StoryButton key={s.url} story={s} open={()=>setCurrent(stories.indexOf(s))} view="side"/>)}
      </div>
    </div>},
  ];
  if (issue.agenda) sections.push({key:'day',name:'我的一天',body:number=>
    <ReaderDay todos={todos} date={date} contentHash={contentHash} number={number} agenda={issue.agenda!} personalAvailable={issue.personalAvailable} refresh={refresh}/>});
  else if (checkOnly) sections.push({key:'check',name:'待办核对',body:number=><>
    <div className="rd-line"><h2><i aria-hidden>{number}</i>待办核对</h2></div>
    <ReaderTodoFeedback todos={todos} focus={() => document.getElementById('rd-check')?.focus()} />
  </>});
  if (issue.market) sections.push({key:'market',name:'市场概览',body:number=>
    <ReaderMarket market={issue.market!} note={issue.marketNote} number={number}/>});
  for (const g of collection.slice(1)) {
    const name=g.key==='extra'&&weekend?'周末阅读':g.title;
    const brief=g.key==='brief';
    sections.push({key:g.key,name,body:number=><>
      <div className="rd-line"><h2><i aria-hidden>{number}</i>{name}</h2></div>
      <div className={brief?'rd-feed':g.stories.length===3?'rd-grid rd-thirds':'rd-grid'}>
        {g.stories.map(s=><StoryButton key={s.url} story={s} open={()=>setCurrent(stories.indexOf(s))} view={brief?'brief':'feature'}/>)}
      </div>
    </>});
  }
  const {nav,active,jump}=useSections(sections.map(s=>s.key).join(' '));
  function close() {
    setCurrent(null);setFromSaved(false);
    if (params.has('article')) {
      const next=new URLSearchParams(params);
      next.delete('article');setParams(next,{replace:true});
    }
  }
  const index=typeof current==='number'?current:-1;
  const savedArticle=saved.includes(index);
  const controls=selected ? <>
    {fromSaved && <IconButton variant="quiet" label="返回本期收藏" onClick={()=>{setCurrent('saved');setFromSaved(false);}}><ArrowLeft size={18}/></IconButton>}
    <IconButton variant="quiet" label={savedArticle?'取消收藏':'收藏文章'} aria-pressed={savedArticle}
      onClick={()=>change(index,'saved')}><Bookmark size={18} fill={savedArticle?'currentColor':'none'}/></IconButton>
  </> : undefined;
  const theme=dark?'切换到浅色':'切换到深色';
  return <div className="rd-paper">
    <header className="rd-head">
      <Tooltip content="返回日报列表"><IconButton variant="quiet" label="返回日报列表" onClick={goBack}><ArrowLeft size={20}/></IconButton></Tooltip>
      <div className="rd-identity">
        <div><img alt="Orbit" width="81" height="20" src={'/dot-brand/orbit-small-'+(dark?'dark':'light')+'.svg'}/>个人日报</div>
        <time dateTime={date}>{dateLabel(date)}{issue.dotUpdate && editions.length<2?' · 加更 '+issue.dotUpdate:''}</time>
      </div>
      <Tooltip content="本期收藏"><IconButton variant="quiet" label="本期收藏" onClick={()=>setCurrent('saved')}><Bookmark size={19}/></IconButton></Tooltip>
      <Tooltip content={theme}><IconButton variant="quiet" label={theme} onClick={toggleTheme}>{dark?<Sun size={19}/>:<Moon size={19}/>}</IconButton></Tooltip>
    </header>
    <div className="rd-index">
      <nav ref={nav} aria-label="本期栏目">{sections.map(s=><SurfaceButton key={s.key} aria-current={active===s.key?'location':undefined}
        onClick={()=>jump(s.key)}>{s.name}</SurfaceButton>)}</nav>
      {editions.length>1 && <div className="edition-picker"><Select label="同日版本" value={contentHash}
        options={editions.map(r=>({value:r.contentHash,label:r.dotUpdate?'加更 '+r.dotUpdate:'正刊'}))}
        onValueChange={value=>{if (value) setParams({edition:value});}}/></div>}
    </div>
    {loadError && <p role="alert">更新失败 <Button variant="link" onClick={refresh}>重试</Button></p>}
    {issue.preparation==='preparing' && <p role="status">配图与行情正在准备中</p>}
    {issue.preparation==='unavailable' && <p role="status">本期配图与行情暂不可用 <Button variant="link" onClick={refresh}>刷新</Button></p>}
    {sections.map((s,i)=><section key={s.key} data-section={s.key} tabIndex={-1} id={'rd-'+s.key} aria-label={s.name}>
      {s.body(String(i).padStart(2,'0'))}
    </section>)}
    <footer>
      {typeof issue.photoCount==='number' && issue.photoCount<stories.length && <span>有 {stories.length-issue.photoCount} 篇未找到合适配图</span>}
      {issue.emailStatus==='FAILED' && <span>邮件投递状态需核对</span>}
      <Button variant="link" onClick={()=>jump('lead')}>返回头条</Button>
    </footer>
    <Dialog open={current!==null} onOpenChange={open=>{if (!open) close();}} size="wide" className="rd-dialog"
      title={current==='saved'?'本期收藏':(selected?.category || '阅读全文')} headerActions={controls}
      footer={selected?<div className="rd-bottom">
        <IconButton variant="quiet" label="喜欢" sentiment="more" shape="circle" aria-pressed={votes[index]==='more'}
          onClick={()=>change(index,'more')}><ThumbsUp size={18}/></IconButton>
        <IconButton variant="quiet" label="不喜欢" sentiment="less" shape="circle" aria-pressed={votes[index]==='less'}
          onClick={()=>change(index,'less')}><ThumbsDown size={18}/></IconButton>
        <span>{index+1} / {stories.length}</span>
        <IconButton variant="quiet" label="上一篇" disabled={index===0} onClick={()=>setCurrent(index-1)}><ArrowLeft size={19}/></IconButton>
        <IconButton variant="quiet" label="下一篇" disabled={index===stories.length-1} onClick={()=>setCurrent(index+1)}><ArrowRight size={19}/></IconButton>
      </div>:undefined}>
      {temporary && <p role="status">浏览器未允许保存，标记仅在本次阅读时有效</p>}
      {current==='saved' ? <div className="rd-saved">
        {saved.filter(i=>stories[i]).map(i=><StoryButton key={i} story={stories[i]} view="side" open={()=>{setFromSaved(true);setCurrent(i);}}/>)}
        {!saved.length && <p>还没有收藏的报道</p>}
      </div> : selected && <Article story={selected} number={index}/>}
    </Dialog>
  </div>;
}
