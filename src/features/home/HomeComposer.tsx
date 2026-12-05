import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { ArrowUp, Plus } from 'lucide-react';
import { Button, IconButton, Input } from '../../ui';
import { ChatContextChips } from '../../components/ChatContextChips';
import type { ChatContextScope } from '../../utils/chat-context';
import { commandGroups, homeMenuItems, homeToken, withoutHomeToken, type HomeMenuItem, type HomeToken } from './home-commands';

export function HomeComposer({ admin, onSend, onCommand }: {
  admin: boolean;
  onSend: (draft: string, scopes: ChatContextScope[]) => void;
  onCommand: (item: Extract<HomeMenuItem, { kind: 'command' }>, draft: string, scopes: ChatContextScope[], origin: HTMLElement | null) => void;
}) {
  const [draft, setDraft] = useState('');
  const [scopes, setScopes] = useState<ChatContextScope[]>([]);
  const [menu, setMenu] = useState<'all' | HomeToken | null>(null);
  const [cursor, setCursor] = useState(0);
  const composer = useRef<HTMLDivElement>(null), input = useRef<HTMLInputElement>(null), trigger = useRef<HTMLButtonElement>(null);
  const activeOption = useRef<HTMLButtonElement | null>(null);
  const composing = useRef(false), reopenBlocked = useRef(false);
  const menuId = useId();
  const items = menu ? homeMenuItems(menu === 'all' ? 'all' : menu.kind, menu === 'all' ? '' : menu.query, admin, scopes) : [];
  const active = Math.min(cursor, items.length - 1);
  const optionId = (index: number) => menuId + '-item-' + index;

  useEffect(() => {
    if (!menu) return;
    function outside(event: PointerEvent | FocusEvent) {
      if (event.target instanceof Node && !composer.current?.contains(event.target)) { reopenBlocked.current = true; setMenu(null); }
    }
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
    };
  }, [menu]);
  useEffect(() => {
    if (menu === 'all') activeOption.current?.focus({ preventScroll: true });
    activeOption.current?.scrollIntoView({ block: 'nearest' });
  }, [active, menu]);

  function detect(text: string, caret: number) {
    if (!composing.current && !reopenBlocked.current) {
      setMenu(homeToken(text, caret));
      setCursor(0);
    }
  }
  function close(focus: boolean) {
    reopenBlocked.current = true;
    setMenu(null);
    if (focus) (menu === 'all' ? trigger : input).current?.focus({ preventScroll: true });
  }
  function choose(item: HomeMenuItem) {
    const token = menu === 'all' ? null : menu;
    const remaining = withoutHomeToken(draft, token);
    const origin = (menu === 'all' ? trigger : input).current;
    close(false);
    setDraft(remaining);
    if (item.kind === 'reference') {
      setScopes(previous => previous.includes(item.id) ? previous : [...previous, item.id]);
      input.current?.focus({ preventScroll: true });
      requestAnimationFrame(() => {
        if (token) input.current?.setSelectionRange(token.start, token.start);
      });
    } else {
      origin?.focus({ preventScroll: true });
      onCommand(item, remaining, scopes, origin);
    }
  }
  function keys(event: KeyboardEvent) {
    if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (!menu) {
      if (event.key === 'ArrowDown' && event.target === input.current) {
        const token = homeToken(draft, input.current?.selectionStart ?? draft.length);
        if (token) { event.preventDefault(); reopenBlocked.current = false; setCursor(0); setMenu(token); }
      }
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    } else if (event.key === 'Tab') {
      if (menu === 'all') trigger.current?.focus({ preventScroll: true });
      setMenu(null);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (items.length) setCursor((active + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length);
    } else if (event.key === 'Enter' && event.target !== trigger.current) {
      event.preventDefault();
      if (items[active]) choose(items[active]);
    }
  }

  return <div className="home-composer-area" ref={composer} onKeyDown={keys}>
    <ChatContextChips scopes={scopes} onRemove={id => {
      setScopes(previous => previous.filter(scope => scope !== id));
      input.current?.focus({ preventScroll: true });
    }} />
    <form className="home-composer" aria-label="询问 Orbit" onSubmit={event => {
      event.preventDefault();
      if (draft.trim() && !composing.current) { close(false); onSend(draft.trim(), scopes); }
    }}>
      <IconButton ref={trigger} label="打开快捷指令" aria-haspopup="listbox" aria-expanded={menu === 'all'}
        aria-controls={menu === 'all' ? menuId : undefined} variant="quiet" onClick={() => {
          if (menu === 'all') close(true);
          else { reopenBlocked.current = true; setCursor(0); setMenu('all'); }
        }}><Plus size={22} aria-hidden="true" /></IconButton>
      <Input ref={input} focusIndicator="container" aria-label="询问 Orbit" placeholder="询问 Orbit…" maxLength={500}
        role={menu && menu !== 'all' ? 'combobox' : undefined} aria-expanded={menu && menu !== 'all' ? true : undefined}
        aria-controls={menu && menu !== 'all' ? menuId : undefined} aria-autocomplete={menu && menu !== 'all' ? 'list' : undefined}
        aria-activedescendant={menu && menu !== 'all' && active >= 0 ? optionId(active) : undefined}
        value={draft} onChange={event => {
          reopenBlocked.current = false;
          setDraft(event.target.value);
          detect(event.target.value, event.target.selectionStart ?? event.target.value.length);
        }} onClick={event => {
          if (menu === 'all') close(false);
          else detect(draft, event.currentTarget.selectionStart ?? draft.length);
        }} onCompositionStart={() => { composing.current = true; setMenu(null); }}
        onCompositionEnd={event => {
          composing.current = false;
          const value = event.currentTarget.value;
          setDraft(value); reopenBlocked.current = false;
          detect(value, event.currentTarget.selectionStart ?? value.length);
        }} />
      <IconButton type="submit" variant="primary" label="带到主对话草稿" disabled={!draft.trim()}><ArrowUp size={20} aria-hidden="true" /></IconButton>
    </form>
    {menu && <div id={menuId} className="home-command-panel" role="listbox" aria-label={menu === 'all' ? 'Orbit 快捷指令与引用' : menu.kind === '/' ? 'Orbit 指令' : '引用范围建议'}>
      {items.length === 0 && <p className="oui-help" role="status">没有匹配的{menu !== 'all' && menu.kind === '@' ? '引用' : '指令'}</p>}
      {commandGroups.map((group, position) => {
        const options = items.filter(item => item.group === group);
        return options.length > 0 && <div key={group} role="group" aria-labelledby={menuId + '-group-' + position}>
          <p id={menuId + '-group-' + position}>{group}</p>
          {options.map(item => {
            const index = items.indexOf(item);
            return <Button key={item.kind + item.id} ref={index === active ? activeOption : undefined} id={optionId(index)} role="option"
              variant="quiet" aria-selected={index === active} tabIndex={-1} onMouseDown={event => { if (menu !== 'all') event.preventDefault(); }}
              onClick={() => choose(item)}><span>{item.label}</span><small>{item.kind === 'command' ? '/' + item.id : '@' + item.label}</small></Button>;
          })}
        </div>;
      })}
    </div>}
  </div>;
}
