import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Mail, MessageSquare, Monitor, RefreshCw, Smartphone } from 'lucide-react';
import { useAuth } from '../../../hooks/useAuth';
import { Accordion, AccordionItem, Button, ConfirmDialog, Dialog, EmptyState, ErrorState, IconButton,
  InlineNotice, LoadingState, SegmentedControl, StatusIndicator } from '../../../ui';
import type { ReceiptItem, ReceiptPage, ReceiptTime } from '../../../utils/notification-receipt';
import { SettingRow } from '../SettingFields';
import { useSettingsActive, useSettingsRequest, useSettingsState } from '../SettingsState';
import { channels, decisions, fetchReceipts, outcomes, receiptLabel, receiptTime, sendDecision,
  type Decision } from './receiptPresentation';

const icons = { email: Mail, in_app: MessageSquare, browser: Monitor, push: Smartphone };
const ready = { email: 'SMTP 接受', in_app: '写入聊天', browser: '进入弹窗队列', push: 'FCM 接受' };
const sources = [{ value: 'standard', label: '常规通知' }, { value: 'mobile', label: '手机推送' }] as const;
const filters = [{ value: 'all', label: '全部记录' }, { value: 'attention', label: '暂停与核对' }] as const;

function TimeRow({ label, at }: { label: string; at: ReceiptTime }) {
  return <div><dt>{label}</dt><dd>{receiptTime(at)}</dd></div>;
}

function deviceName({ deviceLabel }: ReceiptItem) {
  return deviceLabel == null ? '原设备已解绑或更新' : deviceLabel.trim() || '未命名的 Android 设备';
}

function ReceiptDetails({ item, children }: { item: ReceiptItem; children: ReactNode }) {
  const r = item.receipt;
  const archive = r.state === 'imported';
  const attempts = archive ? r.importedHistory ?? [] : r.attempts;
  return <div className="receipt-details">
    {archive ? <p className="oui-help">来自个人备份，仅供回看。不会重新投递。</p>
      : r.channel === 'email' && <p className="oui-help">SMTP 接受只表示邮件服务器已接收请求，是否到达请查看收件箱。</p>}
    {r.channel === 'push' && <>
      <p>接收设备 · <bdi>{deviceName(item)}</bdi></p>
      <p className="oui-help">FCM 接受表示推送服务收到了请求。手机是否收到或展示，请以设备上的实际通知为准。</p>
      {r.unavailable && <p className="oui-help">设备或提醒条件已变化，暂时无法恢复。</p>}
      {r.state === 'invalid' && <p className="oui-help">回执记录不完整，无法据此补投。请在手机上核实。</p>}
    </>}
    {!archive && r.missingOccurrence && <p className="oui-help">原提醒已变更，暂时无法恢复。</p>}
    {!archive && r.actions.includes('review') && <p className="oui-help">上一次提交结果不明。请先核实是否收到。
      {r.state === 'uncertain' && r.actions.includes('pause') && '系统可能再次投递。'}</p>}
    {children}
    <dl className="receipt-times">
      <TimeRow label="计划时间" at={item.scheduledAt} />
      <TimeRow label="创建" at={r.createdAt} />
      {!archive && <>
        <TimeRow label="入队" at={r.queuedAt} />
        <TimeRow label={ready[r.channel]} at={r.acceptedAt} />
        {r.channel !== 'email' && <>
          <TimeRow label={r.channel === 'push' ? '手机收到' : r.channel === 'browser' ? '浏览器领取' : '卡片加载'} at={r.deviceReceiptAt} />
          <TimeRow label={r.channel === 'in_app' ? '卡片显示' : '系统展示'} at={r.displayedAt} />
          <TimeRow label="点击" at={r.viewedAt} />
        </>}
        {r.quietUntil && <TimeRow label="免打扰结束" at={r.quietUntil} />}
        {r.nextRetryAt && <TimeRow label={r.actions.includes('pause') ? '计划重试' : '原重试时间'} at={r.nextRetryAt} />}
        {r.pausedAt && <TimeRow label="暂停" at={r.pausedAt} />}
        {r.resumedAt && <TimeRow label="恢复" at={r.resumedAt} />}
        {r.deadline && !r.acceptedAt && <TimeRow label="重试截止" at={r.deadline} />}
        {r.review && <TimeRow label={r.review.result === 'observed' ? '本人确认收到' : '本人停止补投'} at={r.review.at} />}
      </>}
    </dl>
    {!archive && r.browserObservations.map((event, i) => <div key={i}>
      <h3>第 {i + 1} 次弹窗</h3>
      <dl className="receipt-times">
        <TimeRow label="领取" at={event.receivedAt} />
        <TimeRow label="请求系统弹窗" at={event.issuedAt} />
        <TimeRow label="系统展示" at={event.displayedAt} />
        <TimeRow label="点击" at={event.viewedAt} />
        {event.errorAt && <TimeRow label="弹窗报错" at={event.errorAt} />}
      </dl>
    </div>)}
    {attempts.length > 0 && <div>
      <h3>{archive ? '备份中的尝试' : '投递尝试'}</h3>
      <ol className="receipt-attempts">{attempts.map((a, i) => <li key={i}>
        <span>第 {a.number} 次 · {outcomes[a.outcome]}</span>
        <span className="oui-help">{receiptTime(a.startedAt)} 开始{a.endedAt ? '，' + receiptTime(a.endedAt) + ' 结束' : ''}</span>
        {a.submittedAt && <span className="oui-help">提交于 {receiptTime(a.submittedAt)}</span>}
        {a.lateAcceptedAt && <span className="oui-help">后续收到接受回执 · {receiptTime(a.lateAcceptedAt)}</span>}
      </li>)}</ol>
    </div>}
    {!archive && r.previousAttempts > 0 && <p className="oui-help">另有 {r.previousAttempts} 次早期尝试缺少明细。</p>}
    <p className="oui-help">投递编号 <bdi>{r.deliveryId}</bdi></p>
  </div>;
}

