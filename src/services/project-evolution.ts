import { hasFinalJsonStatus, requestJson, type JsonFetcher } from './json-client';
import { validateEvolution } from '../utils/evolution-contract';

export async function readEvolution(fetcher: JsonFetcher, signal: AbortSignal) {
  const { data, status } = await requestJson('/api/project-evolution', {
    fetcher, signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    fallback: '成长记录暂时无法加载，请重试。',
  });
  if (!hasFinalJsonStatus(data, status)) throw new Error('成长记录不完整，请重新加载。');
  try {
    validateEvolution(data);
  } catch {
    throw new Error('成长记录格式无效，请重试。');
  }
  // The chart endpoints and the first recorded date use milestone order.
  // Facts are keyed by ID and can arrive in a different order.
  const facts = new Map(data.facts.map(fact => [fact.id, fact]));
  return { ...data, facts: data.milestones.map(m => facts.get(m.id)!) };
}
