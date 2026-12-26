import { parseEdition } from '../dot-edition.js';
import { localDate } from '../dot-once.js';
import { canDeliverDot, canSubmitDot } from '../dot-daily.js';
import { dotDay, dotPersonal } from '../dot-personal.js';
import { getReminderEmail } from '../db.js';
import { personalDay } from '../dot-letter.js';
import { dotList, dotView } from '../dot-draft.js';
import { writerRouter as Router } from '../runtime/http-writers.js';
import { type RequestHandler } from 'express';
import { toDailyReportView, getDailyReportCandidateView, getDailyReportView, getDailyReportViewsForDate, listDailyReportViewsPage } from '../daily-report-service.js';
import { isValidDateKey } from '../date-key.js';
import { receivedCloudEditions, getDigestArtifact, listDigestArtifacts } from '../activity-store.js';
import { digestArtifactView } from '../digest-v2-service.js';

export function createReportsReadRouter({ authenticate }: { authenticate: RequestHandler }) {
  const app = Router();
  app.get('/api/daily-report-v2/shadows', authenticate, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const reports = listDigestArtifacts((req as any).user.userId, 'shadow').map(digestArtifactView).map(({ markdown, html, ...summary }) => summary);
    res.json({ reports: [...dotList((req as any).user.userId), ...reports] });
  });
  app.get('/api/daily-reports', authenticate, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const rawLimit = Number(req.query.limit || 100);
    const rawOffset = Number(req.query.offset || 0);
    const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 500) : 100;
    const offset = Number.isInteger(rawOffset) && rawOffset >= 0 ? rawOffset : 0;
    if (req.query.view === 'shadow') {
      const all = listDigestArtifacts((req as any).user.userId, 'shadow');
      const dot = dotList((req as any).user.userId);
      if (dot.length) {
        const summaries = [...dot, ...all.map(digestArtifactView).map(({ markdown, html, ...rest }) => rest)]
          .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
        const reports = summaries.slice(offset, offset + limit);
        return res.json({ dot:canSubmitDot((req as any).user.userId),reports, total: summaries.length, offset, limit, view: 'shadow', hasMore: offset + reports.length < summaries.length });
      }
      const reports = all.slice(offset, offset + limit).map(digestArtifactView).map(({ markdown, html, ...summary }) => summary);
      return res.json({ dot:canSubmitDot((req as any).user.userId),reports, total: all.length, offset, limit, view: 'shadow', hasMore: offset + reports.length < all.length });
    }
    const view = req.query.view === 'candidates' ? 'candidates' : 'received';
    const page = listDailyReportViewsPage((req as any).user.userId, limit, offset, view);
    res.json({ dot: canSubmitDot((req as any).user.userId), reports: page.reports, total: page.total, offset, limit, view, hasMore: offset + page.reports.length < page.total });
  });

  // Browser session only. No private content is stored with a public edition.
  app.get('/api/daily-reports/:date/personal', authenticate, async (req, res) => {
    res.setHeader('Cache-Control','private, no-store');
    const userId = (req as any).user.userId;
    const date = String(req.params.date);
    const hash = req.query.edition;
    const recipient = getReminderEmail(userId);
    const allowed = () => typeof hash==='string' && /^[a-f0-9]{64}$/.test(hash) &&
      canDeliverDot(userId,date,recipient) && receivedCloudEditions(userId,date).some(r=>
        r.contentHash===hash && r.emailNotificationId && parseEdition(r.markdown)?.rich);
    if (!recipient || !allowed()) return res.status(404).json({error:'本期个人简报不可用'});
    try {
      const personal = await dotPersonal(userId,recipient,date);
      if (!allowed()) return res.status(404).json({error:'本期个人简报不可用'});
      return res.json(personal);
    } catch { return res.status(503).json({error:'个人简报暂不可用'}); }
  });

  app.get('/api/daily-reports/:date', authenticate, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const date = String(req.params.date || '');
    if (!isValidDateKey(date)) return res.status(400).json({ error: 'date 必须是有效的 YYYY-MM-DD 日期' });
    const userId = (req as any).user.userId;
    if (typeof req.query.shadow === 'string') {
      if (req.query.shadow.startsWith('dot-')) {
        const report = dotView(userId, date, req.query.shadow);
        if (!report) return res.status(404).json({ error: 'Dot 草稿不存在或已过期' });
        return res.json({ report, reports: [], view: 'shadow' });
      }
      const row = getDigestArtifact(userId, req.query.shadow);
      if (!row || row.mode !== 'shadow' || row.report_date !== date) return res.status(404).json({ error: 'Shadow 日报不存在' });
      return res.json({ report: digestArtifactView(row), reports: [], view: 'shadow' });
    }
    const rawSource = req.query.source === undefined ? undefined : String(req.query.source);
    if (rawSource !== undefined && rawSource !== 'local' && rawSource !== 'cloud') {
      return res.status(400).json({ error: 'source 只能是 local 或 cloud' });
    }
    const rawView = req.query.view === undefined ? 'received' : String(req.query.view);
    if (rawView !== 'received' && rawView !== 'candidates') {
      return res.status(400).json({ error: 'view 只能是 received 或 candidates' });
    }
    if (rawView === 'received' && rawSource !== 'local') {
      const received = receivedCloudEditions(userId, date);
      const editions = received.filter(record => parseEdition(record.markdown))
        .map(record => ({ record, summary: toDailyReportView(record, false) }))
        .filter(({summary}) => summary.dotUpdate !== undefined);
      const selected = editions.find(e => e.summary.contentHash === req.query.edition);
      if (req.query.edition !== undefined && !selected) return res.status(404).json({error:'本期日报不存在'});
      if (selected || editions.length && editions[0].record.id === received[0].id && (rawSource === 'cloud' || !getDailyReportView(userId, date, 'local'))) {
        const report = toDailyReportView((selected ?? editions[0]).record);
        const today = date === localDate(Date.now());
        const day = today && !report.rich ? personalDay(userId,date) : undefined;
        const agenda = today && report.rich ? dotDay(userId,date) : undefined;
        const personalAvailable = !!agenda && canDeliverDot(userId,date,getReminderEmail(userId));
        return res.json({ report: { ...report, day, agenda, personalAvailable },
          reports: editions.map(e => e.summary), view: rawView });
      }
    }
    const bundle = getDailyReportViewsForDate(userId, date);
    const candidateSource = bundle.reports.find(item => item.deliveryStatus === 'CANDIDATE')?.source;
    const report = rawSource === undefined
      ? rawView === 'received'
        ? bundle.report
        : candidateSource ? getDailyReportCandidateView(userId, date, candidateSource) : null
      : rawView === 'received'
        ? getDailyReportView(userId, date, rawSource)
        : getDailyReportCandidateView(userId, date, rawSource);
    if (!report) return res.status(404).json({ error: '该日期的日报不存在' });
    res.json({ report, reports: bundle.reports, view: rawView });
  });


  return app;
}
