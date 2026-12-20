import { Router, type ErrorRequestHandler, type Request, type RequestHandler, type Response } from 'express';
import { admitRequest, MaintenanceError, maintenanceStatus } from './maintenance.js';

const admission = Symbol('orbit-request-writer');
type ManagedRequest = Request & { [admission]?: ReturnType<typeof admitRequest> };
const controlPaths = /^\/api\/(?:admin\/(?:maintenance|backups(?:\/restore)?|users\/[^/]+\/clear-data|account-operations\/[^/]+\/cleanup)|backups\/(?:export|inspect|restore))\/?$/i;
const adminDelete = /^\/api\/admin\/users\/[^/]+\/?$/i;
const readPaths = /^\/api\/(?:health|ready|admin\/(?:maintenance|users|invite-codes|account-operations\/[^/]+|backups(?:\/(?:restore\/)?[^/]+)?)|logs(?:\/export)?|system\/(?:status|tasks|errors|deployments|daily-report-status|reminder-status|performance|events)|auth\/me|operations\/(?:ai-plan|ai-import)\/[^/]+|orbit\/requests\/[^/]+\/events)\/?$/i;

export function maintenanceResponse(res: Response) {
  if (!res.headersSent && !res.destroyed) {
    const { state, failure } = maintenanceStatus();
    res.set('Cache-Control', 'no-store').set('Retry-After', '5').status(503).json({
      error: 'Orbit 正在维护，请稍后重试', code: 'ORBIT_MAINTENANCE', state, ...(failure ? { failure } : {}),
    });
  }
}

export const gateWriters: RequestHandler = (request, res, next) => {
  const req = request as ManagedRequest;
  // Express may dispatch HEAD through a GET handler. Only known safe reads
  // bypass writer admission; several existing GET endpoints perform writes.
  if (['GET', 'HEAD'].includes(req.method) && readPaths.test(req.path)) return next();
  if ((req.method === 'POST' && controlPaths.test(req.path)) || (req.method === 'DELETE' && adminDelete.test(req.path))) return next();
  if (!/^\/(?:api|oauth|mcp|dot)(?:\/|$)/i.test(req.path)) return next();
  try { req[admission] = admitRequest(); }
  catch (error) {
    if (error instanceof MaintenanceError) { maintenanceResponse(res); return; }
    return next(error);
  }
  const accepted = req[admission];
  const finish = () => {
    res.off('finish', finish);
    res.off('close', finish);
    accepted.finish();
  };
  res.once('finish', finish);
  res.once('close', finish);
  next();
};

export const maintenanceErrors: ErrorRequestHandler = (error, _req, res, next) => {
  if (error instanceof MaintenanceError) { maintenanceResponse(res); return; }
  next(error);
};

function track(handler: RequestHandler): RequestHandler {
  return (request, res, next) => {
    const req = request as ManagedRequest;
    try {
      const invoke = () => handler(req, res, next);
      const result: unknown = req[admission] ? req[admission].invoke(invoke) : invoke();
      // Express 4 does not wait for a returned Promise. Retain the writer until
      // the handler settles, even if its client has already disconnected.
      if (result && typeof (result as { then?: unknown }).then === 'function') void Promise.resolve(result).catch(next);
    } catch (error) { next(error); }
  };
}

export function writerRouter(...args: Parameters<typeof Router>): ReturnType<typeof Router> {
  const router = Router(...args);
  // Route registration goes through the public route() API, including the
  // standard router.get/post shorthands. Router middleware used
  // here only authenticates or parses input before the tracked leaf.
  const register = router.route.bind(router);
  router.route = ((path: Parameters<typeof router.route>[0]) => {
    const route = register(path);
    for (const method of ['get', 'head', 'post', 'put', 'patch', 'delete', 'options', 'all'] as const) {
      const add = route[method].bind(route) as (...handlers: RequestHandler[]) => unknown;
      route[method] = ((...handlers: RequestHandler[]) => add(...handlers.flat(Infinity).map(track))) as typeof route[typeof method];
    }
    return route;
  }) as typeof router.route;
  return router;
}

// Runtime authentication and role middleware are synchronous. Recheck them
// once admitted writers have drained, before an exclusive control performs work.
export function reauthorize(req: Request, res: Response, authenticate: RequestHandler, requireAdmin?: RequestHandler): boolean {
  let allowed = false;
  const next = () => { allowed = true; };
  authenticate(req, res, () => {
    if (requireAdmin) requireAdmin(req, res, next);
    else next();
  });
  return allowed;
}
