import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { RequestHandler } from 'express';

export function dotEnabled() {
  const env = process.env;
  if (env.ORBIT_DOT_LOCAL !== 'true' || env.APP_ENV !== 'development'
    || !['test','development'].includes(env.NODE_ENV || '') || env.BACKGROUND_JOBS_ENABLED !== 'false'
    || env.ORBIT_PROACTIVE_ENABLED === 'true' || env.ANDROID_PUSH_ENABLED === 'true'
    || Number(env.TRUST_PROXY_HOPS || 0) !== 0 || env.DIGEST_SHADOW_ONLY !== 'true'
    || env.DIGEST_V2_ENABLED !== 'true' || !env.DATA_DIR || !path.isAbsolute(env.DATA_DIR)) return false;
  try {
    const dir = env.DATA_DIR;
    const stat = fs.lstatSync(dir);
    return stat.isDirectory() && /^orbit-dot-[A-Za-z0-9_-]{6,64}$/.test(path.basename(dir))
      && path.dirname(fs.realpathSync.native(dir)) === fs.realpathSync.native(os.tmpdir())
      && (process.platform === 'win32' || (stat.uid === process.getuid!() && !(stat.mode & 0o077)))
      && /^https?:\/\/127\.0\.0\.1(?::\d+)?(?:\/|$)/.test(env.APP_URL || '');
  } catch { return false; }
}

export function checkDotStartup() {
  if (process.env.ORBIT_DOT_LOCAL === 'true' &&
    (!dotEnabled() || fs.readdirSync(process.env.DATA_DIR!).length !== 0)) throw new Error('DOT_FRESH_DIRECTORY_REQUIRED');
}

// Local entry only. Do not trust Express's resolved client IP or a reverse proxy.
export const guardDotListener: RequestHandler = (req,res,next) => {
  if (process.env.ORBIT_DOT_LOCAL !== 'true') return next();
  const origin = req.get('origin');
  if (!dotEnabled() || req.socket.remoteAddress !== '127.0.0.1' || req.socket.localAddress !== '127.0.0.1'
    || req.get('host') !== '127.0.0.1:'+req.socket.localPort
    || (origin && !/^https?:\/\/127\.0\.0\.1(?::\d+)?$/.test(origin))
    || Object.keys(req.headers).some(key => /^(?:forwarded$|x-forwarded-|x-real-ip$|via$)/i.test(key))) {
    res.sendStatus(403);
    return;
  }
  next();
};
