import { randomUUID } from 'node:crypto';
import { canStartWriter, runWriter } from './runtime/maintenance.js';
import { parseChatContextScopes } from '../src/utils/chat-context.js';
import { getNotification } from './activity-store.js';
import { getUserById, getReminder, getUserPreferredModel } from './db.js';
import { defaultModel } from './ai-credentials.js';
import { availableProviderVersion } from './ai-provider-registry.js';
import { authorizationChanged, queueGrant, retireDisplacedChatGPTWork } from './ai-authorization.js';
import { assertAccountModelsSafe } from './ai-credential-source.js';
import { isAiProvider, isApiProvider } from '../src/utils/ai-selection.js';
import { connectionProvider, connectionVersion, pickAiTarget, resolveAiTarget, targetForLegacy } from './ai-service.js';
import { dateInZone } from './orbit-time.js';
import { queryAll, queryOne, run } from './database/connection.js';
import { conversation, getRequest, orbitContext, requestExecution, sameRequestGeneration, type ChatRequest } from './orbit-store.js';
import { AiExecutionError, aiErrorInfo, boundedEvidence, type AiEvidence } from './ai-execution.js';
import { addLog } from './log-service.js';
import { aiChatRequestRecords, isAiChatRequestId } from './ai-chat-state.js';
import { DurabilityUnknown, withPersistenceTransaction } from './persistence.js';
import { invokeSynchronous } from './runtime/synchronous-transaction.js';
import type { ChatInput, OrbitCommand, OrbitWorker } from './orbit-command.js';
import {validateChatAttachments} from './orbit-attachments.js';
import { assertQuickReplyAvailable, messageMeta, parseOrbitQuickReply, resolveOrbitRound } from './orbit-round.js';
import { isValidDateKey } from './date-key.js';
import { resolveUserCalendarId } from './schedule-input.js';
export class OrbitRequestConflict extends Error {
    constructor() { super('请求编号已用于其他内容'); }
}
let worker: OrbitWorker;
const active = new Map<string, {
    id: string;
    controller: AbortController;
}>();
export function setOrbitWorker(value: OrbitWorker) { const previous = worker; worker = value; return previous; }

function checkCapacity(userId: string) {
    const count = queryOne<{ n: number }>(
        "SELECT COUNT(*) AS n FROM orbit_requests WHERE user_id=? AND state IN ('queued','running')", [userId]);
    if (count && count.n >= 20) throw new Error('等待队列已满，请先处理已有请求');
}

// Older versions could commit a plan and crash before updating its request.
// Preserve the evidence even after confirmation. Never replay it as new work.
function matchingReplies(row: ChatRequest) {
    return queryAll<{ id: string }>(
        `SELECT id FROM ai_schedule_messages WHERE user_id=? AND conversation_id=?
         AND role='assistant' AND json_extract(${messageMeta()},'$.requestId')=? LIMIT 2`,
        [row.user_id, row.conversation_id, row.id]);
}
function hasDurableResponse(row: ChatRequest) {
    return row.result != null || !!requestExecution(row).responseMessageId || matchingReplies(row).length > 0;
}
const replayBlocked = '请求可能已有回复，请先核对会话历史和计划，不能直接重试';
export function hasOrbitWorker(userId: string) {
    return active.has(userId);
}

function reconcileIdleQueue(userId: string) {
    // Single writer: without a live worker, a running row is left over from
    // an interruption or a failed terminal write. Never regenerate it here.
    if (active.has(userId) || !queryOne("SELECT id FROM orbit_requests WHERE user_id=? AND state='running' LIMIT 1", [userId])) return;
    run("UPDATE orbit_requests SET state='interrupted',error='生成中断，请先核对会话历史' WHERE user_id=? AND state='running'", [userId]);
}

