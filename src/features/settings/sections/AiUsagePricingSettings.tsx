import { CatalogSelect } from '../SettingsPicker';
import {SettingsDetail} from '../SettingsDetail';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Badge, Button, ConfirmDialog, Input, Select, SettingRow } from '../../../ui';
import { AI_PROVIDER_NAMES, isModelId } from '../../../utils/ai-selection';
import {
  DEFAULT_USD_TO_CNY, emptyRates, costStatusLabels, estimateGapLabels, featureLabels, formatAmounts, formatMoney, formatTokens, isUsageMonth,
  ratesFields, type Currency, type PricingMode,
  type Rates, type UsageTotals,
} from '../../../utils/ai-pricing';
import { useSettingsActive, useSettingsDirty, useSettingsRequest } from '../SettingsState';
import type { SettingsAuthHeaders } from '../types';
import { parseScheduleDate } from '../../../utils/schedule-time';
import { usePricingSettings } from './usePricingSettings';
import type { PricingChange } from '../../../services/pricing-settings';
import { validExchangeRate } from '../../../services/usage-summary';
import { useSnapshotRead } from '../../../hooks/useSnapshotRead';
import { readSettingsUsage, readUsageEvents, type UsageEventView, type UsageConnection } from '../../../services/settings-usage';
import { AiCostTotals } from '../../../components/AiCostTotals';

const disclosure = 'Orbit 按调用时冻结的单价估算，不含服务商赠金、折扣或账户余额，请以官方账单为准。';
const labels: Record<keyof Rates, string> = {
  inputPer1m: '输入单价', outputPer1m: '输出单价', cacheReadPer1m: '缓存读单价',
  cacheWritePer1m: '缓存写单价', reasoningPer1m: '推理单价',
};
const modes = [
  { value: 'preset', label: '官方参考预设' }, { value: 'custom', label: '自定义单价' }, { value: 'free', label: '标记免费' },
];

type PricingDraft = { connectionId: string; modelId: string; pricingMode: PricingMode; currency: Currency; rates: Record<keyof Rates, string> };
const blankRates = { inputPer1m: '', outputPer1m: '', cacheReadPer1m: '', cacheWritePer1m: '', reasoningPer1m: '' };

function comparable(value: PricingDraft | null) {
  if (!value) return null;
  const prices = value.pricingMode === 'custom' ? ratesFields.map(field => {
    const raw = value.rates[field].trim();
    return raw && Number.isFinite(Number(raw)) ? Number(raw) : raw;
  }) : [];
  return JSON.stringify([value.connectionId, value.modelId.trim(), value.pricingMode, value.currency, ...prices]);
}

function legacyCost(amount: number | null | undefined) {
  if (amount == null) return '未知';
  return amount > 0 && amount < 0.000001 ? formatMoney(amount, 'USD') : '$' + amount.toFixed(6);
}

