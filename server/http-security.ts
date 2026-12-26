import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { publicDigestUrl } from './digest-v2-contract.js';

export function isCredentialImportSecure(req: {
  secure: boolean; hostname: string; headers: Request['headers']; socket: { remoteAddress?: string };
}): boolean {
  if (req.secure) return true;
  const loopback = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress || '');
  // A same-host TLS proxy must overwrite X-Forwarded-Proto. Never trust this
  // header from remote peers, even when Node's port is directly reachable.
  if (!loopback) return false;
  const protocol = req.headers['x-forwarded-proto'];
  if (protocol !== undefined) return protocol === 'https';
  return ['127.0.0.1', 'localhost', '[::1]'].includes(req.hostname)
    && !req.headers['x-forwarded-for'] && !req.headers['x-forwarded-host'] && !req.headers.forwarded;
}

interface RateRule {
  name: string;
  limit: number;
  windowMs: number;
  matches: (request: Pick<Request, 'path' | 'method'>) => boolean;
}

interface Bucket {
  count: number;
  resetAt: number;
}

const rules: RateRule[] = [
  { name: 'password-change', limit: 20, windowMs: 15 * 60_000, matches: req => req.method === 'POST' && req.path === '/api/auth/change-password' },
  { name: 'verification-email', limit: 5, windowMs: 15 * 60_000, matches: req => req.method === 'POST' && req.path === '/api/auth/send-register-code' },
  { name: 'authentication', limit: 20, windowMs: 15 * 60_000, matches: req => req.method === 'POST' && ['/api/auth/login', '/api/auth/register'].includes(req.path) },
  { name: 'invite-code-rotation', limit: 10, windowMs: 60 * 60_000, matches: req => req.method === 'POST' && /^\/api\/admin\/invite-codes\/(admin|user)\/rotate$/.test(req.path) },
  { name: 'outbound-email', limit: 5, windowMs: 60 * 60_000, matches: req => req.method === 'POST' && ['/api/action-center/send-email', '/api/cycle-reminders/test-email'].includes(req.path) },
  { name: 'ai', limit: 30, windowMs: 60_000, matches: req => req.method === 'POST' && ['/api/ai-chat','/api/home/recommendations','/api/ai/imports/parse','/api/verify-api-key'].includes(req.path) },
  { name: 'ai-queue', limit: 60, windowMs: 60_000, matches: req => req.method === 'POST' && /^\/api\/orbit\/requests(?:\/[^/]+\/(?:retry|continue))?$/.test(req.path) },
  { name: 'byok-provider', limit: 30, windowMs: 60_000, matches: req => /^\/api\/orbit\/byok\/[^/]+\/(?:models|test)$/.test(req.path) || req.path === '/api/orbit/providers/probe' },
  { name: 'backup', limit: 20, windowMs: 60 * 60_000, matches: req => req.path.startsWith('/api/backups/') || req.path.startsWith('/api/admin/backups/') || req.path === '/api/admin/backups' },
  { name: 'checkin-upload', limit: 20, windowMs: 60_000, matches: req => req.method === 'POST' && /^\/api\/checkin\/photos\/?$/i.test(req.path) },
  { name: 'checkin', limit: 150, windowMs: 60_000, matches: req => req.path.toLowerCase().startsWith('/api/checkin/') },
  { name: 'attachment-upload', limit: 60, windowMs: 60_000, matches: req => req.method === 'POST' && (
    /^\/api\/(?:completions\/[^/]+\/attachments|orbit\/conversations\/[^/]+\/attachments|library\/experience-sessions\/[^/]+\/images)$/.test(req.path)
    || ['/api/note-items/images', '/api/orbit/profile/avatar'].includes(req.path)) },
  { name: 'export', limit: 30, windowMs: 60 * 60_000, matches: req => req.method === 'GET' && req.path.startsWith('/api/exports/') },
  { name: 'weather', limit: 60, windowMs: 60_000, matches: req => req.method === 'GET' && req.path.startsWith('/api/weather/') },
  { name: 'daily-report-token', limit: 20, windowMs: 60 * 60_000, matches: req => ['POST', 'DELETE'].includes(req.method) && req.path === '/api/integrations/daily-report-token' },
  { name: 'daily-report', limit: 120, windowMs: 60_000, matches: req => ['/api/integrations/daily-report/agenda', '/api/integrations/daily-report/mail', '/api/integrations/daily-report/reports'].includes(req.path) || req.path.startsWith('/api/integrations/daily-report/reports/') },
  { name: 'work-media-probe', limit: 40, windowMs: 15 * 60_000, matches: req => req.method === 'PUT' && req.path.startsWith('/api/internal/work-media-probe/') },
  { name: 'daily-report-manual-send', limit: 5, windowMs: 60 * 60_000, matches: req => req.method === 'POST' && /^\/api\/daily-reports\/\d{4}-\d{2}-\d{2}\/send$/.test(req.path) },
  { name: 'user-mail-account', limit: 20, windowMs: 60 * 60_000, matches: req => req.path.startsWith('/api/user-mail-account') },
  { name: 'caldav-manual-bridge', limit: 30, windowMs: 60_000, matches: req => req.path.startsWith('/api/integrations/caldav/') },
  { name: 'oauth-registration', limit: 20, windowMs: 60 * 60_000, matches: req => req.method === 'POST' && req.path === '/oauth/register' },
  { name: 'oauth-token', limit: 60, windowMs: 15 * 60_000, matches: req => req.method === 'POST' && req.path === '/oauth/token' },
  { name: 'oauth-authorization-login', limit: 20, windowMs: 15 * 60_000, matches: req => req.method === 'POST' && req.path === '/oauth/authorize/login' },
  { name: 'oauth-revoke', limit: 60, windowMs: 60 * 60_000, matches: req => req.method === 'POST' && req.path === '/oauth/revoke' },
  { name: 'daily-report-cloud-mcp', limit: 120, windowMs: 60_000, matches: req => req.method === 'POST' && /^\/mcp(?:\/dot)?\/?$/i.test(req.path) },
];

