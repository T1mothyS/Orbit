import type { FetchMessageObject, MessageStructureObject } from 'imapflow';
import { loadMailReaders } from './runtime/mail-readers.js';
import type { DotMail } from '../src/utils/dot-reader.js';

const sensitive = /验证码|动态码|动态口令|密码|登录|口令|安全码|授权码|验证链接|私钥|重置|银行卡|安全警报|一次性|身份证|secret|reset|verify|verification|passcode|password|sign.in|\botp\b|token|\bcode\b|\d{4,}|https?:|@/i;
const ascii = (s: string) => s.normalize('NFKC').replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim();
const actions: [RegExp, string][] = [
  [/会(?:议|面).{0,10}取消|(?:meeting|invitation) cancel(?:l)?ed/i,'会议取消'],
  [/改期|延期|时间调整|地点变更|rescheduled/i, '时间或地点有变'],
  [/请.{0,14}(?:回复|答复|反馈)|please (?:reply|respond)/i, '待回复'],
  [/请.{0,18}(?:确认|核对|审批|审阅)|please (?:confirm|review|approve)/i, '待确认'],
  [/请.{0,18}(?:提交|补充|上传|填写)|please (?:submit|complete)/i, '待提交'],
  [/取件|领取|已送达|ready for pickup/i, '取件通知'],
  [/邀请|会议|参会|invitation/i, '会议邀请'],
];
const subjects: [RegExp, string][] = [
  [/评审稿|设计稿|审阅意见|修改意见|review comments?/i, '稿件评审'],
  [/日程安排|会议时间|会议地点|开会时间|会议议程|meeting agenda/i, '会议安排'],
  [/文档.{0,8}更新|新增.{0,6}附件|修订版|updated document/i, '文档更新'],
  [/行程|车次|登机|航班|出发时间|itinerary/i, '出行安排'],
  [/交付|里程碑|项目进度|project update/i, '项目进展'],
  [/到期|续订|续费|subscription renewal/i, '服务到期或续订'],
];

function anchoredDeadline(value: string | undefined, sent?: Date) {
  if (!value || !/^(今天|今日|明天|明日)/.test(value)) return value;
  // Do not silently move an old unread message's relative date to today.
  if (!sent || !Number.isFinite(+sent)) return;
  const when = new Date(+sent + 8*3600000 + (value.startsWith('明') ? 86400000 : 0));
  return (when.getUTCMonth()+1)+'月'+when.getUTCDate()+'日'+value.slice(2);
}

// Return only controlled labels and an explicit deadline. Never copy prose, links,
// quoted replies, embedded messages or the contents of a MIME attachment.
export function actionLabel(text: string, sent?:Date): string | undefined {
  const current = text.split(/(?:^|\n)(?:>|On .{0,150}wrote:|发件人[:：]|-{2,}\s*(?:Original Message|原始邮件))/i)[0];
  const sentences = current.split(/[。！？!?\r\n]/).map(ascii).filter(Boolean);
  let subject: string | undefined;
  for (const sentence of sentences.slice(0, 30)) {
    if (sensitive.test(sentence) || /(?:无需|不必|请勿|不再|不用|撤回|请忽略|勿回|不要|do not|no need|ignore)/i.test(sentence)) continue;
    if (/取消|cancell?ed/i.test(sentence)) {
      if (actions[0][0].test(sentence)) return actions[0][1];
      continue;
    }
    subject ??= subjects.find(([pattern])=>pattern.test(sentence))?.[1];
    const match = actions.find(([re]) => re.test(sentence));
    if (!match) continue;
    const deadline = sentence.match(/(?:今天|今日|明天|明日|周[一二三四五六日天]|(?:1[0-2]|[1-9])月(?:[12]\d|3[01]|[1-9])日)\s*(?:(?:[01]?\d|2[0-3]):[0-5]\d)?\s*(?:之)?前/);
    return [subject, anchoredDeadline(deadline?.[0],sent), match[1]].filter(Boolean).join(' · ');
  }
  return subject;
}

