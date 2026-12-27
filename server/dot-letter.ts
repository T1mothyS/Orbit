import { modelCover } from '../src/utils/dot-cover.js';
import { loadImageProcessor } from './runtime/image-processor.js';
import { getDailyActionSnapshot, dailyActionScheduleDate } from './daily-action.js';
import { getAllSchedules } from './schedule-store.js';
import { parseScheduleStart } from './schedule-time.js';
import { dotInbox } from './user-mail-service.js';
import { parseEdition, publicationHours, type Edition } from './dot-edition.js';
import { escapeHtml as esc } from './markdown-renderer.js';

const clock = (d: Date, timeZone = 'Asia/Shanghai') =>
  d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone });
type Section = { label: string; rows: string[]; remaining?: number };

export function personalDay(userId: string, date: string): Section {
  try {
    const { items, timezone } = getDailyActionSnapshot(userId, date);
    const todos = getAllSchedules(userId).filter(s => s.type === 'todo' && !s.is_completed &&
      !s.id.startsWith('reminder-cycle:') && (s.is_unscheduled || (dailyActionScheduleDate(s, timezone) ?? date) <= date));
    const events = items.filter(s => s.type !== 'todo');
    const tasks = todos.map(t => ({ title: t.title, day: t.is_unscheduled ? null : dailyActionScheduleDate(t, timezone) }))
      .sort((a,b) => (a.day ?? 'z').localeCompare(b.day ?? 'z'));
    const rows = tasks.slice(0, 6).map(t => (t.day === date ? '今日' : t.day ? t.day.slice(5) + ' 逾期' : '待安排') + '　' + t.title.slice(0, 90));
    for (const e of events.slice(0, 4)) {
      const at = parseScheduleStart(e.startTime, timezone);
      rows.push((e.allDay || !at ? '全天' : clock(at, timezone)) + '　' + e.title.slice(0, 90));
    }
    return { label: `${tasks.length} 项待办 · ${events.length} 项日程与提醒`, rows, remaining: tasks.length + events.length - rows.length };
  } catch {
    return { label: '待办与日程读取失败', rows: [] };
  }
}

// Plot the actual publication times, without network requests or third-party images.
export function newsPlot(edition: Edition) {
  const hours = publicationHours(edition);
  const peak = Math.max(...hours);
  const bars = hours.map((n, i) => {
    const x = 28 + i * 38;
    const h = 6 + Math.round(112 * n / peak);
    return `<rect x="${x}" y="${160-h}" width="25" height="${h}" rx="5" fill="${n === peak ? '#ff915c' : n ? '#8ebcff' : '#46648f'}"/>
      ${n ? `<text x="${x+12}" y="${147-h}">${n}</text>` : ''}
      ${i % 3 === 0 ? `<text x="${x+12}" y="199">${String(i).padStart(2, '0')}</text>` : ''}`;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="222" viewBox="0 0 960 222"><rect width="960" height="222" fill="#162f55"/><g fill="#ffffff" font-size="24" font-family="sans-serif" text-anchor="middle">${bars}</g></svg>`;
}

export function renderStories(edition: Edition, compact = false) {
  return edition.items.map((item, i) => {
    const cut = (s: string, n: number) => esc(compact && s.length > n ? s.slice(0,n) + '…' : s);
    return `<section style="padding:19px 0;overflow-wrap:anywhere">
      <div style="font-size:13px;color:#5374ac">${i ? String(i+1).padStart(2,'0') : '头条'}　<a style="color:inherit;text-decoration:none" href="${esc(item.url)}" target="_blank" rel="noopener noreferrer">${cut(item.publisher,45)} ↗</a>　${clock(new Date(item.time))}</div>
      <h2 style="font-size:${i ? 19 : 26}px;line-height:1.42;margin:7px 0 10px">${cut(item.title,110)}</h2>
      <p style="margin:0 0 8px">${cut(item.summary, 280)}</p>
      <p style="margin:0;opacity:.86">${cut(item.why,160)}</p></section>`;
  }).join('');
}

export async function dotLetter(userId: string, recipient: string, date: string, body: string, reportUrl: string, permitted: () => boolean) {
  const edition = parseEdition(body);
  if (!edition || edition.date !== date) throw new Error('DOT_INVALID_EDITION');
  if (edition.rich) {
    const { readerLetter } = await import('./dot-reader-letter.js');
    if (!permitted()) throw Error('DOT_BINDING_CHANGED');
    return readerLetter(userId,recipient,body,edition,reportUrl);
  }
  const cover = modelCover(edition.items[0].title);
  const caption = cover ? '模型权重示意图' : `本期 ${edition.items.length} 则资讯 · 来源发布时间分布（北京时间，按小时）`;
  const sharp = await loadImageProcessor();
  const image = await sharp(Buffer.from(cover ?? newsPlot(edition))).png().toBuffer().catch(() => null);
  if (!permitted()) throw Error('DOT_BINDING_CHANGED');
  // Keep the original edition envelope-only. Rechecking permission does not enable body classification.
  const inbox = await dotInbox(userId, recipient, undefined, undefined, permitted);
  if (!permitted()) throw Error('DOT_BINDING_CHANGED');
  const day = personalDay(userId, date);
  const sections: Section[] = [day, inbox];
  const personal = sections.map(({label,rows,remaining}) => `<div style="margin:14px 0;padding:14px 18px;background:#eff4fc;border-radius:12px">
    <strong style="color:#224c94">${esc(label)}</strong>
    ${rows.map(row => {
      const split = row.indexOf('　');
      if (remaining === undefined || split < 0) return `<div style="margin-top:6px">${esc(row)}</div>`;
      return `<div style="margin-top:6px"><span style="display:inline-block;width:92px;color:#53647b;font-size:13px">${esc(row.slice(0,split))}</span>${esc(row.slice(split+1))}</div>`;
    }).join('')}${remaining ? `<small>另有 ${remaining} 项</small>` : ''}</div>`).join('');
  const html = `<div style="background:#f4f6f9;padding:12px 0"><table width="100%" role="presentation" style="max-width:660px;margin:auto;background:white;color:#1c2d45;font:15px/1.75 sans-serif;table-layout:fixed;overflow-wrap:anywhere"><tr><td style="padding:22px">
    <strong style="font-size:23px">Orbit　个人日报</strong><div>${esc(edition.title)}</div>
    ${personal}
    ${image ? `<img alt="${caption}" style="display:block;width:100%;border-radius:10px" src="cid:hours@orbit"/>` : ''}
    ${cover && image ? '' : `<small>${caption}${image ? '' : ' · 配图生成失败'}</small>`}
    ${renderStories(edition,true)}
    <a style="color:#204f99;text-decoration:none" href="${esc(reportUrl)}">在 Orbit 阅读本期 ↗</a>
    </td></tr></table></div>`;
  return { subject: edition.title, html, text: sections.map(s => [s.label,...s.rows].join('\n')).join('\n\n') + '\n\n' + body + '\n' + reportUrl,
    attachments: image ? [{ filename:'hours.png', cid:'hours@orbit', content:image, contentType:'image/png' }] : [] };
}