export function recoverOrbitQueue() {
    withPersistenceTransaction(() => {
        retireDisplacedChatGPTWork();
        run("UPDATE orbit_requests SET state='interrupted',error='服务重启中断了生成，请重试' WHERE state='running'");
    });
    resumeOrbitQueue();
}
export function resumeOrbitQueue() {
    if (!canStartWriter()) return;
    for (const row of queryAll<{
        user_id: string;
    }>("SELECT DISTINCT user_id FROM orbit_requests WHERE state IN ('queued','running')"))
        void pump(row.user_id).catch(error=>addLog('error','ai','AI 队列恢复失败',{code:aiErrorInfo(error).code}));
}
export function submitOrbitRequest(userId: string, body: any, parent?: ChatRequest) {
    const id = String(body.requestId || '');
    const cid = String(body.conversationId || '');
    if (!isAiChatRequestId(id))
        throw new Error('请求编号不正确');
    conversation(userId, cid);
    const text = String(body.text || '').trim();
    if (!text || text.length > 20000)
        throw new Error('请输入 1–20000 字的内容');
    const allowed = new Set(['text', 'requestId', 'conversationId', 'targetDate', 'model', 'calendarId', 'knowledgeScope', 'contextScopes', 'provider','connectionId','attachmentIds','notificationId','quickReply']);
    if(body.notificationId!==undefined&&(typeof body.notificationId!=='string'||!getNotification(body.notificationId,userId)))throw new Error('通知不存在或无权访问');
    const attachmentIds=validateChatAttachments(userId,cid,body.attachmentIds||[]);
    const suppliedProvider: unknown = body.provider;
    if (suppliedProvider !== undefined && !isAiProvider(suppliedProvider)) throw new Error('Provider 当前不可用');
    if (Object.keys(body).some(key => !allowed.has(key)))
        throw new Error('请求包含不支持的字段');
    const contextScopes = parseChatContextScopes(body.contextScopes);
    const quickReply = parseOrbitQuickReply(body.quickReply, text);
    if (quickReply && (attachmentIds.length || body.notificationId || contextScopes.length)) throw new Error('快捷回答只关联原问题');
    const requestedDate = String(body.targetDate ?? '');
    if (requestedDate && !isValidDateKey(requestedDate)) throw new Error('目标日期格式不正确');
    const requestedCalendar = String(body.calendarId ?? '').trim();
    const old = getRequest(userId, id);
    if (old) {
        const frozen=JSON.parse(old.body);
        const oldDate = frozen.targetDate || dateInZone(new Date(old.created_at), requestExecution(old).timezone || 'Asia/Shanghai');
        const oldCalendar = String(frozen.calendarId ?? '').trim() || 'personal';
        if (old.conversation_id !== cid || frozen.text !== text || (frozen.knowledgeScope === true) !== (body.knowledgeScope === true) || JSON.stringify(frozen.contextScopes || []) !== JSON.stringify(contextScopes) || (frozen.notificationId || null) !== (body.notificationId || null) || (body.provider!==undefined&&frozen.provider!==body.provider) || (body.connectionId!==undefined&&frozen.connectionId!==body.connectionId) || (body.model!==undefined&&frozen.model!==body.model) || JSON.stringify(frozen.attachmentIds||[])!==JSON.stringify(attachmentIds) || JSON.stringify(frozen.quickReply) !== JSON.stringify(quickReply)
            || (requestedDate && oldDate !== requestedDate)) throw new OrbitRequestConflict();
        if (requestedCalendar && requestedCalendar !== oldCalendar) {
            if (resolveUserCalendarId(userId, requestedCalendar) !== resolveUserCalendarId(userId, oldCalendar)) {
                throw new OrbitRequestConflict();
            }
        }
        return old;
    }
    const fallbackModel = getUserPreferredModel(userId, defaultModel);
    const target = pickAiTarget(userId, 'chat', body.connectionId !== undefined ? { connectionId: body.connectionId, modelId: body.model }
        : isAiProvider(suppliedProvider) ? targetForLegacy(userId, suppliedProvider, body.model || (suppliedProvider === 'workbuddy' ? fallbackModel : ''))
        : body.model ? targetForLegacy(userId, 'workbuddy', body.model) : undefined);
    const provider = connectionProvider(userId, target.connectionId);
    if (suppliedProvider && suppliedProvider !== provider) throw new Error('AI 服务与连接不匹配');
    const requireConnection = isApiProvider(provider) || provider === 'chatgpt' && (suppliedProvider || body.connectionId);
    if (!requireConnection) assertAccountModelsSafe(userId, [target.modelId]);
    const providerVersion = requireConnection
        ? resolveAiTarget(userId, 'chat', target).credentialVersion : availableProviderVersion(userId, provider);
    checkCapacity(userId);
    const submittedAt = new Date();
    const inherited=parent?requestExecution(parent):{};
    const timezone = inherited.timezone || getReminder(userId)?.timezone || 'Asia/Shanghai';
    const targetDate = requestedDate || dateInZone(parent ? new Date(parent.created_at) : submittedAt, timezone);
    const calendarId = resolveUserCalendarId(userId, requestedCalendar || 'personal');
    const roundStartedAt = parent ? inherited.roundStartedAt || '' : resolveOrbitRound(userId, cid, submittedAt);
    if (quickReply && !parent) assertQuickReplyAvailable(userId, cid, quickReply, roundStartedAt);
    const grant = parent ? {
        providerCredentialVersion: inherited.providerCredentialVersion ?? null,
        issuedAiGeneration: inherited.issuedAiGeneration,
        chatgptGeneration: inherited.chatgptGeneration,
    } : queueGrant(userId, provider, target.connectionId, target.modelId, providerVersion);
    const meta = {
        generation: randomUUID(), roundStartedAt, ...grant, attempt: 0, timezone,
        ...(parent ? { continuationOf: parent.id, rootRequestId: inherited.rootRequestId || parent.id, evidence: inherited.evidence } : {}),
    };
    run('INSERT INTO orbit_requests (id,user_id,conversation_id,state,body,created_at,execution_meta) VALUES (?,?,?,?,?,?,?)', [id, userId, cid, 'queued', JSON.stringify({ ...body, text, targetDate, calendarId, attachmentIds,quickReply,contextScopes:contextScopes.length ? contextScopes : undefined, provider,connectionId:target.connectionId,model:target.modelId }), submittedAt.toISOString(),JSON.stringify(meta)]);
    void pump(userId).catch(error=>addLog('error','ai','AI 队列持久化失败',{requestId:active.get(userId)?.id,code:aiErrorInfo(error).code}));
    return getRequest(userId, id)!;
}
export function continueOrbitRequest(userId:string,id:string,requestId:string) {
    if(!isAiChatRequestId(requestId))throw new Error('请求编号不正确');
    const parent=getRequest(userId,id);if(!parent)throw new Error('请求不存在');
    conversation(userId,parent.conversation_id);
    const same=getRequest(userId,requestId);
    if(same){if(requestExecution(same).continuationOf!==id)throw new Error('请求编号已用于其他内容');return same;}
    const child=queryAll<ChatRequest>('SELECT * FROM orbit_requests WHERE user_id=? AND conversation_id=?',[userId,parent.conversation_id]).find(row=>requestExecution(row).continuationOf===id);
    if(child)return child;
    if(parent.state!=='partial'||!requestExecution(parent).evidence?.length)throw new Error('该请求没有可继续的有效资料');
    return submitOrbitRequest(userId,{...JSON.parse(parent.body),requestId},parent);
}
function recordRequestEvidence(userId:string,id:string,item:AiEvidence) {
    const row=getRequest(userId,id);if(!row||row.state!=='running')return;
    const meta=requestExecution(row),rows=meta.evidence||[];
    const key=JSON.stringify([item.tool,item.args]);const index=rows.findIndex(r=>JSON.stringify([r.tool,r.args])===key);
    if(index>=0)rows[index]=item;else rows.push(item);
    run('UPDATE orbit_requests SET execution_meta=? WHERE user_id=? AND id=?',[JSON.stringify({...meta,evidence:boundedEvidence(rows)}),userId,id]);
}
function replaceRequestEvidence(userId:string,id:string,evidence:AiEvidence[]) {
    const row=getRequest(userId,id);if(!row||row.state!=='running')return;
    run('UPDATE orbit_requests SET execution_meta=? WHERE user_id=? AND id=?',[JSON.stringify({...requestExecution(row),evidence:boundedEvidence(evidence)}),userId,id]);
}
export function cancelOrbitRequest(userId: string, id: string) {
    const row = getRequest(userId, id);
    if (!row)
        throw new Error('请求不存在');
    if (['queued', 'running'].includes(row.state)) {
        run("UPDATE orbit_requests SET state='cancelled',error='已取消' WHERE id=? AND user_id=?", [id, userId]);
        if (active.get(userId)?.id === id)
            active.get(userId)!.controller.abort();
    }
    return getRequest(userId, id)!;
}
export function listOrbitRequests(userId: string, cid: string) { conversation(userId, cid); void pump(userId).catch(error=>addLog('error','ai','AI 队列持久化失败',{requestId:active.get(userId)?.id,code:aiErrorInfo(error).code})); return queryAll<ChatRequest>('SELECT * FROM orbit_requests WHERE user_id=? AND conversation_id=? ORDER BY created_at DESC,rowid DESC LIMIT 40', [userId, cid]).reverse(); }
export function retryOrbitRequest(userId: string, id: string) {
    let row = getRequest(userId, id);
    if (!row)
        throw new Error('请求不存在');
    conversation(userId, row.conversation_id);
    if (active.get(userId)?.id === id)
        throw new Error('取消操作正在结束，请稍后重试');
    if (row.state === 'running') {
        reconcileIdleQueue(userId);
        row = getRequest(userId, id)!;
    }
    if (!['failed', 'interrupted', 'cancelled'].includes(row.state))
        return row;
    if (hasDurableResponse(row)) throw new Error(replayBlocked);
    checkCapacity(userId);
    aiChatRequestRecords.delete(`${userId}:${id}`);
    const meta=requestExecution(row);delete meta.errorInfo;delete meta.startedAt;delete meta.responseMessageId;meta.evidence=meta.continuationOf?requestExecution(getRequest(userId,meta.continuationOf)||{}).evidence:[];
    withPersistenceTransaction(()=>{
        run('DELETE FROM orbit_request_steps WHERE user_id=? AND request_id=?',[userId,id]);
        run("UPDATE orbit_requests SET state='queued',error=NULL,result=NULL,execution_meta=? WHERE user_id=? AND id=?", [JSON.stringify(meta),userId, id]);
    });
    void pump(userId).catch(error=>addLog('error','ai','AI 队列持久化失败',{requestId:active.get(userId)?.id,code:aiErrorInfo(error).code}));
    return getRequest(userId, id)!;
}
async function pump(userId: string) {
    if (!canStartWriter() || active.has(userId) || !worker) return;
    await runWriter(() => {
        reconcileIdleQueue(userId);
        return executeNext(userId);
    });
}


