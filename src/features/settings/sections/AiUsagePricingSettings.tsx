import { CatalogSelect } from '../SettingsPicker';
import {SettingsDetail} from '../SettingsDetail';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Badge, Button, Input, Select, SettingRow } from '../../../ui';
import { AI_PROVIDER_NAMES, isModelId } from '../../../utils/ai-selection';
import {
  DEFAULT_USD_TO_CNY, costStatusLabels, estimateGapLabels, featureLabels, formatAmounts, formatMoney, formatTokens, isUsageMonth,
  ratesFields, referenceCny, type AiUsageSummary, type ConnectionUsage, type Currency, type ModelPricing, type PricingMode,
  type PricingSettings, type Rates, type UsageEvent, type UsageTotals,
} from '../../../utils/ai-pricing';
import { useSettingsActive, useSettingsDirty, useSettingsRequest } from '../SettingsState';
import type { SettingsAuthHeaders } from '../types';
import '../../../styles/orbit-statistics.css';

const disclosure = 'Orbit 按调用时冻结的单价估算，不含服务商赠金、折扣或账户余额，请以官方账单为准。';
const labels: Record<keyof Rates, string> = {
  inputPer1m: '输入单价', outputPer1m: '输出单价', cacheReadPer1m: '缓存读单价',
  cacheWritePer1m: '缓存写单价', reasoningPer1m: '推理单价',
};
const modes = [
  { value: 'preset', label: '官方参考预设' }, { value: 'custom', label: '自定义单价' }, { value: 'free', label: '标记免费' },
];

interface LegacyUsage {
  source: string; model: string; provider: string; requests: number; cost_reports: number; cost_usd: number;
}
type UsageResponse = AiUsageSummary & { rows: LegacyUsage[] };
type PricingDraft = { connectionId: string; modelId: string; pricingMode: PricingMode; currency: Currency; rates: Record<keyof Rates, string> };
const blankRates = { inputPer1m: '', outputPer1m: '', cacheReadPer1m: '', cacheWritePer1m: '', reasoningPer1m: '' };

