import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ArrowLeft, ArrowUp, Moon, Orbit, SlidersHorizontal, Sun, Trash2, ThumbsDown, ThumbsUp } from 'lucide-react'
import type { Issue, Story, Profile, Change } from '../dot-validation/reader.js'
import { tags } from '../dot-validation/tags.js'
import '../../src/design/tokens.css'
import { Button, IconButton, StepSlider, SegmentedControl, SearchField, Section, SettingRow, Accordion, AccordionItem, InlineNotice, LoadingState } from '../../src/ui/index.js'
import '../../src/design/typography.css'
import '../../src/design/motion.css'
import '../../src/ui/ui.css'
import './reader.css'

const names=['头条','AI','科技','开源','家庭实验室','效率','世界','深读','尝试']
const headings=['今日头条','AI 前沿','科技与数码','开源与开发者工具','家庭实验室','效率与 AI 实践','重要世界动态','今日深度阅读','今日值得尝试']
const modes: Record<number,string>={1:'多看','-1':'少看',0:'默认'}
const illustrations=['s1','s4','s7','s11','s13','s16','s19','s21','s23','s26']
function Wave({index}:{index:number}){
  const ref=useRef<HTMLCanvasElement>(null)
  useEffect(()=>{
    const c=ref.current!.getContext('2d')!
    c.fillStyle=['#102556','#182c30','#391c3a'][index%3]; c.fillRect(0,0,1000,430)
    for(let j=0;j<76;j++){
      c.beginPath()
      for(let x=0;x<=1000;x+=2){
        const y=215+(j-38)*3+Math.sin(x/(88-index*4)+j/21+index)*121*Math.exp(-((x-500)**2)/155000)
        c.lineTo(x,y)
      }
      c.strokeStyle='hsla('+(201+index*44+j*.55)+',95%,78%,.72)'
      c.lineWidth=1.5;c.stroke()
    }
    c.fillStyle='#ffba72';c.beginPath();c.arc(762,104,49,0,2*Math.PI);c.fill()
  },[index])
  return <figure><canvas width="1000" height="430" ref={ref} role="img" aria-label="以多层曲线和圆点构成的抽象插画"/><figcaption>Orbit 原创示意图</figcaption></figure>
}
async function load():Promise<{sample:Issue,profile:Profile}>{
  const res=await fetch('/reader')
  if(!res.ok)throw Error()
  return res.json()
}
function sentiment(value:string): 'neutral'|'more'|'less' {
  return value==='1'?'more':value==='-1'?'less':'neutral'
}
const steps = ['-1','0','1'].map(value=>({value,label:modes[Number(value)],sentiment:sentiment(value)}))
const filters = [{value:'',label:'全部'},{value:'1',label:'喜欢'},{value:'-1',label:'不喜欢'}].map(option=>({...option,sentiment:sentiment(option.value)} as const))
function App(){
  const [data,set]=useState<Awaited<ReturnType<typeof load>>>()
  const [dark,theme]=useState(matchMedia('(prefers-color-scheme: dark)').matches)
  useEffect(()=>{document.documentElement.classList.toggle("dark",dark)},[dark])
  const [wide,setWide]=useState(matchMedia('(min-width: 768px)').matches)
  useEffect(()=>{
    const mq=matchMedia('(min-width: 768px)')
    const change=()=>setWide(mq.matches)
    mq.addEventListener('change',change)
    return ()=>mq.removeEventListener('change',change)
  },[])
  const [prefs,edit]=useState(false),[filter,select]=useState(''),[query,search]=useState('')
  const [pending,lock]=useState(false),[error,warn]=useState(''),[note,say]=useState('')
  const [adjust,toggle]=useState(''),[expanded,expand]=useState('')
  const scroll=useRef(0)
  useEffect(()=>{
    function refresh(){load().then(v=>set(old=>old&&v.profile.revision<old.profile.revision?old:v)).catch(()=>warn('暂时无法读取，请刷新页面'))}
    refresh()
    window.addEventListener('focus',refresh)
    return ()=>window.removeEventListener('focus',refresh)
  },[])
  if(!data)return error?<InlineNotice tone="danger" title={error}/>:<LoadingState label="正在打开早报…"/>
  const {sample,profile:p}=data
  const stories=sample.articles
  const all=[...new Set(stories.flatMap(tags))]
  function page(open:boolean){
    if(open)scroll.current=window.scrollY
    edit(open);select('');search('');toggle('')
    requestAnimationFrame(()=>window.scrollTo(0,open?0:scroll.current))
  }
  async function save(change:Change){
    if(pending)return
    lock(true);warn('');say('')
    const {key,kind,value}=change
    if(kind==='vote')set({sample,profile:{...p,votes:{...p.votes,[key]:value}}})
    try{
      const r=await fetch('/reader',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({...change,revision:p.revision})})
      if(!r.ok)throw Error()
      set({sample,profile:await r.json()});say('已记录，仅用于本次预览')
    }catch{
      set({sample,profile:p})
      try{set(await load());warn('保存未确认，已重新读取最新偏好，请核对。')}
      catch{warn('连接中断，已恢复上次显示。请刷新核对保存结果。')}
    }finally{lock(false)}
  }
  function rule(key:string){
    const removed=Object.hasOwn(p.removed,key)
    const [category,...words]=key.split(' · ')
    return <div className="rule" key={key}>
      <div className="term"><small>{category}</small><strong>{words.join(' · ')}</strong></div>
      {removed?<Button variant="quiet" size="small" disabled={pending} onClick={()=>save({key,kind:'restore',value:0})}>恢复关键词</Button>:<>
        <StepSlider label={key} hideLabel value={String(p.rules[key]??0)} options={steps}
          commitOnRelease busy={pending}
          onChange={value=>save({key,kind:'rule',value:Number(value) as Change['value']})}/>
        <IconButton shape="circle" variant="quiet" tone="danger" disabled={pending} title="删除关键词" label={'删除关键词 · '+key}
          onClick={()=>save({key,kind:'remove',value:0})}><Trash2/></IconButton>
      </>}
    </div>
  }
  function feedback(a:Story,place:string){
    const target=place+a.id
    return <div className="feedback">
      {([1,-1] as const).map(v=><IconButton shape="circle" variant="quiet" key={v} sentiment={v===1?'more':'less'} title={v===1?'喜欢':'不喜欢'} label={v===1?'喜欢':'不喜欢'} disabled={pending} aria-pressed={p.votes[a.id]===v}
        onClick={()=>save({kind:'vote',key:a.id,value:p.votes[a.id]===v?0:v})}>
        {v===1?<ThumbsUp/>:<ThumbsDown/>}</IconButton>)}
      <IconButton shape="circle" variant="quiet" title="调整偏好" label="调整偏好" aria-pressed={adjust===target} aria-expanded={adjust===target} onClick={()=>toggle(adjust===target?'':target)}><SlidersHorizontal/></IconButton>
      {adjust===target&&<div className="tune">{tags(a).map(rule)}</div>}
    </div>
  }
  const match=(key:string)=>key.toLowerCase().includes(query.trim().toLowerCase())
  const records=stories.filter(a=>p.votes[a.id]&&(!filter||p.votes[a.id]===Number(filter))&&[a.title,...tags(a)].some(match))
  return <div className={dark?'paper oui-root dark':'paper oui-root'}>
    <header><div className="bar"><b><Orbit/> Orbit</b><small>合成预览</small>
      <Button variant="quiet" leadingIcon={prefs?<ArrowLeft/>:<SlidersHorizontal/>} onClick={()=>page(!prefs)}>{prefs?'返回阅读':'阅读偏好'}</Button>
      <IconButton variant="quiet" shape="circle" label="切换主题" onClick={()=>theme(!dark)}>{dark?<Sun/>:<Moon/>}</IconButton></div>
      {!prefs&&<nav>{names.map((n,i)=><a key={n} href={'#part'+i}>{n}</a>)}</nav>}
      <div className="receipt" role="status">{error?<InlineNotice tone="danger" title={error}/>:pending?'保存中…':note}</div>
    </header>
    {prefs?<section className="settings">
      <h1>阅读偏好</h1>
      <p>默认跟随喜欢与不喜欢的反馈。手动设置优先，本期顺序保持不变。</p>
      <div className="filters">
        <SearchField pairedWithSegments label="筛选" placeholder="标题、主题、产品或来源" value={query} onValueChange={search}/>
        <SegmentedControl label="反馈类型" options={filters} value={filter} onChange={select}/>
      </div>
      <Section layout="grouped" title={`反馈记录（${records.length}）`}>
        {!records.length&&<p className="empty">{filter||query?'没有匹配的反馈':'在文章下点一下拇指，即可在这里查看反馈。'}</p>}
        {records.map(a=><SettingRow compact={wide&&adjust!=='pref'+a.id} key={a.id} label={a.title}
          description={<>{p.votes[a.id]>0?'轻微增加':'轻微降低'}相关偏好<br/>
            <span className="record-tags">{tags(a).map(t=><span key={t}>{t.replace(' · ',' · ')}{p.rules[t]?'（手动'+modes[p.rules[t]]+'）':''}</span>)}</span></>}>
          {feedback(a,'pref')}
          <Button variant="quiet" size="small" disabled={pending} onClick={()=>save({key:a.id,kind:'vote',value:0})}>清除此条影响</Button>
        </SettingRow>)}
      </Section>
      <Section layout="grouped" title="关键词偏好" description="删除后可恢复，文章反馈会保留。">
        {all.filter(t=>match(t)&&!Object.hasOwn(p.removed,t)).map(rule)}
        {!all.some(t=>match(t)&&!Object.hasOwn(p.removed,t))&&<p className="empty">没有匹配的关键词</p>}
      </Section>
      {Object.keys(p.removed).some(match)&&<Accordion><AccordionItem title="已删除的关键词">
        {Object.keys(p.removed).filter(match).map(rule)}</AccordionItem></Accordion>}
    </section>:<section>
      <div className="intro" id="top"><div><div className="date">{sample.day}　/　周五</div><h1>个人早报</h1>
        <p>早安，今天有 {stories.length} 篇内容，含 2 篇深读。</p><small>06:30 截稿 · 北京时间<br/>个人日程与天气未接入预览</small></div>
        <div className="overview">{sample.overview.map(id=>{
          const a=stories.find(x=>x.id===id)!
          return <div key={id}><a href={'#'+id}>{a.title}</a>{feedback(a,'top')}</div>
        })}</div></div>
      {names.map((name,i)=><section id={'part'+i} key={name}>
        <h2><span>{String(i+1).padStart(2,'0')}</span>{headings[i]}</h2>
        {name==='尝试'&&<p>选一段自己的录音，在本机试一次离线听写，记下第一个字出现的时间。</p>}
        <div className={i===0?'headlines':'columns'}>
        {stories.filter(a=>a.slot==='lead'?i===0:a.section===name).map(a=>
          <article key={a.id} id={a.id}>
            {illustrations.includes(a.id)&&<Wave index={illustrations.indexOf(a.id)}/>}
            <small>{a.archive?'往期深读 · ':''}{a.sources[0].name}　{a.date}</small>
            <h3>{a.title}</h3><p>{a.summary}</p>
            {a.slot==='deep'&&<><Accordion><AccordionItem title={expanded===a.id?'收起':'展开深读'} open={expanded===a.id} onOpenChange={open=>expand(open?a.id:'')}>
              {expanded===a.id&&<p>{a.analysis}</p>}</AccordionItem></Accordion></>}
            {feedback(a,'story')}
          </article>)}</div>
      </section>)}
      <a className="up" href="#top"><ArrowUp/>返回概览</a>
    </section>}
    <footer>Orbit　/　隔离演示 · 反馈仅在本次预览服务中保存</footer>
  </div>
}
createRoot(document.getElementById('root')!).render(<App/>)