export class InMemoryRateLimitStore {
  private readonly buckets = new Map<string, Bucket>();

  consume(key: string, limit: number, windowMs: number, now = Date.now()): { allowed: boolean; remaining: number; resetAt: number } {
    let bucket = this.buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + windowMs };
      this.buckets.set(key, bucket);
    }
    bucket.count += 1;
    if (this.buckets.size > 10_000) {
      for (const [candidate, value] of this.buckets) {
        if (value.resetAt <= now) this.buckets.delete(candidate);
      }
      for (const candidate of this.buckets.keys()) {
        if (this.buckets.size <= 8_000) break;
        this.buckets.delete(candidate);
      }
    }
    return {
      allowed: bucket.count <= limit,
      remaining: Math.max(0, limit - bucket.count),
      resetAt: bucket.resetAt,
    };
  }
}

export function createApiRateLimiter(store = new InMemoryRateLimitStore()): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    const route = { method: req.method, path: req.path.toLowerCase().replace(/\/$/, '') };
    const rule = rules.find(candidate => candidate.matches(route));
    if (!rule) return next();
    const result = store.consume(`${rule.name}:${req.ip}`, rule.limit, rule.windowMs);
    res.setHeader('X-RateLimit-Limit', String(rule.limit));
    res.setHeader('X-RateLimit-Remaining', String(result.remaining));
    res.setHeader('X-RateLimit-Reset', String(Math.ceil(result.resetAt / 1000)));
    if (!result.allowed) {
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil((result.resetAt - Date.now()) / 1000))));
      return res.status(429).json({ error: '请求过于频繁，请稍后再试' });
    }
    next();
  };
}

export function securityHeaders(isProduction: boolean): RequestHandler {
  return (_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    if (isProduction) {
      let digestImageOrigin = '';
      const configured = process.env.DIGEST_R2_PUBLIC_ORIGIN || '';
      if (process.env.DIGEST_V2_ENABLED === 'true' && /^https:\/\/[a-z0-9.-]+\/?$/i.test(configured) && publicDigestUrl(configured)) {
        const url = new URL(configured);
        if (process.env.DIGEST_R2_ENV === 'test' || !url.hostname.endsWith('.r2.dev')) digestImageOrigin = ' ' + url.origin;
      }
      res.setHeader('Content-Security-Policy', [
        "default-src 'self'",
        "base-uri 'self'",
        "frame-ancestors 'none'",
        // OAuth consent is posted locally and then redirected to ChatGPT's
        // connector callback. Keep the allowlist narrow to the callback origin.
        "form-action 'self' https://chatgpt.com",
        "object-src 'none'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob:" + digestImageOrigin,
        "font-src 'self' data:",
        "connect-src 'self'",
      ].join('; '));
    }
    next();
  };
}
