import { writerRouter as Router } from '../runtime/http-writers.js';
import { type RequestHandler,type Response } from 'express';
import { chatGPTStatus,importChatGPTCredential,disconnectChatGPT,chatGPTOwner } from '../chatgpt-connection.js';
import { chatGPTModels } from '../ai-provider-chatgpt.js';
import { loadSecret } from '../orbit-credential-vault.js';
import type { ChatGPTCredential } from '../chatgpt-oauth.js';
import {resolveCodeBuddyCredential,modelService} from '../ai-credentials.js';
import {recordVerifiedCapability,capabilityCredentialVersion} from '../ai-model-capabilities.js';
import {probeCapability} from '../ai-capability-probe.js';
import {isCredentialImportSecure} from '../http-security.js';
import { isAiProvider, isByokProvider } from '../../src/utils/ai-selection.js';
import { byokModels, byokStatus } from '../ai-provider-byok.js';
import { isOfficialGemini, AI_PROVIDER_CATALOG, defaultAiEndpoint } from '../ai-provider-catalog.js';
import { AiConnectionError, deleteAiConnection, getLegacyConnection, saveAiConnection, storedAiRouting } from '../ai-connection-store.js';
import { connectionModels, connectionVersion, getAiRouting, invokeAi, listAiConnections, saveAiRouting, targetForLegacy, resolveAiTarget, legacySelectionForTarget } from '../ai-service.js';
import { AiExecutionError, aiErrorInfo } from '../ai-execution.js';
import { getAiSelection, getHomePreferences, setAiSelection, setHomePreferences } from '../orbit-store.js';
import { parseAiTarget } from '../../src/utils/ai-selection.js';
import { invalidateHomeCache } from '../home.js';

async function withClientConnection(res: Response, run: (controller: AbortController, officialGemini: () => void) => Promise<void>) {
  const controller = new AbortController();
  const abort = () => { if (!res.writableEnded) controller.abort(); };
  let timer = setTimeout(() => controller.abort(), 60_000);
  const officialGemini = () => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(), 125_000);
  };
  res.on('close', abort);
  try {
    if (res.destroyed) abort();
    controller.signal.throwIfAborted();
    await run(controller, officialGemini);
  } finally {
    clearTimeout(timer);
    res.off('close', abort);
  }
}

