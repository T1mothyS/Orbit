import { parseAiSelection, type AiSelection } from './ai-selection';
import type { CheckinEntry } from './checkin';

export function computeHomeGreeting(now: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone, hour: '2-digit', hourCycle: 'h23', weekday: 'short',
  }).formatToParts(now);
  const hour = Number(parts.find(part => part.type === 'hour')?.value);
  const weekend = parts.some(part => part.type === 'weekday' && (part.value === 'Sat' || part.value === 'Sun'));
  if (hour < 5 || hour >= 22) return '夜深了，今晚辛苦了';
  if (hour < 9) return '早上好，新的一天开始了';
  if (hour < 11) return weekend ? '周末好，今天慢慢来' : '上午好';
  if (hour < 14) return '中午好，给自己留点休息时间';
  if (hour < 17) return weekend ? '周末下午好' : '下午好';
  if (hour < 20) return '傍晚好';
  return '晚上好，今天过得怎么样？';
}

export function formatHomeDate(now: Date, timezone: string): string {
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: timezone, month: 'long', day: 'numeric', weekday: 'long',
  }).format(now);
}

export interface HomePreferences {
  enabled: boolean;
  useContext: boolean;
  selection: AiSelection | null;
}

export const DEFAULT_HOME_PREFERENCES: HomePreferences = { enabled: false, useContext: false, selection: null };

export function parseHomePreferences(value: unknown): HomePreferences {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('首页推荐设置格式不正确');
  const { enabled, useContext, selection } = value as Record<string, unknown>;
  if (typeof enabled !== 'boolean' || typeof useContext !== 'boolean') throw new Error('请核对首页推荐开关');
  const parsed = selection == null ? null : parseAiSelection(selection);
  if (enabled && !parsed) throw new Error('请选择首页推荐模型');
  return { enabled, useContext, selection: parsed };
}

export interface HomeItem {
  id: string;
  title: string;
  explanation: string;
  href: string;
  source: 'schedule' | 'reminder' | 'checkin';
  kind?: 'event' | 'todo' | 'recurring' | 'checkin';
  checkin?: CheckinEntry;
}

export interface HomeSnapshot {
  date: string;
  timezone: string;
  generatedAt: string;
  greeting: string;
  items: HomeItem[];
  aiAvailable: boolean;
}

export interface HomeRecommendation {
  status: 'ready' | 'rules' | 'cooldown' | 'error';
  items: HomeItem[];
}
