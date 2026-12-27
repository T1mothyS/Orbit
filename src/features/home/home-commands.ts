import { CHAT_CONTEXTS, type ChatContextScope } from '../../utils/chat-context';

export const commandGroups = ['创建与记录', '查询与回顾', '报告与研究', '导入与工具', '引用范围'] as const;
type Group = typeof commandGroups[number];
export type HomeAction = 'schedule' | 'note' | 'checkin' | 'reminder' | 'experience' | 'today' | 'review' | 'search' | 'report' | 'stats' | 'research' | 'import' | 'help' | 'tools' | 'admin';
export type HomeMenuItem = {
  group: Group; label: string; keywords: readonly string[];
} & ({ kind: 'command'; id: HomeAction; href?: string; admin?: boolean } | { kind: 'reference'; id: ChatContextScope; description: string });

const commands: HomeMenuItem[] = [
  { kind:'command', id:'schedule', group:'创建与记录', label:'记日程', keywords:['calendar','安排','待办','新建日程'], href:'/schedule' },
  { kind:'command', id:'note', group:'创建与记录', label:'速记', keywords:['memo','记事','便签'] },
  { kind:'command', id:'checkin', group:'创建与记录', label:'打卡', keywords:['habit','习惯','记录'] },
  { kind:'command', id:'reminder', group:'创建与记录', label:'周期提醒', keywords:['cycle','提醒','新建提醒'], href:'/reminders' },
  { kind:'command', id:'experience', group:'创建与记录', label:'记经历', keywords:['journal','经历'], href:'/library/experience' },
  { kind:'command', id:'today', group:'查询与回顾', label:'梳理今日', keywords:['agenda','今日安排','今天','待办'] },
  { kind:'command', id:'review', group:'查询与回顾', label:'每日回顾', keywords:['reflect','复盘','总结'] },
  { kind:'command', id:'search', group:'查询与回顾', label:'全站搜索', keywords:['find','查找'] },
  { kind:'command', id:'report', group:'报告与研究', label:'情报日报', keywords:['digest','简报','日报'], href:'/reports' },
  { kind:'command', id:'stats', group:'报告与研究', label:'活动报告', keywords:['statistics','统计','活动','周报'], href:'/project?view=statistics' },
  { kind:'command', id:'research', group:'报告与研究', label:'研究观点', keywords:['research','研究','观点'], href:'/research' },
  { kind:'command', id:'import', group:'导入与工具', label:'邮箱导入', keywords:['mail','邮件','导入'], href:'/import' },
  { kind:'command', id:'help', group:'导入与工具', label:'使用教程', keywords:['guide','帮助','指南'], href:'/help' },
  { kind:'command', id:'tools', group:'导入与工具', label:'工具中心', keywords:['utility','工具'], href:'/tools' },
  { kind:'command', id:'admin', group:'导入与工具', label:'管理面板', keywords:['operator','运维','管理'], admin:true },
];
const references: HomeMenuItem[] = CHAT_CONTEXTS.map(context => ({ ...context, kind:'reference', group:'引用范围' }));
export interface HomeToken { kind: '/' | '@'; start: number; end: number; query: string }
export function homeToken(value: string, caret: number): HomeToken | null {
  const head = value.slice(0, caret);
  const match = /(?:^|\s)([\/@])([^\s\/@]*)$/u.exec(head);
  if (!match) return null;
  const [, prefix, query] = match;
  return { kind: prefix as HomeToken['kind'], start: caret - query.length - 1,
    end: caret + (value.slice(caret).match(/^[^\s\/@]*/u)?.[0].length ?? 0), query };
}
export function withoutHomeToken(value: string, token: HomeToken | null) {
  return token ? value.slice(0, token.start) + value.slice(token.end) : value;
}

export function homeMenuItems(mode: 'all' | HomeToken['kind'], query: string, admin: boolean, selected: ChatContextScope[]) {
  const candidates = mode === '/' ? commands : mode === '@' ? references : [...commands, ...references];
  const search = query.normalize('NFKC').toLocaleLowerCase();
  return candidates.filter(item => {
    // Keep historical /research references resolvable without advertising the retired command.
    if (item.kind === 'command' && item.id === 'research') return false;
    if (item.kind === 'command' && item.admin && !admin || item.kind === 'reference' && selected.includes(item.id)) return false;
    return [item.id, item.label, ...item.keywords].some(value => value.toLocaleLowerCase().includes(search));
  });
}

export function commandMessage(action: HomeAction, text: string, scopes: ChatContextScope[]) {
  if (action === 'schedule' && text.trim()) {
    return { text: '请根据以下内容起草待确认的日程：' + text.trim(), scopes };
  }
  const base = action === 'today' ? {
    prompt: '请查看今天的日程和待办，梳理最值得关注的安排及下一步。',
    scopes: ['schedule', 'reminder'] as const,
  } : action === 'review' ? {
    prompt: '请查看今天的日程和打卡记录，回顾今天的进展和接下来值得关注的事。',
    scopes: ['schedule', 'checkin'] as const,
  } : undefined;
  if (!base) return undefined;
  return { text: [base.prompt, text.trim()].filter(Boolean).join('\n\n'), scopes: [...new Set<ChatContextScope>([...base.scopes, ...scopes])] };
}

export function homeCommandLine(draft: string, item: HomeMenuItem, token: HomeToken | null) {
  const prefix = item.kind === 'reference' ? '@' + item.label : '/' + item.id;
  if (item.kind === 'command' || item.id === 'note' && !draft.slice(0, token?.start ?? draft.length).trim()) {
    const args = withoutHomeToken(draft, token).trim();
    return { text: prefix + ' ' + args, caret: prefix.length + 1 + args.length };
  }
  if (!token) {
    const text = draft.trimEnd();
    const next = (text ? text + ' ' : '') + prefix + ' ';
    return { text: next, caret: next.length };
  }
  const after = draft.slice(token.end).trimStart();
  const before = draft.slice(0, token.start) + prefix + ' ';
  return { text: before + after, caret: before.length };
}

export function parseHomeCommandLine(draft: string, admin: boolean) {
  const slash = /^\/([^\s/@]+)(?:\s+|$)/u.exec(draft);
  const note = /^@记事(?:\s+|$)/u.exec(draft);
  const command = slash ? slash[1].toLowerCase() : note ? 'note' : undefined;
  const selected = command && commands.find((item): item is Extract<HomeMenuItem, { kind: 'command' }> =>
    item.kind === 'command' && item.id === command && (!item.admin || admin));
  const argument = (slash ? draft.slice(slash[0].length) : note ? draft.slice(note[0].length) : draft).trim();
  const scopes: ChatContextScope[] = [];
  // A note body is literal text. Other commands and messages can reference read-only context.
  const text = command === 'note' ? argument : argument.replace(/(^|\s)@([^\s@]+)(?=\s|$)/gu, (whole, before, label) => {
    const scope = CHAT_CONTEXTS.find(item => item.label === label);
    if (!scope) return whole;
    if (!scopes.includes(scope.id)) scopes.push(scope.id);
    return before;
  }).trim();
  return { command: selected || undefined, unknown: !!command && !selected, text, scopes };
}
