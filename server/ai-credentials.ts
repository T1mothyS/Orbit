import { runAdmittedContinuation } from './runtime/maintenance.js';
import { unstable_v2_createSession } from '@tencent-ai/agent-sdk';
import * as dbModule from './db.js';
import { buildCodeBuddyEnv } from './codebuddy-env.js';
import { createModelService } from './model-service.js';
import * as db from './db.js';
import { resolveCodeBuddyCredentialInfo } from './ai-credential-source.js';
import { authorizationChanged, modelAuthorization } from './ai-authorization.js';
import { workBuddyModel } from './ai-provider-contract.js';
import {withVerifiedCapabilities,capabilityCredentialVersion} from './ai-model-capabilities.js';

export { resolveCodeBuddyCredentialInfo, type ResolvedCodeBuddyCredential } from './ai-credential-source.js';

export const defaultModel = "glm-5.1";
export const modelService = createModelService<any>({
  ttlMs: 30 * 60 * 1000,
  timeoutMs: 30 * 1000,
  onCloseError: error => console.error('[Models] 关闭 SDK Session 失败:', error),
});

export function workBuddyVersion(userId: string, saved: dbModule.DbUserApiKey) {
  const source = saved.user_id === userId ? 'personal' : 'admin-shared';
  return capabilityCredentialVersion(JSON.stringify([source, saved.user_id, saved.id, saved.updated_at]));
}

export async function getAvailableModels(
  userId: string,
  credential: dbModule.DbUserApiKey,
  forceRefresh = false,
) {
  const version = workBuddyVersion(userId, credential);
  const authorization = modelAuthorization(userId, 'workbuddy', 'workbuddy', '', version);
  const check = () => {
    const current = resolveCodeBuddyCredential(userId);
    if (!current || workBuddyVersion(userId, current) !== version ||
        modelAuthorization(userId, 'workbuddy', 'workbuddy', '', version) !== authorization) throw authorizationChanged();
  };
  check();
  const directory = await modelService.load({
    userId,
    credentialVersion: authorization,
    forceRefresh,
    createSession: () => {
      const session=unstable_v2_createSession({cwd:process.cwd(),env:buildCodeBuddyEnv(credential)});
      return {close:()=>session.close(),getAvailableModels:async()=>{
        const models=await session.getAvailableModels();
        check();
        // Experimental capability lookup must never break the existing model list.
        let raw:Record<string,any>[]=[];let timer:ReturnType<typeof setTimeout>|undefined;try{raw=await Promise.race([runAdmittedContinuation(() => session.getAvailableModelsRaw()),new Promise<Record<string,any>[]>(resolve=>{timer=setTimeout(()=>resolve([]),3000);})]);}catch{}finally{clearTimeout(timer);}
        check();
        return models.map(model=>({...model,orbit:withVerifiedCapabilities(userId,workBuddyModel({...model,...raw.find(r=>r.id===model.modelId)}),capabilityCredentialVersion(credential.api_key+'\0'+credential.updated_at))}));
      }};
    },
  });
  check();
  return directory;
}

export function resolveCodeBuddyCredential(userId: string): dbModule.DbUserApiKey | undefined {
  return resolveCodeBuddyCredentialInfo(userId)?.credential;
}

export function getMissingCodeBuddyCredentialMessage(userId: string): string {
  const user = db.getUserById(userId);
  return user?.admin_shared_api_enabled
    ? '管理员共享 API 暂不可用，请联系管理员配置管理员 API Key'
    : '未配置个人 API Key，请在设置中保存当前账号的凭据';
}

export function resolveAiImportCredential(userId: string): { apiKey: string; baseUrl?: string | null; model: string } | null {
  const credential = resolveCodeBuddyCredential(userId);
  return credential ? {
    apiKey: credential.api_key,
    baseUrl: credential.base_url,
    model: db.getUserPreferredModel(userId, defaultModel),
  } : null;
}
