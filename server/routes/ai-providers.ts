import { Router,type RequestHandler,type Response } from 'express';
import { chatGPTStatus,importChatGPTCredential,disconnectChatGPT,chatGPTOwner } from '../chatgpt-connection.js';
import { chatGPTModels } from '../ai-provider-chatgpt.js';
import { loadSecret } from '../orbit-credential-vault.js';
import type { ChatGPTCredential } from '../chatgpt-oauth.js';
import {chatGPTCapabilityVersion} from '../ai-provider-chatgpt.js';
import {resolveCodeBuddyCredential,modelService} from '../ai-credentials.js';
import {recordVerifiedCapability,capabilityCredentialVersion} from '../ai-model-capabilities.js';
import {probeCapability} from '../ai-capability-probe.js';
import {isCredentialImportSecure} from '../http-security.js';
import { isAiProvider, isByokProvider } from '../../src/utils/ai-selection.js';
import { byokModels, byokStatus, byokVersion, deleteByok, saveByok } from '../ai-provider-byok.js';
import { orbitAiProvider } from '../ai-provider-registry.js';
import { invalidateHomeCache } from '../home.js';

async function withClientConnection(res: Response, run: (controller: AbortController) => Promise<void>) {
  const controller = new AbortController();
  const abort = () => { if (!res.writableEnded) controller.abort(); };
  const timer = setTimeout(() => controller.abort(), 60_000);
  res.on('close', abort);
  try {
    if (res.destroyed) abort();
    controller.signal.throwIfAborted();
    await run(controller);
  } finally {
    clearTimeout(timer);
    res.off('close', abort);
  }
}

export function createAiProvidersRouter({authenticate}:{authenticate:RequestHandler}) {
  const app=Router();
  const safe=(fn:(req:any,res:any)=>Promise<any>|any)=>(req:any,res:any)=>{
    res.setHeader('Cache-Control','no-store');
    Promise.resolve().then(()=>fn(req,res)).catch(e=>{
      if (!res.destroyed && !res.headersSent) res.status(400).json({error:e.message||'Provider 操作失败'});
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
  app.get('/api/orbit/byok/:provider', authenticate, safe((req,res) => {
    const { id, userId } = byok(req);
    res.json(byokStatus(userId, id));
  }));
  app.put('/api/orbit/byok/:provider', authenticate, safe((req,res) => {
    if (!isCredentialImportSecure(req)) return res.status(400).json({ error: '配置凭据必须通过 HTTPS 或本机连接' });
    const { id, userId } = byok(req);
    const status = saveByok(userId, id, req.body);
    invalidateHomeCache(userId);
    res.json(status);
  }));
  app.delete('/api/orbit/byok/:provider', authenticate, safe((req,res) => {
    const { id, userId } = byok(req);
    deleteByok(userId, id);
    invalidateHomeCache(userId);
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
  app.post('/api/orbit/byok/:provider/test', authenticate, safe((req,res) => withClientConnection(res, async controller => {
    const { id, userId } = byok(req);
    const status = byokStatus(userId, id);
    const credentialVersion = byokVersion(userId, id);
    const model = status.defaultModel || (await byokModels(userId, id, false, controller.signal))[0]?.id;
    if (!model) throw new Error('服务没有可测试的模型，请填写模型 ID');
    await orbitAiProvider(id).generate({ userId, model, credentialVersion, controller, instructions: 'This is a connection test. Reply only with OK.',
      input: [{ type: 'text', text: 'OK?' }] });
    controller.signal.throwIfAborted();
    res.json({ verified: true, model });
  })));
  app.post('/api/orbit/providers/probe',authenticate,safe((req,res)=>withClientConnection(res, async controller => {
    const {provider,model,capability}=req.body||{},uid=req.user.userId;
    if(!isAiProvider(provider)||typeof model!=='string'||!model.trim()||model.length>200||!['images','tools'].includes(capability))throw new Error('能力测试参数不正确');
    const credential=resolveCodeBuddyCredential(uid);if(provider==='workbuddy'&&!credential)throw new Error('请先配置 WorkBuddy');if(provider==='chatgpt'&&!chatGPTStatus(uid).connected)throw new Error('请先连接 ChatGPT');
    const version = provider === 'chatgpt' ? chatGPTCapabilityVersion(uid) : provider === 'workbuddy' ? capabilityCredentialVersion(credential!.api_key+'\0'+credential!.updated_at) : byokVersion(uid, provider);
    if (!version) throw new Error('请先配置该模型服务');
    await probeCapability(orbitAiProvider(provider),uid,model,capability,controller);
    controller.signal.throwIfAborted();
    if((provider==='chatgpt'&&version!==chatGPTCapabilityVersion(uid)) || (isByokProvider(provider)&&version!==byokVersion(uid, provider)))throw new Error('连接已变化，请重新验证');
    recordVerifiedCapability(uid,provider,model,version,capability);modelService.invalidate(uid);res.json({verified:true});
  })));
  return app;
}
