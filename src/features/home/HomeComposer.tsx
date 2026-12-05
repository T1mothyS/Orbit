import { useRef, useState } from 'react';
import { ArrowUp, Plus } from 'lucide-react';
import { IconButton, Input } from '../../ui';
import { ChatContextChips } from '../../components/ChatContextChips';
import type { ChatContextScope } from '../../utils/chat-context';
import { useOrbitCommandMenu, type OrbitCommand } from './useOrbitCommandMenu';

export function HomeComposer({ admin, onSend, onCommand }: {
  admin: boolean;
  onSend: (draft: string, scopes: ChatContextScope[]) => Promise<boolean>;
  onCommand: (item: OrbitCommand, draft: string, scopes: ChatContextScope[], origin: HTMLElement | null) => void;
}) {
  const [draft, setDraft] = useState('');
  const [scopes, setScopes] = useState<ChatContextScope[]>([]);
  const [sending, setSending] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const commands = useOrbitCommandMenu({ input, admin, draft, scopes, setDraft, setScopes, onCommand });
  return <div className="home-composer-area" ref={commands.composer} onKeyDown={commands.keys}>
    <ChatContextChips scopes={scopes} onRemove={id => {
      setScopes(previous => previous.filter(scope => scope !== id));
      input.current?.focus({ preventScroll: true });
    }} />
    <form className="home-composer" aria-label="询问 Orbit" onSubmit={async event => {
      event.preventDefault();
      if (!draft.trim() || sending || commands.composing.current) return;
      commands.close(false);
      setSending(true);
      try {
        if (await onSend(draft.trim(), scopes)) {
          setDraft(current => current === draft ? '' : current);
          setScopes(current => current === scopes ? [] : current);
        }
      } finally { setSending(false); }
    }}>
      <IconButton type="button" label="打开快捷指令" aria-haspopup="listbox" aria-expanded={commands.menu === 'all'}
        aria-controls={commands.menu === 'all' ? commands.menuId : undefined} variant="quiet"
        onClick={event => commands.open('all', event.currentTarget)}><Plus size={22} aria-hidden="true" /></IconButton>
      <Input ref={input} focusIndicator="container" aria-label="询问 Orbit" placeholder="询问 Orbit…" maxLength={500}
        value={draft} {...commands.fieldProps} />
      <IconButton type="submit" variant="primary" label="发送给 Orbit" disabled={!draft.trim() || sending}><ArrowUp size={20} aria-hidden="true" /></IconButton>
    </form>
    {commands.panel}
  </div>;
}
