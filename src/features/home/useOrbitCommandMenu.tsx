import { useEffect, useId, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { Button } from '../../ui';
import type { ChatContextScope } from '../../utils/chat-context';
import { commandGroups, homeMenuItems, homeToken, withoutHomeToken, type HomeMenuItem, type HomeToken } from './home-commands';
import './command-menu.css';

export type OrbitCommand = Extract<HomeMenuItem, { kind: 'command' }>;

export function useOrbitCommandMenu({ input, admin, draft, scopes, setDraft, setScopes, onCommand, onPick }: {
  input: RefObject<HTMLInputElement | HTMLTextAreaElement>;
  admin: boolean;
  draft: string;
  scopes: ChatContextScope[];
  setDraft: (text: string) => void;
  setScopes: (scopes: ChatContextScope[]) => void;
  onPick?: (item: HomeMenuItem, token: HomeToken | null) => void;
  onCommand?: (item: OrbitCommand, draft: string, scopes: ChatContextScope[], origin: HTMLElement | null) => void;
}) {
  const [menu, setMenu] = useState<'all' | '/' | '@' | HomeToken | null>(null);
  const [cursor, setCursor] = useState(0);
  const composer = useRef<HTMLDivElement>(null);
  const restoreFocus = useRef<HTMLElement | null>(null);
  const activeOption = useRef<HTMLButtonElement | null>(null);
  const composing = useRef(false), reopenBlocked = useRef(false);
  const menuId = useId();
  const items = menu ? homeMenuItems(typeof menu === 'string' ? menu : menu.kind, typeof menu === 'string' ? '' : menu.query, admin, scopes) : [];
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
    if (typeof menu === 'string') activeOption.current?.focus({ preventScroll: true });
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
    if (focus) (typeof menu === 'string' ? restoreFocus.current ?? input.current : input.current)?.focus({ preventScroll: true });
  }
  function choose(item: HomeMenuItem) {
    const token = typeof menu === 'string' ? null : menu;
    const remaining = withoutHomeToken(draft, token);
    const origin = typeof menu === 'string' ? restoreFocus.current ?? input.current : input.current;
    close(false);
    if (onPick) {
      onPick(item, token);
      input.current?.focus({ preventScroll: true });
      return;
    }
    setDraft(remaining);
    if (item.kind === 'reference') {
      setScopes(scopes.includes(item.id) ? scopes : [...scopes, item.id]);
      input.current?.focus({ preventScroll: true });
      requestAnimationFrame(() => {
        if (token) input.current?.setSelectionRange(token.start, token.start);
      });
    } else {
      origin?.focus({ preventScroll: true });
      onCommand?.(item, remaining, scopes, origin);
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
    if (event.target instanceof HTMLElement && !(event.target === input.current || composer.current?.contains(event.target))) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    } else if (event.key === 'Tab') {
      if (typeof menu === 'string') restoreFocus.current?.focus({ preventScroll: true });
      setMenu(null);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (items.length) setCursor((active + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length);
    } else if (event.key === 'Enter' && items.length > 0 && (typeof menu !== 'string' || event.target !== restoreFocus.current)) {
      event.preventDefault();
      if (items[active]) choose(items[active]);
    }
  }

  const panel = menu && <div id={menuId} className="home-command-panel" role="listbox" aria-label={menu === 'all' ? 'Orbit 快捷指令与引用' : menu === '/' || typeof menu !== 'string' && menu.kind === '/' ? 'Orbit 指令' : '引用范围建议'}>
      {items.length === 0 && <p className="oui-help" role="status">没有匹配的{(menu === '@' || typeof menu !== 'string' && menu.kind === '@') ? '引用' : '指令'}</p>}
      {commandGroups.map((group, position) => {
        const options = items.filter(item => item.group === group);
        return options.length > 0 && <div key={group} role="group" aria-labelledby={menuId + '-group-' + position}>
          <p id={menuId + '-group-' + position}>{group}</p>
          {options.map(item => {
            const index = items.indexOf(item);
            return <Button key={item.kind + item.id} ref={index === active ? activeOption : undefined} id={optionId(index)} role="option"
              variant="quiet" aria-selected={index === active} tabIndex={-1} onMouseDown={event => { if (typeof menu !== 'string') event.preventDefault(); }}
              onClick={() => choose(item)}>
              <span className="home-command-label">{item.kind === 'command' ? '/' + item.id : '@' + item.label}</span>
              <small className="home-command-description">{item.kind === 'command' ? item.label : item.description}</small>
            </Button>;
          })}
        </div>;
      })}
    </div>;

  function open(mode: 'all' | '/' | '@', origin?: HTMLElement | null) {
    if (menu === mode) { close(true); return; }
    restoreFocus.current = origin ?? input.current;
    reopenBlocked.current = true;
    setCursor(0);
    setMenu(mode);
  }

  function changed(field: HTMLInputElement | HTMLTextAreaElement) {
    reopenBlocked.current = false;
    setDraft(field.value);
    detect(field.value, field.selectionStart ?? field.value.length);
  }

  const inline = !!menu && typeof menu !== 'string';
  const fieldProps = {
    role: inline ? 'combobox' : undefined,
    'aria-expanded': inline ? true : undefined,
    'aria-controls': inline ? menuId : undefined,
    'aria-autocomplete': inline ? 'list' as const : undefined,
    'aria-activedescendant': inline && active >= 0 ? optionId(active) : undefined,
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => changed(event.currentTarget),
    onClick: (event: React.MouseEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (typeof menu === 'string') close(false);
      else detect(draft, event.currentTarget.selectionStart ?? draft.length);
    },
    onCompositionStart: () => { composing.current = true; setMenu(null); },
    onCompositionEnd: (event: React.CompositionEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      composing.current = false;
      changed(event.currentTarget);
    },
  };
  return { composer, menuId, menu, open, close, keys, composing, fieldProps, panel };
}
