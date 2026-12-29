import { useEffect, useRef, useState } from 'react';
import { usePageRequest } from '../../hooks/usePageRequest';
import { rankHome, readHome, type HomeRules } from '../../services/home';
import type { HomeRecommendation } from '../../utils/home';
import { latestReport, type CardItem } from './home-cards';

type Snapshot = { rules: HomeRules; at: Date };
const homeSnapshots = new Map<string, Snapshot>();
const homeTimezoneKey = (userId: string) => 'orbit:home-timezone:' + userId;

function initialHomeTimezone(userId: string | undefined) {
  if (userId) {
    const stored = homeSnapshots.get(userId)?.rules.timezone;
    if (stored) return stored;
    try {
      const timezone = window.sessionStorage.getItem(homeTimezoneKey(userId));
      if (timezone) return new Intl.DateTimeFormat('zh-CN', { timeZone: timezone }).resolvedOptions().timeZone;
    } catch { /* Storage can be unavailable or contain an invalid timezone. */ }
  }
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai';
}

type Read = 'manual' | 'retry' | 'display';

// Rules and recommendations must describe the same read. The report is independent.
export function useHomeCards(userId: string | undefined) {
  const request = usePageRequest();
  const [initialTimezone] = useState(() => initialHomeTimezone(userId));
  const [current, setCurrent] = useState(() => userId ? homeSnapshots.get(userId) : undefined);
  const [recommendation, setRecommendation] = useState<HomeRecommendation>();
  const [loading, setLoading] = useState(true);
  const [slow, setSlow] = useState(false);
  const [ranking, setRanking] = useState(false);
  const [error, setError] = useState(false);
  const [daily, setDaily] = useState<CardItem>();
  const [dailyError, setDailyError] = useState(false);
  const load = useRef<(target: 'manual' | 'retry' | 'report') => void>(() => {});

  useEffect(() => {
    let main: AbortController | undefined;
    let report: AbortController | undefined;
    let retryRules = false;
    let retryReport = false;

    async function readReport() {
      if (!userId) return;
      retryReport = false;
      report?.abort();
      report = new AbortController();
      const { signal } = report;
      setDailyError(false);
      try {
        const item = await latestReport(userId, request, signal);
        if (!signal.aborted) setDaily(item);
      } catch {
        if (signal.aborted) return;
        retryReport = true;
        setDaily(undefined);
        setDailyError(true);
      }
    }

    async function read(mode: Read) {
      main?.abort();
      main = new AbortController();
      const { signal } = main;
      retryRules = false;
      setLoading(true);
      setSlow(false);
      setRanking(false);
      const notice = window.setTimeout(() => { if (!signal.aborted) setSlow(true); }, 15_000);
      let rules: HomeRules;
      try {
        rules = await readHome(request, signal);
      } catch {
        if (signal.aborted) return;
        retryRules = true;
        setError(true);
        setLoading(false);
        return;
      } finally {
        window.clearTimeout(notice);
      }
      if (signal.aborted) return;
      const next = { rules, at: new Date() };
      if (userId) {
        homeSnapshots.set(userId, next);
        try { window.sessionStorage.setItem(homeTimezoneKey(userId), rules.timezone); }
        catch { /* The in-memory snapshot still supplies this page's timezone. */ }
      }
      setCurrent(next);
      setError(false);
      setLoading(false);
      setRecommendation(undefined);
      if (mode === 'retry' || !rules.aiAvailable || (rules.aiManualOnly && mode !== 'manual')) return;
      setRanking(true);
      try {
        const ranked = await rankHome(request, signal, mode === 'manual');
        if (!signal.aborted) setRecommendation(ranked);
      } catch {
        if (!signal.aborted) setRecommendation({ status: 'error', items: rules.items });
      } finally {
        if (!signal.aborted) setRanking(false);
      }
    }

    load.current = target => { if (target === 'report') void readReport(); else void read(target); };
    function update(event?: Event) {
      if (document.visibilityState !== 'visible') return;
      // Verifying a previous check-in must not request another AI ranking.
      if (event instanceof CustomEvent && event.detail?.readOnly === true) {
        void read('retry');
        return;
      }
      void readReport();
      void read('display');
    }
    function visible() {
      if (document.visibilityState !== 'visible') return;
      // A failed panel must not suppress updates to the other panel
      // when returning to the page. Recovery is read-only.
      if (!retryReport && !retryRules) { update(); return; }
      void readReport();
      void read('retry');
    }
    function online() {
      if (document.visibilityState !== 'visible') return;
      if (retryReport) void readReport();
      if (retryRules) void read('retry');
    }
    void readReport();
    void read('display');
    window.addEventListener('orbit:data-change', update);
    window.addEventListener('online', online);
    document.addEventListener('visibilitychange', visible);
    const interval = window.setInterval(update, 5 * 60_000);
    return () => {
      main?.abort();
      report?.abort();
      window.removeEventListener('orbit:data-change', update);
      window.removeEventListener('online', online);
      document.removeEventListener('visibilitychange', visible);
      window.clearInterval(interval);
    };
  }, [request, userId]);

  const snapshot = current?.rules;
  return {
    snapshot, recommendation, daily, dailyError, error, lastRead: current?.at, slow: loading && slow,
    timezone: snapshot?.timezone ?? initialTimezone, load, loading, busy: loading || ranking,
  };
}