export function createAiProvidersRouter({authenticate}:{authenticate:RequestHandler}) {
  const app=Router();
  app.use(['/api/orbit/ai-connections', '/api/orbit/ai-routing'], (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  const safe=(fn:(req:any,res:any)=>Promise<any>|any)=>(req:any,res:any)=>{
    res.setHeader('Cache-Control','no-store');
    return Promise.resolve().then(()=>fn(req,res)).catch(e=>{
      if (!res.destroyed && !res.headersSent) {
        const status = e instanceof AiConnectionError ? e.status
          : e instanceof AiExecutionError ? (e.code === 'AUTH' ? 401 : e.code === 'NETWORK' ? 502 : 400) : 400;
        res.status(status).json(e instanceof AiExecutionError ? { error: aiErrorInfo(e).message, code: e.code } : { error: e.message || 'Provider 操作失败' });
      }
    });
  };
  app.get('/api/orbit/chatgpt',authenticate,safe((req,res)=>res.json(chatGPTStatus(req.user.userId))));
  app.post('/api/orbit/chatgpt/import',authenticate,safe(async(req,res)=>{if(!isCredentialImportSecure(req))return res.status(400).json({error:'导入凭据必须通过 HTTPS 或本机 loopback'});res.json(await importChatGPTCredential(req.user.userId,req.body));}));
  app.get('/api/orbit/chatgpt/registration',authenticate,safe((req,res)=>{if(!chatGPTOwner(req.user.userId))return res.status(403).json({error:'无权访问此连接'});const c=loadSecret<ChatGPTCredential>('chatgpt',req.user.userId);if(!c)throw new Error('还没有注册记录');res.json({client_id:c.client_id,issuer:c.issuer,subject:c.subject,email:c.email});}));
  app.post('/api/orbit/chatgpt/disconnect',authenticate,safe(async(req,res)=>res.json(await disconnectChatGPT(req.user.userId))));
  app.get('/api/orbit/chatgpt/models',authenticate,safe(async(req,res)=>res.json({models:await chatGPTModels(req.user.userId)})));
  const byok = (req: any) => {
    const id = req.params.provider;
    if (!isByokProvider(id)) throw new Error('未知模型服务');
    return { id, userId: req.user.userId as string };
  };
  const remove = (userId: string, id: string, legacySlot?: string) => {
    const result = deleteAiConnection(userId, id, getAiRouting(userId));
    if (legacySlot) {
      if (getAiSelection(userId)?.provider === legacySlot) setAiSelection(userId, null);
      const home = getHomePreferences(userId);
      if (home.selection?.provider === legacySlot) setHomePreferences(userId, { ...home, selection: null });
    }
    invalidateHomeCache(userId);
    return result;
  };
  app.get('/api/orbit/byok/:provider', authenticate, safe((req,res) => {
    const { id, userId } = byok(req);
    res.json(byokStatus(userId, id));
  }));
  app.put('/api/orbit/byok/:provider', authenticate, safe(async (req,res) => {
    if (!isCredentialImportSecure(req)) return res.status(400).json({ error: '配置凭据必须通过 HTTPS 或本机连接' });
    const { id, userId } = byok(req);
    const input = id === 'openai_compatible' ? req.body : { ...req.body, name: undefined, baseUrl: defaultAiEndpoint(id) };
    await saveAiConnection(userId, input, undefined, id);
    invalidateHomeCache(userId);
    res.json(byokStatus(userId, id));
  }));
  app.delete('/api/orbit/byok/:provider', authenticate, safe((req,res) => {
    const { id, userId } = byok(req);
    const connection = getLegacyConnection(userId, id);
    if (connection) remove(userId, connection.id, id);
    res.json(byokStatus(userId, id));
  }));
  const models = (refresh: boolean) => safe((req,res) => withClientConnection(res, async ({ signal }) => {
    const { id, userId } = byok(req);
    const status = byokStatus(userId, id);
    const directory = await byokModels(userId, id, refresh, signal);
    signal.throwIfAborted();
    res.json({ models: directory, defaultModel: status.defaultModel });
  }));
  app.get('/api/orbit/byok/:provider/models', authenticate, models(false));
  app.post('/api/orbit/byok/:provider/models', authenticate, models(true));
  app.post('/api/orbit/byok/:provider/test', authenticate, safe((req,res) => withClientConnection(res, async (controller, officialGemini) => {
    const { id, userId } = byok(req);
    const status = byokStatus(userId, id);
    const model = status.defaultModel || (await byokModels(userId, id, false, controller.signal))[0]?.id;
    if (!model) throw new Error('服务没有可测试的模型，请填写模型 ID');
    if (isOfficialGemini(id, status.baseUrl)) officialGemini();
    await invokeAi({ userId, feature: 'connection_test', target: targetForLegacy(userId, id, model), controller, instructions: 'This is a connection test. Reply only with OK.',
      input: [{ type: 'text', text: 'OK?' }] });
    controller.signal.throwIfAborted();
    res.json({ verified: true, model });
  })));
  const user = (req: any): string => req.user.userId;
  const requireSecure = (req: any) => {
    if (!isCredentialImportSecure(req)) throw new AiConnectionError('配置凭据必须通过 HTTPS 或本机连接');
  };
  const connections = '/api/orbit/ai-connections';
  app.get(connections, authenticate, safe((req,res) => res.json({ connections: listAiConnections(user(req)), providers: AI_PROVIDER_CATALOG })));
  app.post(connections, authenticate, safe(async (req,res) => {
    requireSecure(req);
    const connection = await saveAiConnection(user(req), req.body);
    invalidateHomeCache(user(req));
    res.status(201).json({ connection });
  }));
  app.put(connections + '/:id', authenticate, safe(async (req,res) => {
    requireSecure(req);
    const connection = await saveAiConnection(user(req), req.body, req.params.id);
    invalidateHomeCache(user(req));
    res.json({ connection });
  }));
  app.delete(connections + '/:id', authenticate, safe((req,res) => {
    const uid = user(req);
    const owned = listAiConnections(uid).find(item => item.id === req.params.id && !item.builtin);
    if (!owned) throw new AiConnectionError('AI 连接不存在或已删除', 404);
    res.json(remove(uid, owned.id, owned.legacySlot));
  }));
  const directory = (refresh: boolean) => safe((req,res) => withClientConnection(res, async ({ signal }) => {
    const connection = listAiConnections(user(req)).find(item => item.id === req.params.id);
    if (!connection) throw new AiConnectionError('AI 连接不存在或已删除', 404);
    const models = await connectionModels(user(req), connection.id, refresh, signal);
    signal.throwIfAborted();
    res.json({ models, defaultModel: connection.defaultModel });
  }));
  app.get(connections + '/:id/models', authenticate, directory(false));
  app.post(connections + '/:id/models', authenticate, directory(true));
  app.post(connections + '/:id/test', authenticate, safe((req,res) => withClientConnection(res, async (controller, officialGemini) => {
    const uid = user(req);
    const connection = listAiConnections(uid).find(item => item.id === req.params.id);
    if (!connection) throw new AiConnectionError('AI 连接不存在或已删除', 404);
    const model = typeof req.body?.modelId === 'string' ? req.body.modelId : connection.defaultModel ||
      (await connectionModels(uid, connection.id, false, controller.signal))[0]?.id;
    if (!model) throw new AiConnectionError('服务没有可测试的模型，请填写模型 ID');
    if (isOfficialGemini(connection.providerType, connection.baseUrl)) officialGemini();
    await invokeAi({ userId: uid, feature: 'connection_test', target: { connectionId: connection.id, modelId: model },
      controller, instructions: 'This is a connection test. Reply only with OK.', input: [{ type: 'text', text: 'OK?' }] });
    controller.signal.throwIfAborted();
    res.json({ verified: true, model });
  })));
  app.get('/api/orbit/ai-routing', authenticate, safe((req,res) => res.json({ ...getAiRouting(user(req)), configured: !!storedAiRouting(user(req)) })));
  app.put('/api/orbit/ai-routing', authenticate, safe((req,res) => {
    const uid = user(req);
    const routing = saveAiRouting(uid, req.body);
    const legacy = legacySelectionForTarget(uid, routing.default, getAiSelection(uid));
    if (legacy) setAiSelection(uid, legacy);
    const home = getHomePreferences(uid);
    const homeSelection = legacySelectionForTarget(uid, routing.overrides.home || routing.default, home.selection);
    if (homeSelection) setHomePreferences(uid, { ...home, selection: homeSelection });
    invalidateHomeCache(uid);
    res.json(routing);
  }));
  app.post('/api/orbit/providers/probe',authenticate,safe((req,res)=>withClientConnection(res, async controller => {
    const {provider,model,capability,connectionId}=req.body||{},uid=user(req);
    if(!['images','tools'].includes(capability))throw new Error('能力测试参数不正确');
    const target = connectionId ? parseAiTarget({ connectionId, modelId: model })
      : isAiProvider(provider) ? targetForLegacy(uid, provider, model) : undefined;
    if (!target) throw new Error('能力测试参数不正确');
    const selection = resolveAiTarget(uid, 'capability_probe', target);
    const adapter = { id: selection.provider, generate: (request: import('../ai-provider-contract.js').ProviderRequest) =>
      invokeAi({ ...request, feature: 'capability_probe', target, credentialVersion: selection.credentialVersion }) };
    await probeCapability(adapter,uid,model,capability,controller);
    controller.signal.throwIfAborted();
    if (connectionVersion(uid, target.connectionId) !== selection.credentialVersion) throw new Error('连接已变化，请重新验证');
    const credential = selection.provider === 'workbuddy' ? resolveCodeBuddyCredential(uid) : undefined;
    const version = credential ? capabilityCredentialVersion(credential.api_key+'\0'+credential.updated_at) : selection.credentialVersion;
    const builtin = selection.provider === 'workbuddy' || selection.provider === 'chatgpt';
    recordVerifiedCapability(uid,selection.provider,model,version,capability,builtin ? undefined : target.connectionId);
    modelService.invalidate(uid);
    res.json({verified:true});
  })));
  return app;
}