function textPart(node?: MessageStructureObject, depth = 0): MessageStructureObject | undefined {
  if (!node || depth > 5 || (node.disposition && node.disposition.toLowerCase() !== 'inline') ||
      [...Object.keys(node.parameters ?? {}),...Object.keys(node.dispositionParameters ?? {})]
        .some(key => /^(?:file)?name(?:\*|$)/i.test(key)) || node.type.toLowerCase().startsWith('message/')) return;
  if (/^text\/(plain|html)$/i.test(node.type)) return node;
  if (!/^multipart\//i.test(node.type)) return;
  const children = (node.childNodes ?? []).slice(0, 12).map(n => textPart(n, depth + 1));
  return children.find(n => n?.type.toLowerCase() === 'text/plain') ?? children.find(Boolean);
}

// null means the message is no longer an eligible unread. undefined is a partial read.
type ReadPart = (uid: number, key: string, maxLength: number) => Promise<Buffer | undefined | null>;
export async function localMailSummary(messages: FetchMessageObject[], total: number, count: number, readPart: ReadPart): Promise<DotMail> {
  const { simpleParser } = await loadMailReaders();
  const seen = new Set<string>();
  const entries: NonNullable<DotMail['entries']> = [];
  let partial = messages.length < count;
  const ordered = messages.slice().sort((a,b) => b.uid - a.uid).flatMap(m => {
    if (!m.envelope) { partial = true; return []; }
    const subject = ascii(m.envelope.subject || '');
    const name = ascii(m.envelope.from?.[0]?.name || '');
    if (!subject || sensitive.test(subject) || sensitive.test(name)) return [];
    const key = (m.envelope.from?.[0]?.address || name).toLowerCase() + '\n' +
      subject.replace(/^(?:(?:答复|回复|转发|re|fw|fwd):\s*)+/i, '').toLowerCase();
    if (seen.has(key)) return [];
    seen.add(key);
    const rank = actionLabel(subject) ? 0 : /newsletter|订阅|简报|促销|特惠|日报/i.test(subject) ? 2 : 1;
    return [{ m, subject: subject.slice(0,90), sender: name.slice(0,28), rank }];
  }).sort((a,b) => a.rank - b.rank);
  for (const {m,subject,sender} of ordered.slice(0,5)) {
    let action = actionLabel(subject,m.envelope?.date);
    const part = textPart(m.bodyStructure);
    const key = part?.part || '1';
    if (part && /^\d+(?:\.\d+)*$/.test(key)) {
      try {
        const limit = 32 * 1024;
        const bytes = await readPart(m.uid, key, limit);
        if (bytes === null) { partial = true; continue; }
        if (!bytes?.length || bytes.length > limit) throw Error();
        const charset = part.parameters?.charset ?? 'utf-8';
        const encoding = part.encoding ?? '8bit';
        if (!/^[\w.-]{1,32}$/.test(charset) || !/^(?:7bit|8bit|base64|quoted-printable)$/i.test(encoding)) throw Error();
        const head = 'Content-Type: ' + part.type + '; charset=' + charset + '\r\nContent-Transfer-Encoding: ' + encoding + '\r\n\r\n';
        const parsed = await simpleParser(Buffer.concat([Buffer.from(head), bytes]), {
          skipImageLinks: true, skipTextToHtml: true, skipTextLinks: true,
        });
        if (parsed.text?.includes('\uFFFD')) partial = true;
        else if (!parsed.html || !/(<blockquote\b|gmail_quote|yahoo_quoted|divRplyFwdMsg)/i.test(parsed.html)) {
          action = actionLabel(parsed.text || '',m.envelope?.date) || action;
        }
      } catch { partial = true; }
    }
    entries.push({sender, subject, action});
  }
  return { entries, rows: entries.map(item => item.subject),
    label: total ? total + ' 封未读 · 检查 ' + messages.length + ' 封 · 展示 ' + entries.length + ' 封' +
      (partial ? ' · 部分未读到' : '') : '暂无未读' };
}
