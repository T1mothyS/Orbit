import { writerRouter as Router } from '../runtime/http-writers.js';
import { withPersistenceTransaction } from '../persistence.js';
import { canStartWriter } from '../runtime/maintenance.js';
import { aiErrorInfo } from '../ai-execution.js';
import { parseStatisticsFilters } from '../../src/utils/statistics-filters.js';
import { chatTimelinePage } from '../chat-timeline.js';
import { getNotification } from '../activity-store.js';
import { orbitProviderStatus } from '../ai-provider-registry.js';
import { AiConnectionError } from '../ai-connection-store.js';
import { invalidateHomeCache } from '../home.js';
import { configureSearch,searchStatus } from '../orbit-search.js';
import { activateAiPlan, resolveAiPlan, setAiPlanState, assertPlanRevision, reviseAiPlan, removeAiPlanOperation, retryFailedPlan } from '../ai-chat-state.js';
import { OptimizeError } from '../prompt-optimize.js';
import { createPromptOptimizationRunId, runPromptOptimization } from '../note-prompt-optimization.js';
import { parseAiSelection } from '../../src/utils/ai-selection.js';
import {createHash} from 'node:crypto';
import type { createAuth } from '../auth.js';
import { clearConversationAttachments } from '../orbit-attachments.js';
import { type JwtPayload } from '../auth.js';
import { executeOnce, lookupOperation, operationDigest, sendOperationError, sendOperationStatus } from '../operation-service.js';
import { v4 as uuidv4 } from 'uuid';
import * as dbModule from '../db.js';
import * as scheduleStore from '../schedule-store.js';
import { addLog } from '../log-service.js';
import { buildAiPlanSnapshot, previewAiPlanOperation as planOperationPreview } from '../ai-plan.js';
import * as db from '../db.js';
import { cleanupAiScheduleHistory, toAiScheduleHistoryMessage } from '../ai-history.js';
import { aiSchedulePlans, aiChatRequestRecords, cleanupExpiredAiScheduleState, hydratePendingAiSchedulePlans, executeAiScheduleOperations } from '../ai-chat-state.js';
import * as orbit from '../orbit-store.js';
import * as orbitQueue from '../orbit-queue.js';
import { queryAll } from '../database/connection.js';
import { getProactivePreference, setProactivePreference,proactiveEventView } from '../orbit-proactive.js';
import { activityOrigin, recordActivityEvent } from '../activity-events.js';
import { notificationView, notificationMessageContent } from '../notification-chat.js';
import { dailyActionHistory, dailyActionScheduleDate, dailyActionTimezone } from '../daily-action.js';

function clearOwnedConversation(userId: string, cid: string, remove = false) {
  orbit.conversation(userId, cid);
  const requests = queryAll<{id:string}>('SELECT id FROM orbit_requests WHERE user_id=? AND conversation_id=?', [userId, cid]);
  const failures = clearConversationAttachments(userId, cid, () => remove ? orbit.deleteConversation(userId, cid) : orbit.clearConversationHistory(userId, cid));
  for (const request of requests) aiChatRequestRecords.delete(`${userId}:${request.id}`);
  for (const [id, plan] of aiSchedulePlans) if (plan.userId === userId && plan.conversationId === cid) aiSchedulePlans.delete(id);
  return failures;
}

