import { canStartWriter, coordinateMaintenance, maintenanceStatus, runWriter, startManagedStorage } from './runtime/maintenance.js';
import { maintenanceErrors, maintenanceResponse } from './runtime/http-writers.js';
import { assertPersistenceReady } from './persistence.js';
import { sendOperationError } from './operation-service.js';
import type { ErrorRequestHandler } from 'express';
import { createHomeRouter } from './routes/home.js';
import { createCheckinRouter } from './routes/checkin.js';
import { recoverOrbitQueue, resumeOrbitQueue, setOrbitWorker } from './orbit-queue.js';
import { executeOrbitChat } from './ai-chat-command.js';
import { recoverExperienceRuns } from './experience-ai.js';
import { createExperienceRouter } from './routes/experience.js';
import { cleanupAiScheduleHistory } from './ai-history.js';
import { resolveAiImportCredential } from './ai-credentials.js';
import { createRetiredRouter } from './routes/retired.js';
import { createAiImportsRouter } from './routes/ai-imports.js';
import { createAiRouter } from './routes/ai.js';
import { createAiProvidersRouter } from './routes/ai-providers.js';
import {createOrbitAttachmentsRouter} from './routes/orbit-attachments.js';
import { createOrbitFeatureRouter } from './routes/orbit.js';
import { createProactiveJobs } from './orbit-proactive.js';
import { createAndroidPushRouter } from './routes/android-push.js';
import { createAndroidPushJobs } from './android-push.js';
import { createSystemRouter } from './routes/system.js';
import { observeOperation, systemAlertsEnabled } from './system-events.js';
import { performanceEnabled, recordPerformance, startPerformanceCollection, stopPerformanceCollection } from './performance-metrics.js';

import { createSchedulesRouter } from './routes/schedules.js';
import { createCaldavRouter } from './routes/caldav.js';
import { createRemindersRouter } from './routes/reminders.js';
import { createBackupsRouter } from './routes/backups.js';
import { createReportsPublishRouter } from './routes/reports-publish.js';
import { createMailAccountRouter } from './routes/mail-account.js';
import { createExportsRouter } from './routes/exports.js';
import { createCompletionsRouter } from './routes/completions.js';
import { createNotificationsRouter } from './routes/notifications.js';
import { createSuspendedTodosRouter } from './routes/suspended-todos.js';
import { createActionCenterRouter } from './routes/action-center.js';

import { createLogsRouter } from './routes/logs.js';
import { createAdminRouter } from './routes/admin.js';
import { createAccountsRouter } from './routes/accounts.js';
import { createSettingsRouter } from './routes/settings.js';

import { createReportsReadRouter } from './routes/reports-read.js';
import { createReportsPolicyRouter } from './routes/reports-policy.js';
import { createReportsTokenRouter } from './routes/reports-token.js';
import { createLibraryRouter } from './routes/library.js';
import { createNotesRouter } from './routes/notes.js';
import { createGuidesRouter } from './routes/guides.js';
import { createSearchRouter } from './routes/search.js';
import { createResearchRouter } from './routes/research.js';
import { createDigestV3Router } from './routes/digest-v3.js';
import { createStoreInitializer } from './runtime/stores.js';

import { createApp, registerSpaFallback } from './app.js';
import { createAuth } from './auth.js';
import { readRuntimeConfig } from './runtime/config.js';
import { createBackgroundJobs } from './runtime/jobs.js';

import path from "path";
import { fileURLToPath } from "url";
import * as dbModule from "./db.js";

import { getEmailConfigurationSummary } from "./email-service.js";

import { DAILY_REPORT_MEDIA_ROUTE, dailyReportMediaRoot } from './daily-report-media-service.js';

import { addLog } from './log-service.js';