export function AiCostTotals({ totals, rate }: { totals: UsageTotals; rate: number }) {
  return <dl className="ai-cost-totals">
    {([['服务商回传费用', totals.providerReported, totals.providerReports],
       ['Orbit 预估成本', totals.estimated, totals.estimatedReports]] as const).map(([label, amount, count]) =>
      <div key={label}><dt>{label}</dt><dd><span>{formatAmounts(amount)}</span>
        {count !== undefined && <span>覆盖 {count} / {totals.requests} 次</span>}
        {amount.USD !== null && <span>折合参考 {formatMoney(referenceCny(amount, rate), 'CNY')}</span>}
      </dd></div>)}
    <div><dt>免费 / 未知</dt><dd>{totals.freeRequests} 次免费 · {totals.unknownCostRequests} 次未知</dd></div>
  </dl>;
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

function EventPrice({ event }: { event: UsageEvent }) {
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

export function AiUsagePricingSettings({ authHeaders }: { authHeaders: SettingsAuthHeaders }) {
  const request = useSettingsRequest(), active = useSettingsActive();
  const [month, setMonth] = useState('');
  const [usage, setUsage] = useState<UsageResponse>();
  const [pricing, setPricing] = useState<PricingSettings>();
  const [rateOpen, setRateOpen] = useState(false);
  const [rateDraft, setRate] = useState<string>();
  const rate = rateDraft ?? String(pricing?.usdToCnyRate ?? '');
  const [eventsOpen, setEventsOpen] = useState(false);
  const [events, setEvents] = useState<UsageEvent[]>();
  const [draft, setDraft] = useState<PricingDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [eventError, setEventError] = useState('');
  const [status, setStatus] = useState('');
  const opener = useRef<HTMLElement | null>(null);
  const initial = useRef<PricingDraft | null>(null);
  const editing = !!draft;
  const comparable = (value: PricingDraft | null) => value && JSON.stringify([value.connectionId, value.modelId.trim(), value.pricingMode, value.currency,
    ...ratesFields.map(k => value.rates[k].trim() && Number.isFinite(Number(value.rates[k])) ? Number(value.rates[k]) : value.rates[k].trim())]);
  const restoreFocus = useRef(false);
  const rateValue = Number(rate);
  const validRate = !!rate && Number.isFinite(rateValue) && rateValue >= .1 && rateValue <= 100;
  const rateDirty = !!pricing && (validRate ? rateValue !== pricing.usdToCnyRate : rate !== String(pricing.usdToCnyRate));
  useSettingsDirty('ai-pricing', (!!draft && comparable(draft) !== comparable(initial.current)) || rateDirty);
  useLayoutEffect(() => {
    if (editing) document.getElementById('ai-price-model')?.focus();
  }, [editing]);
  useEffect(() => {
    if (!editing && !busy && restoreFocus.current) {
      restoreFocus.current = false;
      opener.current?.focus();
    }
  }, [editing, busy]);

  const api = useCallback(async <T = unknown>(path: string, method = 'GET', body?: unknown, signal?: AbortSignal): Promise<T> => {
    const response = await request(path, { method, signal, headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || '暂时无法读取 AI 用量与定价');
    return data;
  }, [authHeaders, request]);

  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    setUsage(undefined);
    setError('');
    void api<UsageResponse>('/api/orbit/ai-usage' + (month ? '?month=' + month : ''), 'GET', undefined, controller.signal)
      .then(value => { if (!controller.signal.aborted) setUsage(value); })
      .catch(cause => { if (!controller.signal.aborted && cause.name !== 'AbortError') setError(cause.message); });
    return () => controller.abort();
  }, [active, api, month, retry]);

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    void api<PricingSettings>('/api/orbit/ai-pricing', 'GET', undefined, controller.signal)
      .then(value => {
        if (controller.signal.aborted) return;
        setPricing(value);
      }).catch(cause => { if (!controller.signal.aborted && cause.name !== 'AbortError') setError(cause.message); });
    const refreshUsageAndPricing = () => setRetry(current => current + 1);
    window.addEventListener('orbit:provider-update', refreshUsageAndPricing);
    return () => { controller.abort(); window.removeEventListener('orbit:provider-update', refreshUsageAndPricing); };
  }, [active, api, retry]);

  const selectedMonth = month || usage?.month;
  useEffect(() => {
    if (!active || !eventsOpen || !selectedMonth) return;
    const controller = new AbortController();
    setEvents(undefined); setEventError('');
    void api<{ events: UsageEvent[] }>(`/api/orbit/ai-usage/events?month=${selectedMonth}&limit=50`, 'GET', undefined, controller.signal)
      .then(value => { if (!controller.signal.aborted) setEvents(value.events); })
      .catch(cause => { if (!controller.signal.aborted && cause.name !== 'AbortError') setEventError(cause.message); });
    return () => controller.abort();
  }, [active, api, eventsOpen, selectedMonth, retry]);

  const referenceRate = validRate ? rateValue : pricing?.usdToCnyRate ?? usage?.exchangeRate ?? DEFAULT_USD_TO_CNY;

  const edit = (connectionId: string, modelId: string) => {
    if (!draft) opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const override = pricing?.overrides.find(item => item.connectionId === connectionId && item.modelId === modelId);
    const rates = { ...blankRates };
    for (const field of ratesFields) if (override?.[field] != null) rates[field] = String(override[field]);
    initial.current = { connectionId, modelId, pricingMode: override?.pricingMode ?? 'preset', currency: override?.currency ?? 'USD', rates };
    setDraft(initial.current);
    setStatus(''); setError('');
  };
  const close = () => { restoreFocus.current = true; setDraft(null); };
  const operation = async (action: () => Promise<void>) => {
    setBusy(true); setStatus(''); setError('');
    try { await action(); }
    catch (cause) { if ((cause as Error).name !== 'AbortError') setError((cause as Error).message); }
    finally { setBusy(false); }
  };
  const editRate = async () => {
    const result = await api<{ usdToCnyRate: number }>('/api/orbit/ai-pricing/rate', 'PUT', { usdToCnyRate: rateValue });
    setPricing(current => current && { ...current, usdToCnyRate: result.usdToCnyRate });
    setRate(undefined);
    setRateOpen(false);
    setStatus('参考汇率已保存。');
  };
  const savePrice = async (value: PricingDraft) => {
    const rates: Partial<Rates> = {};
    if (value.pricingMode === 'custom') for (const field of ratesFields) {
      rates[field] = value.rates[field].trim() ? Number(value.rates[field]) : null;
      if (rates[field] !== null && (!Number.isFinite(rates[field]) || rates[field]! < 0)) throw new Error('单价须为非负有限数字。');
    }
    if (value.pricingMode === 'custom' && (rates.inputPer1m == null || rates.outputPer1m == null)) {
      throw new Error('请填写输入和输出单价。');
    }
    const { pricing: saved } = await api<{ pricing: ModelPricing }>('/api/orbit/ai-pricing', 'PUT', { connectionId: value.connectionId, modelId: value.modelId.trim(),
      pricingMode: value.pricingMode, currency: value.currency, ...rates });
    setPricing(current => current && { ...current, overrides: [...current.overrides.filter(item =>
      item.connectionId !== saved.connectionId || item.modelId !== saved.modelId), saved] });
    close();
    setStatus('模型价格已保存，将用于后续调用。');
  };
  const resetPrice = async (value: PricingDraft) => {
    await api('/api/orbit/ai-pricing', 'DELETE', { connectionId: value.connectionId, modelId: value.modelId });
    setPricing(current => current && { ...current, overrides: current.overrides.filter(item =>
      item.connectionId !== value.connectionId || item.modelId !== value.modelId) });
    close();
    setStatus('已清除手动定价，将按适用的参考预设计算后续调用。');
  };
  const patchDraft = (patch: Partial<PricingDraft>) => setDraft(current => current && { ...current, ...patch });
  const hasOverride = pricing?.overrides.some(item => item.connectionId === draft?.connectionId && item.modelId === draft?.modelId);

  return <>
    <SettingsDetail label="用量统计" value={usage?.summary ? `${usage.summary.requests} 次调用` : usage ? selectedMonth : error ? '读取失败' : '读取中…'}>
    <div className="settings-ai-ledger">
    <p className="oui-help">{disclosure}</p>
    <div className="settings-ai-toolbar">
      <label>用量月份<Input aria-label="用量月份" type="month" value={selectedMonth ?? ''}
        onChange={event => { const value = event.target.value; if (!value || isUsageMonth(value)) setMonth(value); }}/></label>

    </div>
    {!usage && !error && <p role="status">正在读取 AI 用量…</p>}

    {usage?.summary && <>
      <AiCostTotals totals={usage.summary} rate={referenceRate}/>
      {usage.summary.requests === 0 ? <p className="oui-help">该月暂无 AI 调用。</p> :
        <p className="oui-help">{usage.summary.requests} 次调用 · {usage.summary.missingTokenRequests} 次缺少 Token · {usage.summary.unpricedRequests} 次未定价</p>}
      {usage.legacyReportedOnly?.USD != null && <p className="oui-help">总览含旧版服务商回传 {formatMoney(usage.legacyReportedOnly.USD, 'USD')}，旧账未记录连接级费用归属。</p>}
    </>}
    {usage && !usage.summary && usage.rows?.map(row => <article className="settings-usage-card" key={JSON.stringify([row.source, row.provider, row.model])}>
      <p>{featureLabels[row.source] ?? row.source} · {row.model} · {row.requests} 次</p>
      <p>服务商回传 {row.cost_reports ? '$' + row.cost_usd.toFixed(6) : '未知'}</p>
    </article>)}
    </div></SettingsDetail>
    <SettingsDetail label="价格与汇率" value={editing || rateDirty ? '编辑中' : 'USD / CNY'}>
    <div className="settings-ai-ledger">
      {!rateOpen ? <SettingRow label="参考汇率" description="1 USD 折合人民币" value={pricing ? String(pricing.usdToCnyRate) : '读取中…'}
        disabled={!pricing || busy} onPress={() => setRateOpen(true)}/> :
      <form className="settings-ai-rate" onSubmit={event => { event.preventDefault(); if (validRate && rateDirty && !busy && pricing) void operation(editRate); }}>
        <label>1 USD 折合 CNY<Input aria-label="USD 兑 CNY 参考汇率" type="number" min=".1" max="100" step="any"
          disabled={!pricing || busy} value={rate} onChange={event => setRate(event.target.value === String(pricing?.usdToCnyRate) ? undefined : event.target.value)}/></label>
        <div className="settings-actions">
          <Button type="button" variant="quiet" disabled={busy} onClick={() => {setRate(undefined); setRateOpen(false);}}>取消</Button>
          <Button type="submit" variant="primary" loading={busy} disabled={!pricing || !validRate || !rateDirty}>保存汇率</Button>
        </div>
      </form>}
      <SettingRow label="配置模型价格" disabled={busy || !!draft || !pricing?.connections.length} onPress={() => {
        const connection = pricing?.connections.find(item => item.connected) ?? pricing?.connections[0];
        if (connection) edit(connection.id, connection.defaultModel);
      }}/>
    {draft && <form className="settings-ai-price-form" aria-label="模型定价" onSubmit={event => { event.preventDefault(); void operation(() => savePrice(draft)); }}>
      <div className="settings-control-pair">
        <CatalogSelect showLabel label="定价连接" value={draft.connectionId} disabled={busy} options={(pricing?.connections ?? []).map(item => ({
            value: item.id, label: item.name + ' · ' + AI_PROVIDER_NAMES[item.providerType],
          }))} onValueChange={connectionId => {
            if (connectionId && connectionId !== draft.connectionId) edit(connectionId, pricing?.connections.find(item => item.id === connectionId)?.defaultModel ?? '');
          }}/>
        <label>模型 ID<Input id="ai-price-model" value={draft.modelId} onChange={event => patchDraft({ modelId: event.target.value })} required maxLength={200} disabled={busy}/></label>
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
      {error && <p className="oui-help" role="alert">{error}</p>}
      <div className="settings-actions">
        <Button type="submit" variant="primary" loading={busy} disabled={!isModelId(draft.modelId.trim())}>保存价格</Button>
        {hasOverride && <Button type="button" variant="quiet" disabled={busy} onClick={() => void operation(() => resetPrice(draft))}>恢复默认定价</Button>}
        <Button type="button" variant="quiet" disabled={busy} onClick={close}>取消</Button>
      </div>
    </form>}
    {usage?.byConnectionModel?.map(row => <ConnectionRow key={JSON.stringify([row.connectionId, row.providerType, row.modelId])} row={row}
      canEdit={!busy && !editing && !!pricing} onEdit={() => { if (row.connectionId) edit(row.connectionId, row.modelId); }}/>)}
    </div></SettingsDetail>
    {usage?.summary && <SettingsDetail label="最近请求记录" value={selectedMonth} expanded={eventsOpen} onExpandedChange={setEventsOpen}>
      <div className="settings-ai-events">
      <p className="oui-help">明细保留最近 180 天，月汇总长期保留。</p>
      {eventsOpen && !events && !eventError && <p role="status">正在读取请求明细…</p>}
      {eventError && <p role="alert">{eventError} <Button variant="quiet" onClick={() => setRetry(n => n + 1)}>重试读取</Button></p>}
      {eventsOpen && events?.length === 0 && <p className="oui-help">该月暂无保留的请求明细。</p>}
      {events?.map(event => <article className="settings-ai-usage-row" key={event.id}>
        <div className="settings-ai-heading"><h4>{event.connectionName} · {event.modelId}</h4>
          <Badge>{costStatusLabels[event.costStatus]}</Badge></div>
        <p className="oui-help"><time dateTime={event.createdAt}>{new Date(event.createdAt).toLocaleString('zh-CN')}</time>
          {' · '}{featureLabels[event.feature] ?? event.feature}{' · '}{({ ok: '已完成', partial: '部分', error: '失败' })[event.status]}</p>
        <Tokens row={event}/>
        <p>回传 {event.providerReportedCurrency ? formatMoney(event.providerReportedCost, event.providerReportedCurrency) : '未知'}
          {' · '}预估 {event.estimatedCurrency ? formatMoney(event.estimatedCost, event.estimatedCurrency) : '未知'}
          {event.pricingSnapshot.gap && '（' + estimateGapLabels[event.pricingSnapshot.gap] + '）'}</p>
        <EventPrice event={event}/>
      </article>)}
      </div></SettingsDetail>}
    {status && <p className="oui-help" role="status">{status}</p>}
    {error && !draft && <p role="alert" className="settings-card-body">{error} <Button variant="quiet" onClick={() => setRetry(n => n + 1)}>重试读取</Button></p>}
  </>;
}

function ConnectionRow({ row, canEdit, onEdit }: { row: ConnectionUsage; canEdit: boolean; onEdit: () => void }) {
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