type Query = { source: 'standard' | 'mobile'; filter: 'all' | 'attention'; cursors: (string | null)[] };
type Confirmation = { item: ReceiptItem; choice: Decision };
type Feedback = { id: string; text: string; error?: boolean };

export function NotificationReceipts() {
  const active = useSettingsActive();
  const request = useSettingsRequest();
  const { authHeaders: current } = useAuth();
  const { authHeaders: owner } = useSettingsState();
  const trigger = useRef<HTMLElement>(null);
  const action = useRef<AbortController>();
  const [query, setQuery] = useState<Query>();
  const [page, setPage] = useState<ReceiptPage>();
  const [failed, setFailed] = useState(false);
  const [expanded, setExpanded] = useState('');
  const [confirmation, setConfirmation] = useState<Confirmation>();
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>();
  const attention = query?.filter === 'attention';
  const sameLogin = () => !!owner().Authorization && owner().Authorization === current().Authorization;

  function clearPage(error = false) {
    setPage(undefined);
    setBusy(false);
    setFailed(error);
    setExpanded('');
    setConfirmation(undefined);
    setFeedback(undefined);
  }

  function show(next?: Query) {
    if (action.current) return;
    clearPage();
    setQuery(next);
  }

  function failPage() {
    action.current?.abort();
    action.current = undefined;
    clearPage(true);
  }

  useEffect(() => {
    if (!active) return show();
    if (!query) return;
    const read = new AbortController();
    const invalidate = () => {
      read.abort();
      failPage();
    };
    const checkSession = () => { if (!sameLogin()) invalidate(); };
    const load = async () => {
      if (!sameLogin()) return invalidate();
      try {
        const records = await fetchReceipts(request, attention, query.cursors.at(-1) ?? null,
          AbortSignal.any([read.signal, AbortSignal.timeout(15_000)]), query.source === 'mobile');
        if (read.signal.aborted) return;
        if (!sameLogin()) return invalidate();
        setPage(records);
      } catch {
        if (!read.signal.aborted) invalidate();
      }
    };
    // Re-check on return from a suspended tab even if storage events were missed.
    window.addEventListener('storage', checkSession);
    window.addEventListener('pageshow', checkSession);
    window.addEventListener('focus', checkSession);
    document.addEventListener('visibilitychange', checkSession);
    clearPage();
    void load();
    return () => {
      read.abort();
      action.current?.abort();
      action.current = undefined;
      window.removeEventListener('storage', checkSession);
      window.removeEventListener('pageshow', checkSession);
      window.removeEventListener('focus', checkSession);
      document.removeEventListener('visibilitychange', checkSession);
    };
  }, [query, active, request, current, owner]);

  async function submit({ item, choice }: Confirmation) {
    if (action.current || !active || !page || !page.items.includes(item)) return;
    const original = item.receipt, id = original.deliveryId;
    const controller = new AbortController();
    action.current = controller;
    setBusy(true);
    try {
      if (!sameLogin()) return failPage();
      const receipt = await sendDecision(request, original, choice,
        AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]));
      if (controller.signal.aborted) return;
      if (!sameLogin()) return failPage();
      if (!receipt) {
        setPage(undefined);
        setFeedback({ id, text: '记录或投递条件已变化，请刷新后核对。', error: true });
      } else {
        setPage({ ...page, items: page.items.map(row => row === item ? { ...item, receipt } : row) });
        const text = choice.action === 'pause' ? '已暂停这条通知。' : choice.action === 'resume'
          ? '已恢复，系统将重新检查投递条件。' : '已结束核对，不再补投。';
        setFeedback({ id, text });
      }
    } catch {
      if (!controller.signal.aborted) {
        if (!sameLogin()) return failPage();
        setPage(undefined);
        setFeedback({ id, text: '操作结果不明，请先刷新核对，避免重复操作。', error: true });
      }
    } finally {
      if (action.current === controller) {
        action.current = undefined;
        setBusy(false);
        setConfirmation(undefined);
      }
    }
  }

  const first = (filter: Query['filter'], source = query?.source ?? 'standard') => show({ source, filter, cursors: [null] });
  const mobile = query?.source === 'mobile';
  const reply = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!feedback) return;
    const frame = requestAnimationFrame(() => {
      reply.current?.focus({ preventScroll: true });
      reply.current?.scrollIntoView({ block: 'nearest' });
    });
    return () => cancelAnimationFrame(frame);
  }, [feedback]);

  return <>
    <SettingRow ref={trigger} label="投递记录" id="setting-notifications-receipts"
      description="查看回执，暂停或核对单条通知。" onPress={() => first('all')} />
    <Dialog open={active && !!query} title="投递记录" description={mobile ? 'Android 手机推送 · 本机时间' : '邮件、站内、浏览器 · 本机时间'}
      className="settings-receipts" busy={busy} returnFocus={trigger} onOpenChange={open => { if (!open) show(); }}
      headerActions={<IconButton label="刷新投递记录" variant="quiet" disabled={busy || (!page && !failed && !feedback?.error)}
        onClick={() => first(query?.filter ?? 'all')}><RefreshCw size={17} /></IconButton>}
      footer={query && page && !failed && !feedback?.error && (query.cursors.length > 1 || page.nextBefore) && <>
        <Button disabled={busy || query.cursors.length < 2}
          onClick={() => show({ ...query, cursors: query.cursors.slice(0, -1) })}>上一页</Button>
        <Button disabled={busy || !page.nextBefore}
          onClick={() => show({ ...query, cursors: [...query.cursors, page.nextBefore] })}>下一页</Button>
      </>}>
      {query && <>
        <SegmentedControl label="通知渠道" options={sources} value={query.source} disabled={busy}
          onChange={source => { if (source !== query.source) first('all', source); }} />
        <SegmentedControl label="投递范围" options={filters} value={query.filter} disabled={busy}
          onChange={filter => { if (filter !== query.filter) first(filter); }} />
        {feedback?.error ? <div tabIndex={-1} ref={reply} className="receipt-decision">
          <InlineNotice tone="danger" title={feedback.text} />
          <Button onClick={() => first(query.filter)}>刷新核对</Button>
        </div> : failed ? <ErrorState title="无法读取投递记录" description="请检查登录和网络，重新读取最新记录。"
          onRetry={() => first(query.filter)} />
          : !page ? <LoadingState label="正在读取投递记录…" />
          : !page.items.length && attention && (page.nextBefore || query.cursors.length > 1)
            ? <EmptyState title="这页没有暂停或待核对的通知" description={page.nextBefore
              ? '还有更早的记录，可翻到下一页继续查看。' : '已到最后一页，可以返回上一页。'} />
          : !page.items.length ? <EmptyState title={attention ? '暂无暂停或待核对的通知' : '暂无投递记录'}
            description={attention ? '可切换到全部记录查看其他通知。' : mobile
              ? '针对 Android 设备发起的推送会在这里记录。' : '有新的邮件、站内或浏览器通知后，可在这里查看。'} />
          : <Accordion>{page.items.map(item => {
            const r = item.receipt, id = r.deliveryId, open = expanded === id;
            const Icon = icons[r.channel];
            const actions = decisions(r);
            const tone = r.actions.includes('review') || r.state === 'failed' || r.state === 'invalid' || r.browserObservations.some(o => o.errorAt)
              ? 'warning' : r.acceptedAt ? 'success' : 'neutral';
            return <AccordionItem key={id} open={open} icon={<Icon size={18} />}
              title={<bdi>{item.title || '未命名通知'}</bdi>}
              subtitle={<span className="receipt-summary"><span>{channels[r.channel]} · {receiptTime(r.createdAt)}</span>
                <StatusIndicator label={receiptLabel(r)} tone={tone} /></span>}
              onOpenChange={next => { if (!busy) setExpanded(next ? id : ''); }}>
              {open && <ReceiptDetails item={item}>
                <div ref={reply} tabIndex={-1} className="receipt-decision">
                  {feedback?.id === id && <InlineNotice title={feedback.text} />}
                  {actions.length > 0 && <div className="receipt-actions">{actions.map(choice =>
                    <Button key={choice.label} disabled={busy} onClick={() => setConfirmation({ item, choice })}>
                      {choice.label}
                    </Button>)}</div>}
                </div>
              </ReceiptDetails>}
            </AccordionItem>;
          })}</Accordion>}
      </>}
      {confirmation && page && !failed && !feedback?.error && <ConfirmDialog open={active} title={confirmation.choice.label}
        description={confirmation.choice.description} confirmLabel={confirmation.choice.confirmLabel} busy={busy}
        onOpenChange={open => { if (!open && !action.current) setConfirmation(undefined); }}
        onConfirm={() => void submit(confirmation)}>
        <p className="receipt-confirm"><bdi>{confirmation.item.title || '未命名通知'}</bdi></p>
        {confirmation.item.receipt.channel === 'push' && <>
          <p className="receipt-confirm">接收设备 · <bdi>{deviceName(confirmation.item)}</bdi></p>
          <p className="oui-help">只处理这条推送，不影响手机本地提醒或其他设备。</p>
        </>}
        <p className="oui-help">{channels[confirmation.item.receipt.channel]} · {receiptTime(confirmation.item.scheduledAt)}</p>
      </ConfirmDialog>}
    </Dialog>
  </>;
}
