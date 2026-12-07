export const CHAT_CONTEXTS = [
  { id: 'library', label: '知识库', description: '引用知识库资料', keywords: ['knowledge', 'library', '资料'] },
  { id: 'schedule', label: '日程', description: '引用日程与待办', keywords: ['schedule', 'calendar', '安排', '待办'] },
  { id: 'reminder', label: '周期提醒', description: '引用周期事务', keywords: ['reminder', 'cycle', '提醒'] },
  { id: 'note', label: '记事', description: '引用记事内容', keywords: ['note', 'notes', '便签'] },
  { id: 'report', label: '日报', description: '引用情报日报', keywords: ['report', 'digest', '情报'] },
  { id: 'checkin', label: '打卡', description: '引用打卡记录', keywords: ['checkin', 'habit', '习惯'] },
] as const;
export type ChatContextScope = typeof CHAT_CONTEXTS[number]['id'];

export function parseChatContextScopes(value: unknown): ChatContextScope[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > CHAT_CONTEXTS.length || value.some(id => !CHAT_CONTEXTS.some(scope => scope.id === id))) {
    throw new Error('对话引用范围无效');
  }
  return CHAT_CONTEXTS.filter(scope => value.includes(scope.id)).map(scope => scope.id);
}
