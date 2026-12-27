import { modelCover } from '../utils/dot-cover';
import { Link } from 'react-router-dom';
import { ArrowRight, Mail } from 'lucide-react';

export interface DotStory {
  title: string;
  summary: string;
  why: string;
  publisher: string;
  url: string;
  time: string;
}

export function LeadTitle({ title }: { title: string }) {
  const split = title.search(/[，：。！？]/) + 1;
  if (split < 6 || title.length - split < 6 || title.length > 32) return <>{title}</>;
  return <>{title.slice(0,split)}<span className="edition-phrase">{title.slice(split)}</span></>;
}

export function EditionPlot({ hours, title, archive }: { hours: number[]; title?: string | null; archive?: boolean }) {
  const cover = modelCover(title ?? '');
  if (cover) {
    const uri = (svg: string) => 'data:image/svg+xml,' + encodeURIComponent(svg);
    const image = <img className="edition-cover" alt="模型权重示意图" src={uri(cover)} />;
    return archive ? <picture className="edition-art">
      <source media="(min-width:800px)" srcSet={uri(modelCover(title ?? '', true)!)} />
      {image}
    </picture> : image;
  }
  const peak = Math.max(...hours, 1);
  return <figure className="edition-plot">
    <figcaption>资讯发布时间 · 北京时间</figcaption>
    <svg viewBox="-12 -8 744 166" role="img" aria-label={hours.map((n,i) => n ? i + ' 时 ' + n + ' 条' : '').filter(Boolean).join('，')}>
      <rect x="-12" y="-8" width="744" height="166" rx="14" fill="#162f55" />
      {hours.map((n,i) => {
        const height = 5 + 74 * n / peak;
        return <g key={i} transform={`translate(${i*30+15} 0)`}>
          <rect x="-10" y={110-height} width="20" height={height} rx="4" fill={n===peak?'#ff9966':n?'#9cc5ff':'#4f698e'} />
          {!!n && <text textAnchor="middle" fill="white" y={101-height}>{n}</text>}
          {i%3===0 && <text textAnchor="middle" fill="white" y={139}>{String(i).padStart(2,'0')}</text>}
        </g>;
      })}
    </svg>
  </figure>;
}

export function DotEdition({ stories, hours, day, status }: {
  stories: DotStory[]; hours: number[]; day?: { label:string; rows:string[]; remaining?:number }; status: string;
}) {
  const [lead, ...rest] = stories;
  const source = (s: DotStory) => <small><a href={s.url} target="_blank" rel="noopener noreferrer">{s.publisher} ↗</a>
    {'　'}{new Date(s.time).toLocaleString('zh-CN', {timeZone:'Asia/Shanghai',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})}</small>;
  return <article className="dot-edition">
    <div className={day ? 'dot-columns' : undefined}>
      <section>
        <EditionPlot hours={hours} title={lead.title} />
        {source(lead)}
        <h1><LeadTitle title={lead.title} /></h1>
        <p>{lead.summary}</p><p>{lead.why}</p>
        {!!rest.length && <h2>科技速读</h2>}
        {rest.map((story, i) => <details key={story.url}>
          <summary><small>{String(i+2).padStart(2,'0')}</small>{story.title}</summary>
          <p>{story.summary}</p><p>{story.why}</p>{source(story)}
        </details>)}
      </section>
      {day && <aside>
        <Link to="/today">今日行动 <ArrowRight size={16} aria-hidden /></Link>
        <p>{day.label}</p>
        {day.rows.map((row,i) => {
          const index = row.indexOf('　');
          return <div className="edition-action" key={i}>
            <span>{index < 0 ? '' : row.slice(0,index)}</span>
            <span>{row.slice(index+1)}</span>
          </div>;
        })}
        {!!day.remaining && <Link className="edition-remaining" to="/today">另有 {day.remaining} 项</Link>}
      </aside>}
    </div>
    {status && <footer><Mail size={15} aria-hidden/>{status}</footer>}
  </article>;
}
