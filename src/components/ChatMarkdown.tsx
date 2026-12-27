import { useRef, useState, type ReactNode } from 'react';
import { Copy } from 'lucide-react';
import { Button, Dialog } from '../ui';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Link } from 'react-router-dom';
import { safeChatHref } from '../utils/chat-markdown';
import { copyNoteText } from '../utils/note-clipboard';

function ChatCodeBlock({ children }: { children: ReactNode }) {
  const code = useRef<HTMLPreElement>(null);
  const [feedback, setFeedback] = useState('');
  return <div className="orbit-chat-code">
    <div className="orbit-chat-code-actions">
      <span aria-live="polite">{feedback}</span>
      <Button variant="quiet" size="small" leadingIcon={<Copy size={14} aria-hidden="true" />} onClick={() => {
        void copyNoteText(code.current?.textContent || '').then(() => setFeedback('已复制')).catch(() => setFeedback('请选中代码后复制'));
      }}>复制代码</Button>
    </div>
    <pre ref={code} tabIndex={0} aria-label="消息代码">{children}</pre>
  </div>;
}

function MessageTable({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const table = <div className="orbit-message-table" role="region" aria-label="消息表格" tabIndex={0}><table>{children}</table></div>;
  return <>
    <Button variant="quiet" size="small" tone="brand" onClick={() => setOpen(true)}>放大表格</Button>
    {table}
    <Dialog open={open} onOpenChange={setOpen} title="消息表格" size="wide">{open && table}</Dialog>
  </>;
}

export function HistoricalReply({ text }: { text: string }) {
  // Keep complete Markdown blocks intact. Fenced code and reference links can span blank lines.
  const parts = /`{3}|~{3}|^\[.+?\]:/m.test(text) ? [text] : text.trim().split(/\n\s*\n/);
  if (parts.length < 3 || parts[0].length > 250 || parts[parts.length - 1].length > 350)
    return <details className="reply-history"><summary>{Array.from(text).slice(0,48).join('')}… 展开全文</summary>
      <ChatMarkdown text={text} /></details>;
  return <>
    <ChatMarkdown text={parts[0]} />
    <details className="reply-history"><summary>展开中间 {parts.length - 2} 段</summary>
      <ChatMarkdown text={parts.slice(1,-1).join('\n\n')} /></details>
    <ChatMarkdown text={parts[parts.length-1]} />
  </>;
}

export function ChatMarkdown({ text }: { text: string }) {
  return <div className="orbit-message-body"><Markdown remarkPlugins={[remarkGfm]} skipHtml
    urlTransform={(url, key) => key === 'src' ? '' : safeChatHref(url) || ''}
    components={{
      img: ({ alt }) => <span className="orbit-blocked-image">[图片未加载{alt ? `：${alt}` : ''}]</span>,
      a: ({ href, children }) => !href ? <span>{children}</span> : href.startsWith('/') ? <Link to={href}>{children}</Link> : <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>,
      pre: ({ children }) => <ChatCodeBlock>{children}</ChatCodeBlock>,
      table: ({ children }) => <MessageTable>{children}</MessageTable>,
    }}>{text}</Markdown></div>;
}