import { createDailyReportCloudMcpRouter } from './daily-report-cloud-mcp.js';
import { createDailyReportCloudOAuthRouter, createIsolatedDot, dailyReportCloudIssuer } from './daily-report-cloud-auth.js';
import { createToolsApiRouter } from './protected-tools.js';
import { createProjectEvolutionRouter } from './project-evolution.js';
import { queryOne } from './database/connection.js';
import { getCompletion } from './activity-store.js';
import { releaseReadiness } from './release-readiness.js';
import pkg from '../package.json';

// 数据库实例（等待初始化后赋值）
let db: typeof dbModule;
let dbInitialized = false;
let inviteCodesInitialized = false;
export const runtimeConfig = readRuntimeConfig();
const { isProduction, JWT_SECRET, backgroundJobsEnabled } = runtimeConfig;
export const { signUserToken, authenticate, authenticatePage, pageIdentity, requireAdmin, setPageSessionCookie, setPageSessionFromBearer, clearPageSessionCookie } = createAuth({ secret: JWT_SECRET, isProduction, getUserById: id => db.getUserById(id) });

import {openDot} from './dot-window.js';
export function startDotWindow(){
  return openDot(wireDot,dailyReportCloudIssuer());
}
export function wireDot(ports: import('./dot-owner.js').DotPorts) {
  return createIsolatedDot(pageIdentity,ports);
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const app = createApp({
  isProduction, trustProxyHops: runtimeConfig.trustProxyHops, isReady: () => dbInitialized,
  authenticateBody: authenticate,
  ownsBodyTarget: (kind, userId, id) => {
    if (kind === 'completion') return !!getCompletion(id, userId);
    const table = { note: 'note_items', conversation: 'orbit_conversations', experience: 'library_experience_sessions' }[kind];
    return !!queryOne(`SELECT 1 FROM ${table} WHERE id=? AND user_id=?`, [id, userId]);
  },
  oauthRouter: createDailyReportCloudOAuthRouter(pageIdentity), mcpRouter: createDailyReportCloudMcpRouter(),
  media: { route: DAILY_REPORT_MEDIA_ROUTE, root: dailyReportMediaRoot(false) },
  staticPath: path.resolve(__dirname, '../dist'),
  observeOperation: systemAlertsEnabled() || performanceEnabled() ? (route, timing, id) => {
    if (canStartWriter()) runWriter(() => {
      recordPerformance(route, timing, id);
      observeOperation(route, timing, id);
    });
  } : undefined,
  protectedTools: { root: path.resolve(__dirname, '../protected-tools'), authenticatePage, isReady: () => dbInitialized },
});

// 日志 API
app.use(createLogsRouter({ authenticate, requireAdmin }));
app.use(createSystemRouter({ authenticate }));

app.use(createSearchRouter({ authenticate }));
app.use(createResearchRouter({ authenticate }));
app.use(createDigestV3Router({ authenticate }));

// 健康检查
app.get("/api/health", (req, res) => {
  res.json({ status: "ok", timestamp: new Date().toISOString(), maintenance: maintenanceStatus().state });
});
const applicationReadiness = releaseReadiness({
  version: pkg.version,
  manifestPath: path.resolve(__dirname, '../.release-manifest.json'),
  checkStore() {
    if (queryOne<{ ok: number }>('SELECT 1 AS ok')?.ok !== 1) throw new Error('Store probe failed');
  },
});
app.get('/api/ready', (req, res, next) => {
  if (!canStartWriter()) return maintenanceResponse(res);
  return applicationReadiness(req, res, next);
});

app.use(createGuidesRouter({ authenticate }));

// 日程 AI 模型配置按账号保存，避免一个用户修改后影响其他用户。
app.use(createSettingsRouter({ authenticate, JWT_SECRET }));

// 旧聊天接口允许客户端决定工作目录和工具权限，旧 AI 接口会跳过确认直接写入。
// 保留明确的 410 响应，避免旧客户端静默执行危险行为。
app.use(createRetiredRouter({ authenticate }));

setOrbitWorker(executeOrbitChat);
app.use(createAiRouter({ authenticate }));
app.use(createAiProvidersRouter({authenticate}));
app.use(createOrbitAttachmentsRouter({authenticate}));
app.use(createOrbitFeatureRouter({authenticate}));

app.use(createAccountsRouter({ authenticate, signUserToken, setPageSessionCookie, setPageSessionFromBearer, clearPageSessionCookie }));

app.use(createToolsApiRouter({ authenticate, root: path.resolve(__dirname, '../protected-tools') }));
app.use(createProjectEvolutionRouter({ authenticate, file: path.resolve(__dirname, '../project-evolution/generated.json') }));

app.use(createAdminRouter({ authenticate, requireAdmin }));

app.use(createActionCenterRouter({ authenticate, JWT_SECRET }));
app.use(createHomeRouter({ authenticate }));
app.use(createCheckinRouter({ authenticate }));

app.use(createNotesRouter({ authenticate }));

// ============= Library / 知识库 MVP =============

app.use(createExperienceRouter({ authenticate }));
app.use(createLibraryRouter({ authenticate }));

app.use(createSuspendedTodosRouter({ authenticate }));

app.use(createNotificationsRouter({ authenticate }));
app.use(createAndroidPushRouter({ authenticate, JWT_SECRET }));

app.use(createCompletionsRouter({ authenticate }));

app.use(createExportsRouter({ authenticate }));

app.use(createReportsTokenRouter({ authenticate }));

// 用户 QQ 邮箱配置只返回脱敏状态；授权码只在服务端加密保存，从不通过 API 返回。
app.use(createMailAccountRouter({ authenticate }));

app.use(createReportsPolicyRouter({ authenticate }));

// 登录后的日报页面只允许读取当前账号的数据。
app.use(createReportsReadRouter({ authenticate }));

app.use(createReportsPublishRouter({ authenticate }));

app.use(createBackupsRouter({ authenticate, requireAdmin }));

app.use(createRemindersRouter({ authenticate }));

app.use(createAiImportsRouter({ authenticate }));

app.use(createSchedulesRouter({ authenticate }));
app.use(createCaldavRouter({ authenticate }));

app.use(maintenanceErrors);
const persistenceErrors: ErrorRequestHandler = (error, _req, res, next) => {
  if (!sendOperationError(res, error)) next(error);
};
app.use(persistenceErrors);
if (isProduction) registerSpaFallback(app, path.resolve(__dirname, '../dist'));

const initializeStores = createStoreInitializer({
  config: runtimeConfig, onDatabaseReady: value => { db = value; },
  onInviteCodesReady: ready => { inviteCodesInitialized = ready; }, onReady: () => { dbInitialized = true; recoverOrbitQueue(); recoverExperienceRuns(); },
});

coordinateMaintenance({ verify: assertPersistenceReady, resumeQueue: resumeOrbitQueue });
let startup: Promise<void> | undefined;
export function initializeServer() {
  // A rejected startup may have modified in-memory stores. Start a new process
  // before attempting startup recovery again.
  return startup ??= startManagedStorage(initializeStores);
}

export const backgroundJobs = createBackgroundJobs({ isReady: () => dbInitialized, resolveAiImportCredential, cleanupAiScheduleHistory });
export const proactiveJobs=createProactiveJobs(()=>dbInitialized);
export const runtimeProactiveEnabled=runtimeConfig.proactiveJobsEnabled;
export const androidPushJobs=createAndroidPushJobs(()=>dbInitialized);
export const runtimeAndroidPushEnabled=process.env.ANDROID_PUSH_ENABLED==='true';
export const performanceCollection = { start: startPerformanceCollection, stop: stopPerformanceCollection };
export function logServiceStarted() {
  addLog('info', 'system', '启动配置已记录', { event: 'service_started', pid: process.pid, nodeVersion: process.version,
    backgroundJobsEnabled, appTimezone: process.env.APP_TIMEZONE || 'Asia/Shanghai',
    email: getEmailConfigurationSummary(), inviteCodesConfigured: inviteCodesInitialized });
}
