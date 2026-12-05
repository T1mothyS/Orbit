import { useRef, useState } from 'react';
import { ArrowUp, Plus } from 'lucide-react';
import { IconButton, Input } from '../../ui';
import { homeCommandLine, parseHomeCommandLine } from './home-commands';
import { useOrbitCommandMenu } from './useOrbitCommandMenu';

export function HomeComposer({ admin, onSend }: {
  admin: boolean;
  onSend: (draft: string) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const commands = useOrbitCommandMenu({
    input, admin, draft, scopes: [], setDraft, setScopes: () => undefined,
    onPick(item, token) {
      const suggestion = homeCommandLine(draft, item, token);
      setDraft(suggestion.text);
      requestAnimationFrame(() => input.current?.setSelectionRange(suggestion.caret, suggestion.caret));
    },
  });
  return <div className="home-composer-area" ref={commands.composer} onKeyDown={event => {
    if (event.key === 'Enter' && event.target === input.current && typeof commands.menu === 'object' && commands.menu &&
      !event.nativeEvent.isComposing && !commands.composing.current && parseHomeCommandLine(draft.trim(), admin).command) {
      commands.close(false);
      return;
    }
    commands.keys(event);
  }}>
    <form className="home-composer" aria-label="询问 Orbit" onSubmit={async event => {
      event.preventDefault();
      if (!draft.trim() || sending || commands.composing.current) return;
      commands.close(false);
      setSending(true);
      try {
        if (await onSend(draft.trim())) {
          setDraft(current => current === draft ? '' : current);
        }
      } finally { setSending(false); }
    }}>
      <IconButton type="button" label="打开快捷指令" aria-haspopup="listbox" aria-expanded={commands.menu === 'all'}
        aria-controls={commands.menu === 'all' ? commands.menuId : undefined} variant="quiet"
        onClick={event => commands.open('all', event.currentTarget)}><Plus size={22} aria-hidden="true" /></IconButton>
      <Input ref={input} focusIndicator="container" aria-label="询问 Orbit" placeholder="询问 Orbit 或输入 / 指令…" maxLength={4010}
        value={draft} {...commands.fieldProps} />
      <IconButton type="submit" variant="primary" label="发送给 Orbit" disabled={!draft.trim() || sending}><ArrowUp size={20} aria-hidden="true" /></IconButton>
    </form>
    {commands.panel}
  </div>;
}