function Tokens({ row }: { row: Pick<UsageTotals, 'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'cacheWriteTokens' | 'reasoningTokens'> }) {
  return <dl className="ai-token-details">
    <div><dt>输入</dt><dd>{formatTokens(row.inputTokens)}</dd></div>
    <div><dt>输出</dt><dd>{formatTokens(row.outputTokens)}</dd></div>
    <div><dt>缓存读</dt><dd>{formatTokens(row.cacheReadTokens)}</dd></div>
    <div><dt>缓存写</dt><dd>{formatTokens(row.cacheWriteTokens)}</dd></div>
    <div><dt>推理</dt><dd>{formatTokens(row.reasoningTokens)}</dd></div>
  </dl>;
}

function EventPrice({ event }: { event: UsageEventView }) {
  const snapshot = event.pricingSnapshot;
  return <details className="ai-event-snapshot">
    <summary>调用时的价格快照</summary>
    <p>{modes.find(mode => mode.value === snapshot.mode)?.label ?? '未定价'}
      {snapshot.asOf && ' · ' + snapshot.asOf}{snapshot.updatedAt && ' · ' + snapshot.updatedAt.slice(0, 10)}
      {snapshot.reference && ' · ' + snapshot.reference}</p>
    {snapshot.currency && <dl className="ai-token-details">{ratesFields.map(field =>
      <div key={field}><dt>{labels[field]} / 百万</dt><dd>{snapshot[field] === null ? '未设' : formatMoney(snapshot[field], snapshot.currency!)}</dd></div>)}</dl>}
    <p>缓存{snapshot.inputRule === 'cache_separate' ? '单独计入输入' : '已包含在输入内'}，推理{snapshot.reasoningRule === 'separate_price' ? '单独计价' : '按输出单价计价'}。</p>
  </details>;
}

export function AiUsagePricingSettings(_props: { authHeaders: SettingsAuthHeaders }) {
  const request = useSettingsRequest(), active = useSettingsActive();
  const [month, setMonth] = useState('');
  const [retry, setRetry] = useState(0);
  const [rateOpen, setRateOpen] = useState(false);
  const [rateDraft, setRate] = useState<string>();
  const [eventsOpen, setEventsOpen] = useState(false);
  const [draft, setDraft] = useState<PricingDraft | null>(null);
  const [status, setStatus] = useState('');
  const opener = useRef<HTMLElement | null>(null);
  const initial = useRef<PricingDraft | null>(null);
  const editing = !!draft;
  const restoreFocus = useRef(false);
  const focusRate = useRef(false);
  const checkButton = useRef<HTMLButtonElement>(null);
  const checkingFromToggle = useRef(false);
  const saveError = useRef<HTMLParagraphElement>(null);
  const close = useCallback(() => { restoreFocus.current = true; setDraft(null); }, []);
  const confirm = useCallback((change: PricingChange, checked: boolean) => {
    if (change.kind === 'rate') {
      setRate(undefined);
      setRateOpen(false);
      focusRate.current = true;
      setStatus(checked ? '已核对参考汇率。' : '参考汇率已保存。');
    } else {
      close();
      const reset = change.kind === 'reset';
      setStatus(checked ? (reset ? '已核对，当前未设置手动定价。' : '已核对当前模型价格。')
        : reset ? '已清除手动定价，将按适用的参考预设计算后续调用。' : '模型价格已保存，将用于后续调用。');
    }
  }, [close]);
  const { pricing, ready: loaded, priceRead, reloadPrice, save, phase, error, setError } = usePricingSettings(retry, confirm);
  const ready = loaded && !!pricing;
  const checking = phase === 'checking', busy = phase !== 'idle';
  const rate = rateDraft ?? String(pricing?.usdToCnyRate ?? '');
  const rateValue = Number(rate);
  const validRate = !!rate && validExchangeRate(rateValue);
  const rateDirty = !!pricing && (validRate ? rateValue !== pricing.usdToCnyRate : rate !== String(pricing.usdToCnyRate));
  const priceDirty = !!draft && comparable(draft) !== comparable(initial.current);
  useSettingsDirty('ai-pricing', busy || priceDirty || rateDirty);
  const modelInput = useRef<HTMLInputElement>(null);
  const [nextId, setNextId] = useState('');
  const switching = ready && !busy && priceDirty && pricing.connections.find(item => item.id === nextId);
  useEffect(() => { setNextId(''); }, [ready, busy, pricing, draft]);
  useLayoutEffect(() => {
    if (editing) modelInput.current?.focus();
  }, [editing]);
  useLayoutEffect(() => {
    if (!active || document.activeElement !== document.body) return;
    if (checking && !priceRead.loading) checkButton.current?.focus();
    else if (error) saveError.current?.focus();
  }, [active, checking, priceRead.loading, error]);
  useEffect(() => {
    // A slow response must not pull focus back from a different field.
    const returning = active && (document.activeElement === document.body ||
      checkingFromToggle.current && document.activeElement?.id === 'price-toggle');
    if (!busy || !active || priceRead.error) checkingFromToggle.current = false;
    if (!busy && focusRate.current) {
      focusRate.current = false;
      if (returning) document.getElementById('pricing-rate')?.focus();
    }
    if (!editing && !busy && restoreFocus.current) {
      restoreFocus.current = false;
      if (!returning) return;
      opener.current?.focus();
      if (!opener.current?.matches(':focus')) document.getElementById('price-toggle')?.focus();
    }
  }, [active, editing, busy, priceRead.error]);

  // A provider update reloads both views. A monthly or event retry is local to its section.
  const readMonth = useCallback(async (signal: AbortSignal) =>
    active ? readSettingsUsage(request, month || undefined, signal) : undefined, [active, request, month, retry]);
  const monthly = useSnapshotRead(readMonth);
  const usage = monthly.data;
  const selectedMonth = month || usage?.month;
  const eventsMonth = active && eventsOpen && usage?.summary ? usage.month : undefined;
  const readEvents = useCallback(async (signal: AbortSignal) =>
    eventsMonth ? readUsageEvents(request, eventsMonth, signal) : undefined, [eventsMonth, request, retry]);
  const details = useSnapshotRead(readEvents);
  const events = details.data;

  useEffect(() => {
    if (!active) return;
    const refreshUsageAndPricing = () => setRetry(current => current + 1);
    window.addEventListener('orbit:provider-update', refreshUsageAndPricing);
    return () => window.removeEventListener('orbit:provider-update', refreshUsageAndPricing);
  }, [active]);

  const missingTarget = ready && draft && !pricing.connections.some(item => item.id === draft.connectionId);
  const canSubmitPrice = ready && !busy && !missingTarget && !!draft && isModelId(draft.modelId.trim());
  const referenceRate = validRate && (rateDraft !== undefined || ready) ? rateValue
    : (ready ? pricing.usdToCnyRate : undefined) ?? usage?.exchangeRate ?? DEFAULT_USD_TO_CNY;

  const edit = (connectionId: string, modelId: string) => {
    if (!draft) opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const override = pricing?.overrides.find(item => item.connectionId === connectionId && item.modelId === modelId);
    const rates = { ...blankRates };
    for (const field of ratesFields) if (override?.[field] != null) rates[field] = String(override[field]);
    initial.current = { connectionId, modelId, pricingMode: override?.pricingMode ?? 'preset', currency: override?.currency ?? 'USD', rates };
    setDraft(initial.current);
    setStatus(''); setError('');
  };
  const submit = (change: PricingChange) => {
    setStatus('');
    void save(change);
  };
  const savePrice = (value: PricingDraft) => {
    const rates = { ...emptyRates };
    if (value.pricingMode === 'custom') for (const field of ratesFields) {
      rates[field] = value.rates[field].trim() ? Number(value.rates[field]) : null;
      if (rates[field] !== null && (!Number.isFinite(rates[field]) || rates[field]! < 0)) return setError('单价须为非负有限数字。');
    }
    if (value.pricingMode === 'custom' && (rates.inputPer1m == null || rates.outputPer1m == null)) {
      return setError('请填写输入和输出单价。');
    }
    submit({ kind: 'model', pricing: { connectionId: value.connectionId, modelId: value.modelId.trim(),
      pricingMode: value.pricingMode, currency: value.currency, ...rates } });
  };
  const patchDraft = (patch: Partial<PricingDraft>) => setDraft(current => current && { ...current, ...patch });
  const hasOverride = pricing?.overrides.some(item => item.connectionId === draft?.connectionId && item.modelId === draft?.modelId);

  return <>
    {switching && <ConfirmDialog open title="切换定价连接？" className="oui-discard"
      description="切换会丢弃当前模型未保存的价格设置。汇率草稿会保留。"
      confirmLabel="放弃修改并切换" cancelLabel="继续编辑" returnFocus={modelInput}
      onOpenChange={open => { if (!open) setNextId(''); }}
      onConfirm={() => { setNextId(''); edit(switching.id, switching.defaultModel); }}>
      <p className="oui-help">将切换到「<bdi>{switching.name}</bdi>」。</p>
    </ConfirmDialog>}
    <SettingsDetail triggerId="usage-summary-toggle" label="用量统计" value={usage?.summary ? `${usage.summary.requests} 次调用` : usage ? selectedMonth || '旧版汇总' : monthly.error ? '读取失败' : '读取中…'}>
    <div className="settings-ai-ledger">
    <p className="oui-help">{disclosure}</p>
    <div className="settings-ai-toolbar">
      <label>用量月份<Input aria-label="用量月份" type="month" value={selectedMonth ?? ''}
        onChange={event => { const value = event.target.value; if (!value || isUsageMonth(value)) setMonth(value); }}/></label>

    </div>
    {monthly.error && <p className="settings-error-text" role="alert">{monthly.error}{' '}
      <Button variant="quiet" onClick={() => {
        document.getElementById('usage-summary-toggle')?.focus();
        void monthly.load();
      }}>重试读取</Button></p>}
    {!usage && !monthly.error && <p role="status">正在读取 AI 用量…</p>}

    {usage?.summary && <>
      <AiCostTotals totals={usage.summary} rate={referenceRate}/>
      {usage.summary.requests === 0 ? <p className="oui-help">该月暂无 AI 调用。</p> :
        <p className="oui-help">{usage.summary.requests} 次调用 · {usage.summary.missingTokenRequests} 次缺少 Token · {usage.summary.unpricedRequests} 次未定价</p>}
      {usage.legacyReportedOnly?.USD != null && <p className="oui-help">总览含旧版服务商回传 {formatMoney(usage.legacyReportedOnly.USD, 'USD')}，旧账未记录连接级费用归属。</p>}
    </>}
    {usage?.rows?.length === 0 && <p className="oui-help">该月暂无 AI 调用。</p>}
    {usage?.rows?.map(row => <article className="settings-usage-card" key={JSON.stringify([row.source, row.provider, row.model])}>
      <p>{Object.hasOwn(featureLabels, row.source) ? featureLabels[row.source] : row.source} · {row.model} · {row.requests} 次</p>
      <p>服务商回传 {legacyCost(row.cost_reports ? row.cost_usd : null)}</p>
    </article>)}
    </div></SettingsDetail>
    <SettingsDetail triggerId="price-toggle" label="价格与汇率"
      value={checking ? '待核对' : priceRead.error ? '读取失败' : editing || rateDirty ? '编辑中' : 'USD / CNY'}>
    <div className="settings-ai-ledger">
      {priceRead.loading && <p role="status">正在读取价格与汇率…</p>}
      {checking && !priceRead.loading && <p className="settings-error-text settings-actions" role="alert">
        <span>{priceRead.error || '保存结果待核对。'}</span>
        <Button ref={checkButton} variant="quiet" onClick={() => {
          checkingFromToggle.current = true;
          document.getElementById('price-toggle')?.focus();
          void reloadPrice();
        }}>核对定价结果</Button></p>}
      {!checking && priceRead.error && <p className="settings-error-text" role="alert">{priceRead.error}
        {priceRead.at && <>上次读取于{priceRead.at.toLocaleString('zh-CN', { hour12: false })}。刷新后再保存。</>}{' '}
        <Button variant="quiet" onClick={() => {
          document.getElementById('price-toggle')?.focus();
          void reloadPrice();
        }}>重试价格与汇率</Button></p>}
      {error && <p ref={saveError} tabIndex={-1} className="settings-error-text" role="alert">{error}</p>}
      {status && <p className="oui-help" role="status">{status}</p>}
      {!rateOpen ? <SettingRow id="pricing-rate" label="参考汇率" description="1 USD 折合人民币" value={pricing ? String(pricing.usdToCnyRate) : priceRead.error ? '读取失败' : '读取中…'}
        disabled={!ready || busy} onPress={() => setRateOpen(true)}/> :
      <form className="settings-ai-rate" onSubmit={event => { event.preventDefault(); if (validRate && rateDirty && !busy && ready) submit({ kind: 'rate', usdToCnyRate: rateValue }); }}>
        <label>1 USD 折合 CNY<Input aria-label="USD 兑 CNY 参考汇率" type="number" min=".1" max="100" step="any"
          disabled={!pricing || busy} value={rate} onChange={event => setRate(event.target.value === String(pricing?.usdToCnyRate) ? undefined : event.target.value)}/></label>
        <div className="settings-actions">
          <Button type="button" variant="quiet" disabled={busy} onClick={() => { setRate(undefined); setRateOpen(false); setError(''); }}>取消</Button>
          <Button type="submit" variant="primary" loading={phase === 'writing'} disabled={busy || !ready || !validRate || !rateDirty}>保存汇率</Button>
        </div>
      </form>}
      <SettingRow label="配置模型价格" disabled={busy || !!draft || !ready || !pricing.connections.length} onPress={() => {
        const connection = pricing?.connections.find(item => item.connected) ?? pricing?.connections[0];
        if (connection) edit(connection.id, connection.defaultModel);
      }}/>
    {draft && <form className="settings-ai-price-form" aria-label="模型定价" onSubmit={event => { event.preventDefault(); if (canSubmitPrice) savePrice(draft); }}>
      <div className="settings-control-pair">
        <CatalogSelect showLabel label="定价连接" value={draft.connectionId} disabled={!ready || busy} options={(pricing?.connections ?? []).map(item => ({
            value: item.id, label: item.name + ' · ' + AI_PROVIDER_NAMES[item.providerType],
          }))} onValueChange={connectionId => {
            if (!ready || busy || connectionId === draft.connectionId) return;
            const target = pricing.connections.find(item => item.id === connectionId);
            if (!target) return;
            if (priceDirty) setNextId(target.id);
            else edit(target.id, target.defaultModel);
          }}/>
        <label>模型 ID<Input ref={modelInput} id="ai-price-model" placeholder="请输入模型 ID" value={draft.modelId} onChange={event => patchDraft({ modelId: event.target.value })} required maxLength={200} disabled={busy}/></label>
        <label>定价方式
          <Select label="定价方式" value={draft.pricingMode} options={modes} disabled={busy}
            onValueChange={value => { if (value === 'preset' || value === 'custom' || value === 'free') patchDraft({ pricingMode: value }); }}/>
        </label>
        {draft.pricingMode !== 'preset' && <label>定价币种
          <Select label="定价币种" value={draft.currency}
            disabled={busy} options={[{ value: 'USD', label: 'USD 美元' }, { value: 'CNY', label: 'CNY 人民币' }]}
            onValueChange={value => { if (value === 'USD' || value === 'CNY') patchDraft({ currency: value }); }}/>
        </label>}
      </div>
      {draft.pricingMode === 'preset' && <p className="oui-help">参考目录核对于 {pricing?.catalog.asOf}。只为精确匹配的官方连接和模型估算。</p>}
      {draft.pricingMode === 'custom' && <fieldset>
        <legend>{draft.currency} / 百万 Token</legend>
        <div className="settings-control-pair">{ratesFields.map(field =>
          <label key={field}>{labels[field]}{field === 'inputPer1m' || field === 'outputPer1m' ? '' : '（可选）'}
            <Input aria-label={labels[field]} type="number" min="0" step="any" disabled={busy}
              required={field === 'inputPer1m' || field === 'outputPer1m'} value={draft.rates[field]}
              onChange={event => patchDraft({ rates: { ...draft.rates, [field]: event.target.value } })}/>
          </label>)}</div>
      </fieldset>}
      {missingTarget && <p className="settings-error-text" role="alert">原定价连接已不在列表中。请核对草稿，取消后重新选择连接。</p>}
      <div className="settings-actions">
        <Button type="submit" variant="primary" loading={phase === 'writing'} disabled={!canSubmitPrice}>保存价格</Button>
        {hasOverride && <Button type="button" variant="quiet" disabled={!ready || !!missingTarget || busy} onClick={() =>
          submit({ kind: 'reset', connectionId: draft.connectionId, modelId: draft.modelId })}>恢复默认定价</Button>}
        <Button type="button" variant="quiet" disabled={busy} onClick={() => { setError(''); close(); }}>取消</Button>
      </div>
    </form>}
    {usage?.byConnectionModel?.map(row => <ConnectionRow key={JSON.stringify([row.connectionId, row.providerType, row.modelId])} row={row}
      canEdit={!busy && !editing && ready && pricing.connections.some(item => item.id === row.connectionId)} onEdit={() => { if (row.connectionId) edit(row.connectionId, row.modelId); }}/>)}
    </div></SettingsDetail>
    {usage?.summary && <SettingsDetail triggerId="usage-events-toggle" label="最近请求记录" value={selectedMonth} expanded={eventsOpen} onExpandedChange={setEventsOpen}>
      <div className="settings-ai-events">
      <p className="oui-help">按调用时的账号月份归档，时间按本机显示。明细保留最近 180 天，月汇总长期保留。</p>
      {eventsOpen && !events && !details.error && <p role="status">正在读取请求明细…</p>}
      {eventsOpen && details.error && <p className="settings-error-text" role="alert">{details.error}{' '}
        <Button variant="quiet" onClick={() => {
          document.getElementById('usage-events-toggle')?.focus();
          void details.load();
        }}>重试读取</Button></p>}
      {eventsOpen && events?.length === 0 && <p className="oui-help">该月暂无保留的请求明细。</p>}
      {events?.map(event => <article className="settings-ai-usage-row" key={event.id}>
        <div className="settings-ai-heading"><h4>{event.connectionName} · {event.modelId}</h4>
          <Badge>{costStatusLabels[event.costStatus]}</Badge></div>
        <p className="oui-help"><time dateTime={event.createdAt}>{parseScheduleDate(event.createdAt).toLocaleString('zh-CN')}</time>
          {' · '}{Object.hasOwn(featureLabels, event.feature) ? featureLabels[event.feature] : event.feature}{' · '}{({ ok: '已完成', partial: '部分', error: '失败' })[event.status]}</p>
        <Tokens row={event}/>
        <p>回传 {event.providerReportedCurrency ? formatMoney(event.providerReportedCost, event.providerReportedCurrency) : '未知'}
          {' · '}预估 {event.estimatedCurrency ? formatMoney(event.estimatedCost, event.estimatedCurrency) : '未知'}
          {event.pricingSnapshot.gap && '（' + estimateGapLabels[event.pricingSnapshot.gap] + '）'}</p>
        <EventPrice event={event}/>
      </article>)}
      </div></SettingsDetail>}
  </>;
}

function ConnectionRow({ row, canEdit, onEdit }: { row: UsageConnection; canEdit: boolean; onEdit: () => void }) {
  const hasBadges = row.freeRequests || row.unknownCostRequests || row.unpricedRequests || row.missingTokenRequests;
  return <article className="settings-ai-usage-row" aria-label={row.connectionName + ' ' + row.modelId}>
    <div className="settings-ai-heading"><h4>{row.connectionName}</h4>
      {row.deleted && <Badge>已删除</Badge>}
      {row.connectionId && !row.deleted && <Button variant="quiet" size="small" disabled={!canEdit} onClick={onEdit}>配置价格</Button>}</div>
    <p className="oui-help">{row.modelId} · {row.requests} 次调用</p>
    <Tokens row={row}/>
    <p>回传 {formatAmounts(row.providerReported)} · 预估 {formatAmounts(row.estimated)}</p>
    {!!hasBadges && <div className="settings-ai-badges">
      {!!row.freeRequests && <Badge tone="success">免费 {row.freeRequests} 次</Badge>}
      {!!row.unknownCostRequests && <Badge>未知 {row.unknownCostRequests} 次</Badge>}
      {!!row.unpricedRequests && <Badge>未定价 {row.unpricedRequests} 次</Badge>}
      {!!row.missingTokenRequests && <Badge>缺 Token {row.missingTokenRequests} 次</Badge>}
    </div>}
  </article>;
}
