import { formatAmounts, formatMoney, referenceCny, type UsageTotals } from '../utils/ai-pricing';
import '../styles/ai-cost-totals.css';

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
