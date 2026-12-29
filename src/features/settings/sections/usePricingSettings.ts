import { useCallback, useEffect, useRef, useState } from 'react';
import { useReconnectRead } from '../../../hooks/useReconnectRead';
import {
  applyPricing, matchesPricing, readPricingSettings, savePricingChange,
  type PricingChange, type PricingView,
} from '../../../services/pricing-settings';
import { uncertainWrite } from '../../../utils/writeRecovery';
import { useSettingsActive, useSettingsRequest, useSettingsState } from '../SettingsState';

function mismatch(change: PricingChange, latest: PricingView) {
  if (change.kind === 'rate') return '当前汇率为 ' + latest.usdToCnyRate + '，请核对后再保存。';
  return change.kind === 'model' ? '未找到相同的模型定价，请核对后再保存。' : '该模型仍有手动定价，请核对后再操作。';
}

export function usePricingSettings(revision: number, confirm: (change: PricingChange, checked: boolean) => void) {
  const request = useSettingsRequest(), active = useSettingsActive();
  const { request: write } = useSettingsState();
  const [pricing, setPricing] = useState<PricingView>();
  const [priceRead, setPriceRead] = useState<{ at?: Date; error?: string; loading: boolean }>({ loading: true });
  const [priceRetry, retryPrice] = useState(0);
  const [error, setError] = useState('');
  const [phase, setPhase] = useState<'idle' | 'writing' | 'checking'>('idle');
  const pending = useRef<PricingChange>();
  const writing = useRef(false);
  const refreshAfterWrite = useRef(false);
  const reloadPrice = useCallback(async () => { retryPrice(value => value + 1); }, []);
  useReconnectRead(active && !!priceRead.error, reloadPrice);

  useEffect(() => {
    if (!active) {
      setPriceRead(previous => ({ at: previous.at, loading: true }));
      return;
    }
    // A category return or provider refresh must not race the receipt of a write.
    if (writing.current) {
      refreshAfterWrite.current = true;
      return;
    }
    const controller = new AbortController();
    const check = pending.current;
    setPriceRead(previous => ({ at: previous.at, loading: true }));
    // Refreshing a snapshot does not acknowledge a rejected save.
    void readPricingSettings(request, controller.signal).then(value => {
      if (controller.signal.aborted) return;
      setPricing(value);
      setPriceRead({ at: new Date(), loading: false });
      if (check) {
        pending.current = undefined;
        setPhase('idle');
        if (matchesPricing(value, check)) confirm(check, true);
        else setError(mismatch(check, value));
      }
    }).catch(() => {
      if (controller.signal.aborted) return;
      const message = check ? '暂时无法核对定价结果。' : '暂时无法读取价格与汇率。';
      setPriceRead(previous => ({ at: previous.at, loading: false, error: message }));
    });
    return () => controller.abort();
  }, [active, request, revision, priceRetry, confirm]);

  const ready = active && !!pricing && !priceRead.loading && !priceRead.error;
  async function save(change: PricingChange) {
    if (!ready || pending.current || writing.current) return;
    writing.current = true;
    setPhase('writing');
    setError('');
    try {
      const saved = await savePricingChange(write, change);
      setPricing(current => current && applyPricing(current, saved));
      confirm(saved, false);
    } catch (cause) {
      if (uncertainWrite(cause)) pending.current = change;
      else setError(cause instanceof Error ? cause.message : '未能保存定价。');
    } finally {
      writing.current = false;
      setPhase(pending.current ? 'checking' : 'idle');
      if (refreshAfterWrite.current) {
        refreshAfterWrite.current = false;
        void reloadPrice();
      }
    }
  }
  return { pricing, ready, priceRead, reloadPrice, save, phase, error, setError };
}