export function createAiRouter({ authenticate }: Pick<ReturnType<typeof createAuth>, 'authenticate'>) {
  const app = Router();
  const user = (req: any) => req.user.userId as string;
  const safe = (fn: (req: any, res: any) => any) => (req: any, res: any) => {
    try { return fn(req, res); }
    catch (error: any) {
      if (!sendOperationError(res, error)) res.status(error instanceof AiConnectionError ? error.status : 400).json({ error: error.message });
    }
  };
  const mayObserve = (viewer: JwtPayload) => {
    const account = db.getUserById(viewer.userId);
    return !!account && !account.disabled && (account.auth_version ?? 0) === viewer.authVersion &&
      (!viewer.exp || Date.now() < viewer.exp * 1000);
  };
  const requestView = (row: orbit.ChatRequest) => {
    const meta=orbit.requestExecution(row);
    const info=meta.errorInfo || (row.error?aiErrorInfo(new Error(row.error),row.id):undefined);
    const result=row.result?JSON.parse(row.result):null;
    const child=row.state==='partial'&&queryAll<orbit.ChatRequest>('SELECT execution_meta FROM orbit_requests WHERE user_id=? AND conversation_id=?',[row.user_id,row.conversation_id]).some(item=>orbit.requestExecution(item).continuationOf===row.id);
    const body = JSON.parse(row.body);
    return {id:row.id,conversationId:row.conversation_id,userMessageId:`orbit-user:${row.user_id}:${meta.rootRequestId||row.id}`,state:row.state,text:body.text,quickReplyTo:body.quickReply?.messageId,error:info?.message,createdAt:row.created_at,startedAt:meta.startedAt,attempt:meta.attempt||0,responseMessageId:meta.responseMessageId||result?.historyMessageId,errorInfo:info,continuationOf:meta.continuationOf,canContinue:row.state==='partial'&&!!meta.evidence?.length&&!child,partialReply:row.state==='partial'?result?.reply:undefined,evidence:row.state==='partial'?meta.evidence:undefined,steps:queryAll('SELECT id,label,state,query,at,result_count AS resultCount FROM orbit_request_steps WHERE user_id=? AND request_id=? ORDER BY at',[row.user_id,row.id])};
  };
  app.get('/api/orbit/conversations', authenticate, safe((req,res) => res.json({ conversations: orbit.listConversations(user(req)) })));
  app.get('/api/orbit/providers',authenticate,safe((req,res)=>res.setHeader('Cache-Control','no-store').json({ providers: orbitProviderStatus(user(req)) })));
  app.get('/api/orbit/search',authenticate,safe((_req,res)=>res.json(searchStatus())));
  app.put('/api/orbit/search',authenticate,safe((req,res)=>{if(db.getUserById(user(req))?.role!=='admin')return res.status(403).json({error:'仅管理员可配置搜索'});if(typeof req.body?.key!=='string')throw new Error('Key 格式不正确');configureSearch(req.body.key.trim());res.json(searchStatus());}));
  app.post('/api/orbit/conversations', authenticate, safe((req, res) => {
    const uid = user(req);
    // Home can create a conversation before the account has visited the chat workspace.
    orbit.ensureDefaultConversation(uid);
    res.json({ conversation: orbit.createConversation(uid, String(req.body?.title || '新对话'), req.body?.scopeScheduleId) });
  }));
  app.post('/api/orbit/conversations/:id/read', authenticate, safe((req,res) => {orbit.markConversationRead(user(req),req.params.id,req.body?.observedAt);res.json({success:true});}));
  app.patch('/api/orbit/conversations/:id', authenticate, safe((req,res) => { orbit.renameConversation(user(req),req.params.id,String(req.body?.title || ''));res.json({success:true}); }));
  app.delete('/api/orbit/conversations/:id', authenticate, safe((req,res) => {const uid=user(req),cid=req.params.id;if(orbit.conversation(uid,cid).is_main)throw new Error('主对话不能删除');const failures=clearOwnedConversation(uid,cid,true);res.json({success:true,...(failures?{attachmentCleanupPending:true}:{})}); }));
  app.get('/api/orbit/preferences', authenticate, safe((req,res) => res.json({ statisticsFilters:orbit.getStatisticsFilters(user(req)),autoKnowledge: orbit.getAiPreference(user(req)),aiSelection:orbit.getAiSelection(user(req)),proactiveEnabled:getProactivePreference(user(req)),runnerEnabled:process.env.ORBIT_PROACTIVE_ENABLED==='true' })));
  app.patch('/api/orbit/preferences', authenticate, safe((req,res) => {
    const body = req.body || {};
    if (body.autoKnowledge === undefined && body.proactiveEnabled === undefined && body.aiSelection === undefined && body.statisticsFilters === undefined) throw new Error('偏好设置格式不正确');
    // Validate every supplied field before changing any preference.
    if (body.autoKnowledge !== undefined && typeof body.autoKnowledge !== 'boolean') throw new Error('检索设置格式不正确');
    if (body.proactiveEnabled !== undefined && typeof body.proactiveEnabled !== 'boolean') throw new Error('提醒设置格式不正确');
    const statistics = body.statisticsFilters === undefined ? undefined : parseStatisticsFilters(body.statisticsFilters);
    const selection = body.aiSelection === undefined ? undefined : parseAiSelection(body.aiSelection);
    const uid = user(req);
    withPersistenceTransaction(() => {
      if (selection) orbit.setAiSelection(uid, selection);
      if (body.autoKnowledge !== undefined) orbit.setAiPreference(uid, body.autoKnowledge);
      if (body.proactiveEnabled !== undefined) setProactivePreference(uid, body.proactiveEnabled);
      if (statistics) orbit.setStatisticsFilters(uid, statistics);
    });
    if (selection) invalidateHomeCache(uid);
    res.json({success:true});
  }));
  app.post('/api/orbit/requests', authenticate, safe((req, res) => {
    try {
      return res.status(202).json({ request: requestView(orbitQueue.submitOrbitRequest(user(req), req.body || {})) });
    } catch (error) {
      if (!(error instanceof orbitQueue.OrbitRequestConflict)) throw error;
      return res.status(400).json({ code: 'REQUEST_ID_CONFLICT', error: error.message });
    }
  }));
  app.get('/api/orbit/requests', authenticate, safe((req,res) => res.json({ requests: orbitQueue.listOrbitRequests(user(req),String(req.query.conversationId || '')).map(requestView) })));
  app.post('/api/orbit/requests/:id/cancel', authenticate, safe((req,res) => res.json({ request: requestView(orbitQueue.cancelOrbitRequest(user(req),req.params.id)) })));
  app.post('/api/orbit/requests/:id/retry', authenticate, safe((req,res) => res.json({ request: requestView(orbitQueue.retryOrbitRequest(user(req),req.params.id)) })));
  app.post('/api/orbit/requests/:id/continue',authenticate,safe((req,res)=>res.status(202).json({request:requestView(orbitQueue.continueOrbitRequest(user(req),req.params.id,req.body?.requestId))})));
  app.get('/api/orbit/requests/:id/events',authenticate,(req,res)=>{
    const userId=user(req),id=req.params.id;
    const original = orbit.getRequest(userId, id);
    if (!original) return res.status(404).json({ error: '请求不存在' });
    res.setHeader('Content-Type','text/event-stream');res.setHeader('Cache-Control','no-store');res.setHeader('X-Accel-Buffering','no');res.flushHeaders();
    let previous='',closed=false;
    const viewer = (req as any).user as JwtPayload;
    let lastHeartbeat=Date.now();
    const tick = () => {
      if (closed) return;
      const row = orbit.getRequest(userId, id);
      if (!orbit.sameRequestGeneration(original, row) || !mayObserve(viewer)) { res.end(); return; }
      const value = JSON.stringify(requestView(row));
      if (value !== previous) {
        previous = value;
        const revision = createHash('sha256').update(value).digest('hex').slice(0, 20);
        res.write(`id: ${revision}\nevent: status\ndata: ${value}\n\n`);
      } else if (Date.now() - lastHeartbeat >= 15000) {
        res.write(': heartbeat\n\n');
        lastHeartbeat = Date.now();
      }
      if (!['queued', 'running'].includes(row.state)) res.end();
    };
    const observe = () => { try { tick(); } catch { res.end(); } };
    const timer = setInterval(observe, 750);
    res.on('close', () => { closed = true; clearInterval(timer); });
    observe();
  });

  app.post('/api/ai/prompt-optimize', authenticate, async (req, res) => {
    const controller = new AbortController();
    const runId = createPromptOptimizationRunId();
    const timeout = setTimeout(() => controller.abort(), 90_000);
    const disconnect = () => { if (!res.writableEnded) controller.abort(); };
    res.on('close', disconnect);
    try {
      const userId = ((req as any).user as JwtPayload).userId;
      const run = await runPromptOptimization(userId, req.body?.text, controller, runId);
      addLog('info', 'ai', '提示词优化完成', { runId: run.runId, textLength: run.input.length, resultLength: run.optimizedText.length });
      if (!res.destroyed) res.setHeader('Cache-Control', 'no-store').json({ optimizedText: run.optimizedText });
    } catch (error) {
      const status = controller.signal.aborted ? 504 : error instanceof OptimizeError ? error.status : 502;
      addLog('warn', 'ai', '提示词优化失败', { runId, status });
      if (!res.destroyed) res.status(status).json({ error: controller.signal.aborted ? '优化已取消或超时，请重试' : error instanceof OptimizeError ? error.message : 'AI 优化失败，请重试' });
    } finally { clearTimeout(timeout); res.off('close', disconnect); }
  });

  app.get("/api/ai-schedule/history", authenticate, (req, res) => {
    try {
      const payload = (req as any).user as JwtPayload;
      cleanupAiScheduleHistory(payload.userId);
      const cid = String(req.query.conversationId || orbit.ensureDefaultConversation(payload.userId));
      orbit.conversation(payload.userId,cid);
      const page = req.query.limit ? chatTimelinePage(payload.userId, cid, req.query) : undefined;
      const messageIds = page?.entries.filter(entry => entry.kind === 'message').map(entry => entry.id);
      const messages = queryAll<dbModule.DbAiScheduleMessage>(`SELECT * FROM ai_schedule_messages WHERE user_id=? AND conversation_id=? ${messageIds ? `AND id IN (${messageIds.map(() => '?').join(',') || 'NULL'})` : ''} ORDER BY created_at,rowid`,[payload.userId,cid,...(messageIds || [])]);
      const timelineRequests = page?.entries.filter(entry => entry.kind === 'request').flatMap(entry => { const row = orbit.getRequest(payload.userId, entry.id); return row ? [requestView(row)] : []; });
      const plans = hydratePendingAiSchedulePlans(payload.userId, messages);
      const history = messages.map(message => {
        const plan = plans.get(message.id);
        const view = toAiScheduleHistoryMessage(message, plan ? buildAiPlanSnapshot(plan) : undefined);
        const meta = view.orbitMeta;
        if (meta?.dailyAction) meta.dailyAction = dailyActionHistory(payload.userId, meta.dailyAction);
        const snapshot = Array.isArray(view.scheduleItems) ? view.scheduleItems[0] : undefined;
        if (Array.isArray(view.scheduleItems)) {
          const dailyItems = meta?.dailyAction
            ? new Map(scheduleStore.getAllSchedules(payload.userId).filter(item => !item.is_unscheduled
              && dailyActionScheduleDate(item, dailyActionTimezone(payload.userId)) === meta.dailyAction.date).map(item => [item.id, item]))
            : undefined;
          view.scheduleItems = view.scheduleItems.flatMap(item => {
            const live = dailyItems ? dailyItems.get(item.id) : scheduleStore.getSchedule(item.id);
            return live?.user_id === payload.userId ? [live] : [];
          });
        }
        if (meta?.notificationId) {
          const status = notificationView(payload.userId, meta.notificationId, message.id);
          const notice = getNotification(meta.notificationId, payload.userId);
          Object.assign(meta, { inAppReceipt: null, inAppReadOnlyMessageId: null }, status);
          if (notice) {
            meta.notification = notificationMessageContent(notice, snapshot, status.state !== 'discarded' && view.scheduleItems?.length === 1);
            if (notice.sourceType === 'system_event' || (notice.sourceType === 'activity_report' && notice.kind === 'weekly_report')) {
              view.text = meta.notification.title + '\n\n' + meta.notification.body;
            }
          }
        }
        if (meta?.eventId) {
          const event = proactiveEventView(payload.userId, meta.eventId, message.id);
          if (!meta.notificationId || (event.state === 'handled' && meta.state !== 'discarded')) Object.assign(meta, event);
        }
        return view;
      });
      res.json({ ...(page ? { requests: timelineRequests, nextBefore: page.nextBefore, start: page.start } : {}), messages: history });
    } catch (error: any) {
      console.error("[AI History] Error:", error);
      res.status(400).json({ error: '无法读取这个会话' });
    }
  });

  app.patch("/api/ai-schedule/history/:id", authenticate, (req, res) => {
    try {
      const payload = (req as any).user as JwtPayload;
      const body = req.body || {};
      const updates: Partial<Pick<dbModule.DbAiScheduleMessage, 'type' | 'content' | 'intent' | 'schedule_items' | 'plan' | 'knowledge_sources'>> = {};
      if (body.type !== undefined) updates.type = String(body.type);
      if (body.content !== undefined) updates.content = String(body.content);
      if (body.intent !== undefined) updates.intent = body.intent ? String(body.intent) : null;
      if (body.scheduleItems !== undefined) updates.schedule_items = body.scheduleItems == null ? null : JSON.stringify(body.scheduleItems);
      if (body.knowledgeSources !== undefined) updates.knowledge_sources = body.knowledgeSources == null ? null : JSON.stringify(body.knowledgeSources);
      if (body.plan !== undefined && body.plan !== null) throw new Error('计划只能通过专用计划编辑入口修改');
      const saved = withPersistenceTransaction(() => {
        if (body.plan === null) {
          const old = db.getAiScheduleMessages(payload.userId, 0).find(m => m.id === req.params.id);
          if (!old) return false;
          if (old.plan) {
            const pending = resolveAiPlan(payload.userId, JSON.parse(old.plan).id);
            if (!pending || pending.historyMessageId !== old.id || !['pending', 'suspended'].includes(pending.state!)) {
              throw new Error('计划当前不可取消');
            }
            // A client without revision support can only identify the original draft.
            const expected = body.expectedRevision === undefined ? 1 : body.expectedRevision;
            if (expected !== pending.revision) throw new Error('计划已更新，请刷新后操作');
            setAiPlanState(pending, 'cancelled');
            updates.plan = JSON.stringify(buildAiPlanSnapshot(pending));
          } else updates.plan = null;
        }
        const ok = db.updateAiScheduleMessage(req.params.id, payload.userId, updates);
        if (!ok && body.plan === null) throw new Error('计划所在消息已移除');
        return ok;
      });
      if (!saved) {
        return res.status(404).json({ error: '历史消息不存在' });
      }
      res.json({ success: true });
    } catch (error: any) {
      if (sendOperationError(res, error)) return;
      res.status(/计划已更新|不可取消/.test(error?.message || '') ? 409 : 400).json({ error: error?.message || '更新历史消息失败' });
    }
  });

  app.patch("/api/ai-chat/plans/:planId/operations/:key", authenticate, (req, res) => {
    try {
      cleanupExpiredAiScheduleState();
      const userId = ((req as any).user as JwtPayload).userId;
      const plan = resolveAiPlan(userId,req.params.planId);
      if (!plan || plan.userId !== userId) return res.status(404).json({ error: '待确认计划不存在或已过期，请重新生成。' });
      if (plan.confirmedResult) return res.status(409).json({ error: '计划已经确认执行，不能再编辑。' });
      if (!/^\d+$/.test(req.params.key)) return res.status(400).json({ error: '计划操作编号不正确' });
      const index = Number(req.params.key);
      const current = plan.operations[index];
      if (!current || current.key !== req.params.key) return res.status(404).json({ error: '计划操作不存在' });
      const {expectedRevision,...patch}=req.body || {};
      reviseAiPlan(plan,index,patch,expectedRevision);
      res.json({ success: true, planId: plan.id, plan:buildAiPlanSnapshot(plan), operation: planOperationPreview(plan.operations[index], index) });
    } catch (error: any) {
      if (sendOperationError(res, error)) return;
      res.status(/已更新|不可执行/.test(error?.message||'')?409:400).json({ error: error?.message || '保存计划修改失败' });
    }
  });
  app.delete('/api/ai-chat/plans/:planId/operations/:key', authenticate, (req, res) => {
    try {
      const plan = resolveAiPlan(user(req), req.params.planId);
      if (!plan) return res.status(404).json({ error: '待确认计划不存在' });
      if (!/^\d+$/.test(req.params.key)) return res.status(400).json({ error: '计划操作编号不正确' });
      const index = Number(req.params.key);
      if (plan.operations[index]?.key !== req.params.key) return res.status(404).json({ error: '计划操作不存在' });
      const expected = req.body?.expectedRevision;
      if (!Number.isInteger(expected) || expected < 1) return res.status(400).json({ error: '请提供当前计划版本' });
      const next = removeAiPlanOperation(plan, index, expected);
      res.json({ success: true, planId: next.id, plan: buildAiPlanSnapshot(next) });
    } catch (error: any) {
      if (sendOperationError(res, error)) return;
      res.status(/已更新|不可执行/.test(error?.message || '') ? 409 : 400).json({ error: error?.message || '移除计划项失败' });
    }
  });
  app.post('/api/ai-chat/plans/:planId/:action', authenticate, safe((req,res)=>{
    const plan=resolveAiPlan(user(req),req.params.planId);
    if(!plan)throw new Error('计划不存在');
    if(req.body?.expectedRevision!==(plan.revision||1))throw new Error('计划已更新，请刷新后操作');
    if(req.params.action==='retry'){const next=retryFailedPlan(plan);return res.json({plan:buildAiPlanSnapshot(next)});}
    if(!['pending','suspended'].includes(plan.state!)||plan.expiresAt<=Date.now())throw new Error('计划已结束或过期');
    if(req.params.action==='resume'){plan.revision=(plan.revision||1)+1;activateAiPlan(plan);}
    else if(req.params.action==='cancel')setAiPlanState(plan,'cancelled');
    else if(req.params.action==='suspend')setAiPlanState(plan,'suspended');
    else throw new Error('操作无效');
    res.json({plan:buildAiPlanSnapshot(plan)});
  }));

  app.delete("/api/ai-schedule/history", authenticate, (req, res) => {
    try {
      const payload = (req as any).user as JwtPayload;
      const cid = String(req.query.conversationId || orbit.ensureDefaultConversation(payload.userId));
      orbit.conversation(payload.userId,cid);
      const failures=clearOwnedConversation(payload.userId,cid);
      const deleted = true;
      res.json({ success: true, deleted, ...(failures ? { attachmentCleanupPending: true } : {}) });
    } catch (error: any) {
      res.status(400).json({ error: error?.message || '清空历史失败' });
    }
  });

  // ============= API Key 验证接口 =============

  // Existing callers still receive a final response; they share the same durable queue.
  app.post('/api/ai-chat', authenticate, async (req,res) => {
    try {
      if(Object.prototype.hasOwnProperty.call(req.body || {},'sourceNoteId') || req.body?.requestedAction==='create_todo') return res.status(400).json({error:'记事专用创建待办入口已移除，请送入 AI 对话并确认计划。'});
      const userId = user(req);
      const cid = String(req.body?.conversationId || orbit.ensureDefaultConversation(userId));
      const requestId = req.body?.requestId || uuidv4();
      const original = orbitQueue.submitOrbitRequest(userId,{...req.body,conversationId:cid,requestId});
      for (;;) {
        if (!mayObserve((req as any).user)) return res.status(401).json({ error: '登录已失效' });
        const row=orbit.getRequest(userId,requestId);
        if (!orbit.sameRequestGeneration(original, row)) return res.status(404).json({error:'请求已移除'});
        if(row.state==='completed'||row.state==='partial') return res.json(JSON.parse(row.result!));
        if(['failed','interrupted','cancelled'].includes(row.state)) return res.status(400).json({error:row.error || '生成失败'});
        if(res.destroyed) return;
        if (row.state === 'queued' && !canStartWriter()) {
          // Maintenance cannot drain a writer blocked on work it just paused.
          return res.set('Cache-Control', 'no-store').status(503).json({
            code: 'ORBIT_MAINTENANCE', requestId, accepted: true, state: row.state,
            error: '请求已入队，维护期间暂停处理。请用原请求编号核对结果，避免重复发送。',
          });
        }
        if (!orbitQueue.hasOrbitWorker(userId)) {
          return res.set('Cache-Control', 'no-store').status(503).json({
            code: 'ORBIT_QUEUE_PAUSED', requestId, accepted: true, state: row.state,
            error: '请求已接收，处理暂时中断。请先用原请求编号核对状态和会话历史。',
          });
        }
        await new Promise(resolve=>setTimeout(resolve,100));
      }
    } catch(error:any) { if(!sendOperationError(res, error) && !res.headersSent) res.status(400).json({error:error.message}); }
  });

  app.get('/api/operations/ai-plan/:id', authenticate, (req, res) =>
    sendOperationStatus(res, user(req), 'ai-plan', req.params.id));

  app.post("/api/ai-chat/confirm", authenticate, (req, res) => {
    try {
      cleanupExpiredAiScheduleState();
      const planId = String(req.body?.planId || '');
      const userId = ((req as any).user as JwtPayload).userId;
      const inputDigest = operationDigest(req.body?.expectedRevision === undefined ? 1 : req.body.expectedRevision);
      const receipt = lookupOperation(userId, 'ai-plan', planId, inputDigest);
      if (receipt.state === 'committed') return res.json(receipt.result);
      const plan = resolveAiPlan(userId,planId);
      if (plan?.historyMessageId && !db.getAiScheduleMessages(userId,0).some(m=>m.id===plan.historyMessageId && m.plan)) return res.status(404).json({error:'计划所在对话已删除或计划已取消'});
      if (!plan || plan.userId !== userId) {
        return res.status(404).json({ error: '待确认计划不存在或已过期，请重新生成。' });
      }
      assertPlanRevision(plan,req.body?.expectedRevision);

      const confirmed = executeOnce(userId, 'ai-plan', planId, () => {
          const result = activityOrigin.run('ai',()=>executeAiScheduleOperations(plan));
          if(result.changed)recordActivityEvent(userId,'ai_confirmed',planId,{created:result.createdSchedules.map(s=>s.id),updated:result.updatedSchedules.map(s=>s.id),recurring:result.createdReminderTasks.map(t=>t.id)},planId);
          const scheduleItems = [...result.createdSchedules, ...result.updatedSchedules];
          const failureSummary = result.failures.length
            ? `另有 ${result.failures.length} 项未执行。\n失败原因：\n${result.failures.map(failure => {
              const title = planOperationPreview(plan.operations[failure.index], failure.index).title;
              return `- ${title}：${String(failure.message || '执行失败').slice(0, 180)}`;
            }).join('\n')}`
            : '';
          const response = {
            success: true,
            intent: plan.intent,
            reply: `已确认并执行：创建 ${result.createdSchedules.length} 项日程、${result.createdReminderTasks.length} 项周期事项，更新 ${result.updatedSchedules.length} 项，删除 ${result.deletedIds.length} 项。${failureSummary}`,
            scheduleItems,
            changed: result.changed,
            changedDetails: {
              created: result.createdSchedules,
              updated: result.updatedSchedules,
              deleted: result.deletedIds,
              recurring: result.createdReminderTasks,
              failures: result.failures,
            },
            partial: result.failures.length > 0,
          };
          const finalPlan = { ...plan, result: response, confirmedResult: response };
          setAiPlanState(finalPlan, response.partial ? (response.changed ? 'partially_completed' : 'failed') : 'completed');
          if (plan.historyMessageId && !db.updateAiScheduleMessage(plan.historyMessageId,userId,
            { type:'schedules', content:response.reply, schedule_items:JSON.stringify(response.scheduleItems) })) {
            throw new Error('计划已移除');
          }
          return response;
      }, inputDigest);
      addLog('info', 'ai', 'AI 计划已确认执行', { planId, userId,
        created: confirmed.changedDetails.created.length, recurring: confirmed.changedDetails.recurring.length,
        updated: confirmed.changedDetails.updated.length, deleted: confirmed.changedDetails.deleted.length,
        failed: confirmed.changedDetails.failures.length,
      });
      res.json(confirmed);
    } catch (error: any) {
      if (sendOperationError(res, error)) return;
      if (/^计划已更新，请刷新后操作$|^请刷新计划后操作$|^计划当前不可执行或编辑$/.test(error?.message || '')) {
        return res.status(409).json({ error: error.message });
      }
      res.status(500).json({ error: '确认保存失败，请核对计划后重试' });
    }
  });

  // 获取某日日程（供 AI 对话上下文）
  return app;
}
