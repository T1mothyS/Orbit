import { maxInAppBatch, type InAppEvent, type InAppObservation } from '../utils/in-app-observation';

export type ReportCard = (id: string, messageId: string, event: InAppEvent) => void;

// One reporter per signed-in panel. Coalesce a page of cards into a single
// transaction and recheck the session before submitting any later batch.
export function inAppReporter(headers: () => Record<string, string> | null): ReportCard {
  const pending = new Map<string, InAppObservation>();

  async function send(observations: InAppObservation[], attempt = 0) {
    const current = headers();
    if (!current) return;
    try {
      const response = await fetch('/api/notifications/in-app', {
        method: 'POST', keepalive: true,
        headers: { ...current, 'Content-Type': 'application/json' },
        body: JSON.stringify({ observations }),
      });
      if (response.status < 500 && response.status !== 429) return;
    } catch { /* Keep only these already measured events for a bounded retry. */ }
    if (attempt < 2) globalThis.setTimeout(() => void send(observations, attempt + 1), attempt ? 5000 : 1000);
  }

  function flush() {
    const batch = [...pending.values()];
    pending.clear();
    for (let start = 0; start < batch.length; start += maxInAppBatch) {
      void send(batch.slice(start, start + maxInAppBatch));
    }
  }

  return (id, messageId, event) => {
    if (!pending.size) queueMicrotask(flush);
    const key = JSON.stringify([id, messageId]);
    const entry: InAppObservation = pending.get(key) ?? { id, messageId, events: [] };
    if (!entry.events.includes(event)) entry.events.push(event);
    pending.set(key, entry);
  };
}
