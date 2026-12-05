import { parseAiSelection, type AiSelection } from './ai-selection';
import type { CheckinEntry } from './checkin';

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
