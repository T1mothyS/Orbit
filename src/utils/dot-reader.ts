import type { DailyActionWeather } from './daily-action.js';

export const sections = ['lead', 'brief', 'focus', 'deep', 'watch', 'extra'] as const;
export type Section = typeof sections[number];
export const sectionNames: Record<Section, string> = {
  lead: '今日头条', brief: '新闻速读', focus: '重点精读', deep: '深度阅读', watch: '持续关注', extra: '拓展阅读',
};
export interface DotStory {
  title: string;
  summary: string;
  why: string;
  publisher: string;
  url: string;
  time: string;
  section?: Section;
  category?: string;
  paragraphs?: string[];
  sources?: { publisher: string; url: string }[];
  followUp?: string;
  imageHints?: { query: string; page?: string };
  topics?: string[];
  eventKey?: string;
  priority?: number;
  image?: DotPhoto;
}
export interface ReaderIssue {
  date:string; contentHash:string; stories?:DotStory[];
  rich?:boolean; preparation?:'ready'|'preparing'|'unavailable'; agenda?:DotDay;
  market?:DotMarket; marketNote?:MarketNote; personalAvailable?:boolean;
  mediaFailures?:number; photoCount?:number; dotUpdate?:number;
  emailStatus?:string;
}
export interface DotPhoto {
  filename: string;
  illustration?: true;
  author: string;
  page: string;
  license: string;
  licenseUrl: string;
  caption: string;
}
export const equitySymbols = ['SSEC','HSI','IXIC'] as const;
export interface IndexClose {
  symbol: typeof equitySymbols[number];
  date: string;
  close: number;
  url: string;
}
export interface Quote {
  symbol: string;
  name: string;
  unit: string;
  provider: string;
  source: string;
  corroboration?: string;
  points: { date: string; value: number; source?: string; corroboration?: string }[];
  change: number | null;
  stale: boolean;
}
export interface DotMarket {
  quotes: Quote[];
  missing: string[];
}
export interface MarketNote {
  text: string;
  url: string;
  publisher: string;
  published_at: string;
}
export interface DotDay {
  tasks: { id: string; title: string; label: string; href: string }[];
  events: { title: string; time: string; location?: string; href?: string; ended: boolean; conflict?: boolean }[];
  remaining: number;
  error?: string;
}
export interface DotMail {
  label: string;
  rows: string[];
  entries?: { sender: string; subject: string; action?: string }[];
}
export interface DotPersonal {
  inbox: DotMail;
  weather: DailyActionWeather;
}
export function groups(stories: DotStory[]) {
  return sections.map(key => ({ key, title: sectionNames[key],
    stories: stories.filter((s, i) => (s.section ?? (i === 0 ? 'lead' : 'brief')) === key),
  })).filter(g => g.stories.length);
}
export function quoteText(q: Quote) {
  const last = q.points[q.points.length - 1];
  const digits = q.symbol === 'USDCNY' ? 4 : 2;
  return { date: last.date, value: last.value.toLocaleString('zh-CN', {
    minimumFractionDigits: digits, maximumFractionDigits: digits,
  }), change: q.change == null ? '' : (q.change > 0 ? '+' : '') + q.change.toFixed(2) + '%' };
}
export function sparkline(points: Quote['points']) {
  const values = points.map(p => p.value);
  const low = Math.min(...values), high = Math.max(...values);
  return values.map((v, i) => [2 + i * 136 / Math.max(1, values.length - 1),
    high === low ? 16 : 29 - 26 * (v - low) / (high - low)].map(n => n.toFixed(1)).join(',')).join(' ');
}
type Forecast = Extract<DailyActionWeather, { state: 'available' }>;
type DisplayWeather = Exclude<DailyActionWeather, Forecast> | Omit<Forecast, 'code'>;

export function weatherText(w: DisplayWeather) {
  if (w.state === 'unconfigured') return '';
  if (w.state === 'unavailable') return '天气暂不可用';
  return [w.place, w.description, w.low != null && w.high != null ? Math.round(w.low) + '–' + Math.round(w.high) + '°C' : '',
    w.rain != null && w.rain >= 50 ? '降雨 ' + Math.round(w.rain) + '%' : '', w.cached ? '缓存预报' : ''].filter(Boolean).join(' · ');
}
