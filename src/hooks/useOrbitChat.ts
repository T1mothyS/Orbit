import { submitMessageRequest } from '../services/chat-timeline';
import { unknownWrite } from '../utils/writeRecovery';
import { usePageRequest } from './usePageRequest';
import { useChatTimeline } from './useChatTimeline';
export type { OrbitRequest } from '../utils/chat-types';
import { monitoredFetch } from '../utils/browser-performance';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import { useReconnectRead } from './useReconnectRead';
import { useConversationList } from './useConversationList';
import { createConversation, defaultConversation, removeConversationContent, renameConversation } from '../services/conversations';
export type { OrbitConversation } from '../services/conversations';

export function useOrbitChat(authHeaders: () => Record<string, string>, authenticated: boolean, embeddedConversationId?: string) {
    const [params, setParams] = useSearchParams();
    const request = usePageRequest(monitoredFetch);
    const location = useLocation(), currentLocation = useRef(location);
    currentLocation.current = location;
    const { conversations, setConversations, listError, refreshConversations } = useConversationList();
    const [error, setError] = useState('');
    // A confirmed deletion may select another conversation before the user sees this warning.
    const [operationNotice, setOperationNotice] = useState('');
    useEffect(() => { setOperationNotice(''); }, [request]);
    const [submitting, setSubmitting] = useState(false);
    const [creating, setCreating] = useState(false);
    const creatingRef = useRef(false);
    const [mutating, setMutating] = useState(false);
    const mutatingRef = useRef(false);
    const submittingRef = useRef(false);
    // Keep a draft's request number across conversation switches, scoped
    // to this page request lifetime. Never persist message bodies here.
    const pendingSubmissions = useMemo(() => new Map<string, {
        signature: string;
        id: string;
        notice?: string;
    }>(), [request]);
    const cid = embeddedConversationId ?? params.get('conversation') ?? '';
    const current = useRef(cid);
    current.current = cid;
    const api = useCallback(async (path: string, method = 'GET', body?: unknown) => {
        const res = await monitoredFetch(path, { method, headers: { ...authHeaders(), 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(20000) });
        const data = await res.json();
        if (!res.ok)
            throw new Error(data.error || '操作失败');
        return data;
    }, [authHeaders]);
    const select = useCallback((id: string, replace = false) => {
        current.current = id;
        // A shared first read can span navigation between two note links.
        const { search, state } = currentLocation.current;
        const next = new URLSearchParams(search);
        if (next.has('conversation') && next.get('conversation') !== id) next.delete('message');
        next.set('conversation', id);
        setParams(next, { state, replace });
    }, [setParams]);
    const markRead = useCallback((id: string, observedAt: string) =>
        api(`/api/orbit/conversations/${encodeURIComponent(id)}/read`, 'POST', { observedAt }), [api]);
    const { history, acceptPlan, requests, setRequests, refresh, refreshError, setRefreshError, retryTimeline, historyReady, lastRead,
        invalidateReads, resetTimeline, nextBefore, loadOlder, loadingOlder, olderError } =
        useChatTimeline({ cid, authenticated, current, mutating: mutatingRef, refreshConversations, markRead });
    const streamId=requests.find(r=>r.state==='running')?.id||requests.find(r=>r.state==='queued')?.id;
    useEffect(()=>{
        if(!authenticated||!cid||!streamId)return;
        const controller=new AbortController();
        void (async()=>{try{const res=await fetch(`/api/orbit/requests/${encodeURIComponent(streamId)}/events`,{headers:authHeaders(),signal:controller.signal});if(!res.ok||!res.body)return;const reader=res.body.getReader(),decoder=new TextDecoder();let pending='';try{for(;;){const {done,value}=await reader.read();if(done)break;pending=(pending+decoder.decode(value,{stream:true})).replace(/\r\n/g,'\n');let i;while((i=pending.indexOf('\n\n'))>=0){const frame=pending.slice(0,i);pending=pending.slice(i+2);const line=frame.split('\n').find(l=>l.startsWith('data: '));if(line&&current.current===cid){const row=JSON.parse(line.slice(6));setRequests(old=>old.map(r=>r.id===row.id?row:r));}}}}finally{await reader.cancel();}if(!controller.signal.aborted)await refresh();}catch{/* Existing authenticated polling recovers dropped streams. */}})();
        return()=>controller.abort();
    },[authenticated,cid,streamId,authHeaders,refresh]);
    const [retryingList, setRetryingList] = useState(false);
    const retryConversations = useCallback(async () => {
        if (!authenticated) return;
        setRetryingList(true);
        try {
            const rows = await refreshConversations();
            // Filling in a missing conversation belongs to the incoming link.
            // Pushing again would make Back select the same default indefinitely.
            if (rows && embeddedConversationId === undefined && !current.current && !creatingRef.current) {
                select(defaultConversation(rows).id, true);
            }
        } finally {
            setRetryingList(false);
        }
    }, [authenticated, embeddedConversationId, refreshConversations, select]);
    useReconnectRead(authenticated && !!listError && !retryingList, retryConversations);
    useEffect(() => {
        // An already selected conversation starts its own timeline poll.
        // A slow first read must not supersede an explicit new conversation.
        // If creation fails, resume the default selection from the list.
        if (!cid && embeddedConversationId === undefined && !creating) void retryConversations();
    }, [cid, embeddedConversationId, creating, retryConversations]);
    useEffect(() => {
        if (!authenticated || !cid) return;
        const pending = pendingSubmissions.get(cid);
        setError(pending?.notice || '');
        if (pending) pending.notice = undefined;
    }, [authenticated, cid, pendingSubmissions]);
    const create = useCallback(async (scopeScheduleId?: string, title?: string, openAfterDiscard?: (select: () => void) => void) => {
        if (creatingRef.current || mutatingRef.current) return;
        creatingRef.current = true;
        setCreating(true);
        try {
            setError('');
            const origin = current.current;
            const created = await createConversation(request, { scopeScheduleId, title });
            if (created.id === origin || conversations.some(row => row.id === created.id)) throw unknownWrite();
            await refreshConversations(true);
            // A slow refresh must not take the user back to a page they left.
            request.assertCurrent();
            if (current.current !== origin) return;
            if (openAfterDiscard) openAfterDiscard(() => select(created.id));
            else select(created.id);
        } finally {
            creatingRef.current = false;
            setCreating(false);
        }
    }, [request, refreshConversations, select, conversations]);
    const send = useCallback(async (text: string, body: Record<string, unknown>, onRequestId?: (id: string) => void) => {
        if (creatingRef.current || mutatingRef.current || current.current !== cid) return false;
        if (!cid)
            throw new Error('请先选择一个对话');
        if (submittingRef.current)
            return false;
        submittingRef.current = true;
        setSubmitting(true);
        try {
            const old = pendingSubmissions.get(cid);
            const signature = JSON.stringify([text, body]);
            const id = old?.signature === signature ? old.id : crypto.randomUUID();
            const pending = { id, signature };
            pendingSubmissions.set(cid, pending);
            onRequestId?.(id);
            setError('');
            try {
                await submitMessageRequest(request, { ...body, text, requestId: id, conversationId: cid });
            } catch (cause) {
                if (current.current === cid) throw cause;
                // Don't show the previous conversation's error on a new one.
                const notice = cause instanceof Error ? cause.message : '发送失败，请重试。';
                pendingSubmissions.set(cid, { ...pending, notice });
                return false;
            }
            pendingSubmissions.delete(cid);
            // An accepted request stays accepted even if the subsequent status read fails.
            try { await refresh(); } catch { setRefreshError('消息已加入队列，状态暂时无法刷新；正在重新连接…'); }
            return true;
        }
        finally {
            submittingRef.current = false;
            setSubmitting(false);
        }
    }, [request, cid, refresh, pendingSubmissions, setRefreshError]);
    const continuationIds=useRef(new Map<string,string>());
    const action = useCallback(async (id: string, verb: 'cancel' | 'retry' | 'continue') => {
        let requestId=continuationIds.current.get(id);
        if(verb==='continue'&&!requestId){requestId=crypto.randomUUID();continuationIds.current.set(id,requestId);}
        await api(`/api/orbit/requests/${encodeURIComponent(id)}/${verb}`, 'POST', verb==='continue'?{requestId}:{});
        try{await refresh();}catch{setRefreshError('操作已接受，状态正在重新连接…');}
    }, [api, refresh]);
    const rename = useCallback(async (title: string, id = cid) => {
        await renameConversation(request, id, title);
        await refreshConversations(true);
    }, [request, cid, refreshConversations]);
    const reportCleanup = useCallback((id: string, result: '对话已删除' | '历史已清空') => {
        const row = conversations.find(item => item.id === id);
        const title = row?.is_main ? 'Orbit（主对话）' : row?.title;
        const subject = title ? `“${title}”` : '所选';
        setOperationNotice(`${subject}${result}，部分附件文件清理失败，请联系管理员检查存储权限。`);
    }, [conversations]);
    const remove = useCallback(async (id=cid) => {
        if (mutatingRef.current || creatingRef.current || submittingRef.current) throw new Error('请等待当前操作结束');
        mutatingRef.current = true; setMutating(true); invalidateReads();
        try {
            const result = await removeConversationContent(request, id, 'conversation');
            if (result.attachmentCleanupPending) reportCleanup(id, '对话已删除');
            pendingSubmissions.delete(id);
            const remaining = conversations.filter(c => c.id !== id);
            setConversations(remaining);
            if (current.current === id && remaining.length) select(defaultConversation(remaining).id);
            await refreshConversations(true);
        } finally { mutatingRef.current = false; setMutating(false); }
    }, [request, cid, conversations, refreshConversations, select, invalidateReads, pendingSubmissions, reportCleanup]);
    const clear = useCallback(async (id: string, onCleared: () => void) => {
        if (!id || mutatingRef.current || creatingRef.current || submittingRef.current) throw new Error('请等待当前操作结束');
        mutatingRef.current = true; setMutating(true); invalidateReads();
        try {
            const result = await removeConversationContent(request, id, 'history');
            if (result.attachmentCleanupPending) reportCleanup(id, '历史已清空');
            pendingSubmissions.delete(id);
            if (current.current === id) {
                resetTimeline();
                onCleared();
            }
        } finally { mutatingRef.current = false; setMutating(false); }
        try { await refresh(); } catch { setRefreshError('历史已清空，状态暂时无法刷新；正在重新连接…'); }
    }, [request, refresh, invalidateReads, resetTimeline, pendingSubmissions, reportCleanup]);
    const reminderAction=useCallback(async(id:string,action:string)=>{await api(`/api/orbit/reminders/${encodeURIComponent(id)}/${action}`,'POST',{});await refresh();},[api,refresh]);
    return { cid, conversations, listError, retryConversations, reviewConversations: () => refreshConversations(true), requests, history, acceptPlan, historyReady, retryTimeline, lastRead, olderError, nextBefore, loadingOlder, loadOlder,
        error: [error, operationNotice].filter(Boolean).join(' '), refreshError, setError, setOperationNotice,
        dismissError: () => { setError(''); setOperationNotice(''); },
        submitting, creating, mutating, select, create, send, action, rename, remove, clear, reminderAction, refresh };
}
