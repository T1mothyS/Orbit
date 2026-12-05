import { X } from 'lucide-react';
import { Button } from '../ui';
import { CHAT_CONTEXTS, type ChatContextScope } from '../utils/chat-context';
import './chat-context-chips.css';

export function ChatContextChips({ scopes, onRemove }: { scopes: ChatContextScope[]; onRemove: (scope: ChatContextScope) => void }) {
  if (!scopes.length) return null;
  return <ul className="chat-context-chips" aria-label="对话引用范围">{scopes.map(id => {
    const label = CHAT_CONTEXTS.find(scope => scope.id === id)!.label;
    return <li key={id}><Button variant="quiet" size="small" className="oui-tone--brand oui-button--pill" aria-label={'移除引用：' + label}
      onClick={() => onRemove(id)}>@{label}<X size={13} aria-hidden="true" /></Button></li>;
  })}</ul>;
}
