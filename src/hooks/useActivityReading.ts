import { useCallback, useEffect, useRef, useState } from 'react';
import { createReport, readActivity, readReportChange, type Report, type Statistics } from '../services/activity-reports';
import { requestError } from '../utils/request-error';
import { usePageRequest } from './usePageRequest';
import { useReconnectRead } from './useReconnectRead';
import { useSnapshotRead } from './useSnapshotRead';

type Freshness = { report: Report; changed: boolean; pending: boolean; error?: string };

export function useActivityReading(reportId: string | null, period: string, date: string, from: string, to: string) {
  const request = usePageRequest();
  const read = useCallback((signal: AbortSignal) => readActivity(request,
    reportId ? { reportId } : { period, date, from, to }, signal), [request, reportId, period, date, from, to]);
  const result = useSnapshotRead(read);
  const { load, data: reading } = result;
  const report = reading?.report;

  // Freshness belongs to the selected snapshot. A slow focus check must
  // not clear a newer data-change notification or update a different report.
  const checking = useRef<AbortController>();
  const changes = useRef(0);
  const [state, setState] = useState<Freshness>();
  const freshness = state?.report === report ? state : undefined;
  const check = useCallback(async () => {
    if (!report) return;
    checking.current?.abort();
    const controller = new AbortController();
    checking.current = controller;
    const started = changes.current;
    setState(previous => ({ report, pending: true, changed: previous?.report === report && previous.changed }));
    try {
      const changed = await readReportChange(request, report.id, controller.signal);
      if (!controller.signal.aborted) setState({ report, changed: changed || started !== changes.current, pending: false });
    } catch (cause) {
      if (!controller.signal.aborted) setState(previous => ({
        report, pending: false, changed: previous?.report === report && previous.changed,
        error: requestError(cause, '暂时无法核对最新数据。'),
      }));
    }
  }, [request, report]);

  useEffect(() => {
    function change() {
      if (!report) { void load(); return; }
      // A notice is not a successful /current response. A check already
      // in flight must still finish, but cannot dismiss this newer notice.
      changes.current++;
      setState(previous => previous?.report === report
        ? { ...previous, changed: true }
        : { report, changed: true, pending: true });
    }
    void check();
    window.addEventListener('focus', check);
    window.addEventListener('orbit:data-change', change);
    return () => {
      checking.current?.abort();
      window.removeEventListener('focus', check);
      window.removeEventListener('orbit:data-change', change);
    };
  }, [report, load, check]);
  useReconnectRead(!!freshness?.error, check);

  const create = (selected: Statistics) => createReport(request, selected);
  return { ...result, check, freshness, create, report, data: reading?.data };
}