function verifyConnection(userId: string, input: ChatInput, expected?: string | null, issued?: number) {
    const provider = input.provider;
    let current: string | undefined;
    try {
        if (input.connectionId) {
            if (connectionProvider(userId, input.connectionId) !== provider) throw authorizationChanged();
            current = connectionVersion(userId, input.connectionId);
        } else if (isAiProvider(provider)) {
            current = availableProviderVersion(userId, provider);
        }
    } catch (error) {
        if (error instanceof DurabilityUnknown) throw error;
        throw authorizationChanged();
    }
    if (isApiProvider(provider) && !current) throw authorizationChanged();
    // An old, unbound request may still answer a local query without a
    // provider. It cannot acquire authority from a new server login.
    if (!expected && !current) return;
    if (!isAiProvider(provider) || !input.connectionId || !input.model) throw authorizationChanged();
    const grant = queueGrant(userId, provider, input.connectionId, input.model, current);
    if (expected !== grant.providerCredentialVersion || issued !== grant.issuedAiGeneration) throw authorizationChanged();
    return current;
}

async function executeNext(userId: string) {
    const row = queryOne<ChatRequest>(
        "SELECT * FROM orbit_requests WHERE user_id=? AND state='queued' ORDER BY created_at,rowid LIMIT 1", [userId]);
    if (!row) return;
    const controller = new AbortController();
    const execution = { id: row.id, controller };
    active.set(userId, execution);
    const processingStarted = performance.now();
    const previous = requestExecution(row);
    const meta = { ...previous, attempt: (previous.attempt || 0) + 1, startedAt: new Date().toISOString() };
    const timeout = setTimeout(() => controller.abort(), 300000);
    let running = false, advance = false;
    let body: ChatInput | undefined;
    let admittedVersion: string | undefined;

    // A cleared conversation can accept the same request id, even in the same
    // clock tick. Counters alone cannot identify callbacks of the old worker.
    const currentAttempt = () => {
        if (active.get(userId) !== execution) return;
        const live = getRequest(userId, row.id);
        if (sameRequestGeneration(row, live) && live.state === 'running' && live.body === row.body &&
            requestExecution(live).attempt === meta.attempt) return live;
    };
    const assertActive = () => {
        const live = currentAttempt();
        if (!live || controller.signal.aborted) throw new AiExecutionError('CANCELLED', '生成已取消');
        const account = getUserById(userId);
        if (!account || account.disabled) throw new AiExecutionError('AUTH', '账号不可用');
        conversation(userId, row.conversation_id);
        const binding = requestExecution(live);
        if (binding.providerCredentialVersion !== meta.providerCredentialVersion ||
            binding.issuedAiGeneration !== meta.issuedAiGeneration) throw authorizationChanged();
        if (body) admittedVersion = verifyConnection(userId, body, meta.providerCredentialVersion, meta.issuedAiGeneration);
        return live;
    };
    const acceptsProgress = () => {
        try { assertActive(); return true; }
        catch (error) {
            if (error instanceof DurabilityUnknown) throw error;
            return false;
        }
    };
    try {
        if (hasDurableResponse(row)) {
            run("UPDATE orbit_requests SET state='interrupted',error=? WHERE user_id=? AND id=? AND state='queued'",
                [replayBlocked, userId, row.id]);
            advance = true;
            return;
        }
        const update = run("UPDATE orbit_requests SET state='running',execution_meta=? WHERE user_id=? AND id=? AND state='queued'",
            [JSON.stringify(meta), userId, row.id]);
        if (update.changes !== 1) throw new Error('请求状态已变更');
        running = true;
        const input: ChatInput = JSON.parse(row.body);
        if ((input.requestId && input.requestId !== row.id) ||
            (input.conversationId && input.conversationId !== row.conversation_id)) {
            throw new AiExecutionError('PARAMETER', '请求编号或会话不一致');
        }
        input.requestId = row.id;
        input.conversationId = row.conversation_id;
        input.targetDate ||= dateInZone(new Date(row.created_at), meta.timezone || 'Asia/Shanghai');
        input.calendarId ||= resolveUserCalendarId(userId, 'personal');
        body = Object.freeze(input);
        assertActive();
        const command: OrbitCommand = {
            userId, body, assertActive,
            recordStep(step) {
                if (!acceptsProgress()) return false;
                run(`INSERT INTO orbit_request_steps(user_id,request_id,id,label,state,query,at,result_count)
                     VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(user_id,request_id,id) DO UPDATE SET
                     state=excluded.state,label=excluded.label,query=excluded.query,at=excluded.at,result_count=excluded.result_count`,
                    [userId, row.id, step.id, step.label, step.state, step.query, step.at, step.resultCount ?? null]);
                return true;
            },
            recordEvidence(item) {
                if (acceptsProgress()) recordRequestEvidence(userId, row.id, item);
            },
            replaceEvidence(items) {
                assertActive();
                replaceRequestEvidence(userId, row.id, items);
            },
        };
        let publishing = false;
        await orbitContext.run({
            userId, conversationId: row.conversation_id, requestId: row.id, controller,
            timezone: meta.timezone, rootRequestId: meta.rootRequestId, continuationOf: meta.continuationOf,
            roundStartedAt: meta.roundStartedAt || '', submittedAt: row.created_at,
            providerCredentialVersion: admittedVersion, processingStarted,
            assertHistoryWrite(owner, role) {
                assertActive();
                if (owner !== userId || (role === 'assistant') !== publishing) {
                    throw new Error('消息不属于当前提交阶段');
                }
            },
        }, async () => {
            const complete = await worker(command);
            assertActive();
            withPersistenceTransaction(() => {
                let result;
                publishing = true;
                try { result = invokeSynchronous(complete); }
                finally { publishing = false; }
                if (!result || typeof result !== 'object') throw new Error('AI 未返回结果');
                const live = assertActive();
                const replies = matchingReplies(live);
                if (replies.length !== 1 || replies[0].id !== result.historyMessageId) {
                    throw new Error('请求与回复不一致');
                }
                const next = { ...requestExecution(live), responseMessageId: result.historyMessageId };
                const saved = run(`UPDATE orbit_requests SET state='completed',result=?,error=NULL,execution_meta=?
                    WHERE user_id=? AND id=? AND conversation_id=? AND state='running'`,
                    [JSON.stringify(result), JSON.stringify(next), userId, row.id, row.conversation_id]);
                if (saved.changes !== 1) throw new Error('请求状态已变更');
            });
        });
        advance = true;
    } catch (error) {
        // Only an observed retirement or a recorded terminal decision can
        // release the next item. Secondary read errors must also stop the pump.
        if (!running || error instanceof DurabilityUnknown) throw error;
        const live = currentAttempt();
        if (!live) { advance = true; return; }
        let failure = error;
        if (controller.signal.aborted) failure = new AiExecutionError('NETWORK', '生成超时', 'request');
        else {
            try { assertActive(); }
            catch (reason) {
                if (!(reason instanceof AiExecutionError)) throw reason;
                failure = reason;
            }
        }
        const info = aiErrorInfo(failure, row.id), current = requestExecution(live);
        const partial = info.code === 'BUDGET' && !!current.evidence?.length;
        const response = partial ? {
            partial: true,
            reply: failure instanceof AiExecutionError && failure.partialReply ? failure.partialReply :
                '已取得部分资料，尚未完成。可以展开资料查看或继续查询。',
            evidence: current.evidence,
        } : null;
        const persistFailure = () => {
            const saved = run(`UPDATE orbit_requests SET state=?,error=?,result=?,execution_meta=?
                 WHERE user_id=? AND id=? AND conversation_id=? AND state='running'`,
                [partial ? 'partial' : 'failed', info.message, response ? JSON.stringify(response) : null,
                    JSON.stringify({ ...current, errorInfo: info }), userId, row.id, row.conversation_id]);
            if (saved.changes !== 1) throw new Error('请求状态已变更');
        };
        try { persistFailure(); }
        catch (reason) {
            // A known pre-publication failure has restored the previous image.
            // Retry only this terminal marker, never a model, tool or finalizer.
            if (reason instanceof DurabilityUnknown || !currentAttempt()) throw reason;
            persistFailure();
        }
        advance = true;
        addLog('error', 'ai', 'AI 请求未完成', {
            requestId: row.id, attempt: current.attempt, provider: isAiProvider(body?.provider) ? body.provider : undefined,
            code: info.code, stage: info.stage, diagnostic: failure instanceof AiExecutionError ? failure.diagnostic : undefined,
        });
    } finally {
        clearTimeout(timeout);
        if (active.get(userId) === execution) active.delete(userId);
        // A failed running-state write leaves the row queued. A retry loop here
        // could starve maintenance. The next explicit resume can try it again.
        if (advance) void pump(userId).catch(error => addLog('error', 'ai', 'AI 队列持久化失败', {
            requestId: active.get(userId)?.id, code: aiErrorInfo(error).code,
        }));
    }
}
