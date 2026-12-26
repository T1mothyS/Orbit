import { createHash, createHmac } from 'node:crypto';
import jwt from 'jsonwebtoken';
import type { JwtPayload } from './auth.js';
import { queryOne } from './database/connection.js';
import { getReminder, getUserById } from './db.js';
import { proactiveCandidates } from './orbit-proactive.js';
import { quietAdjustedDate } from './notification-service.js';
import { orbitObjectPath } from '../src/utils/orbit-links.js';

const scope = 'orbit:android-reminders';
const day = 86_400_000;
const localGrace = 30 * 60_000;
export const reminderKeyPattern = /^[a-f0-9]{64}$/;

function currentBinding(userId: string, deviceId: string) {
  const user = getUserById(userId);
  if (!user || user.disabled) return undefined;
  return queryOne<{ generation: string; auth_version: number }>(
    'SELECT generation,auth_version FROM android_push_devices WHERE id=? AND user_id=? AND revoked=0 AND auth_version=?',
    [deviceId, userId, user.auth_version ?? 0],
  );
}

export function createAndroidReminderAccess(secret: string) {
  const key = createHmac('sha256', secret).update(scope).digest();
  return {
    issue(user: JwtPayload, deviceId: string) {
      const binding = currentBinding(user.userId, deviceId);
      if (!binding || binding.auth_version !== user.authVersion) return undefined;
      const exp = Math.floor(Date.now() / 1000) + 7 * day / 1000;
      return {
        credential: jwt.sign({ sub: user.userId, deviceId, generation: binding.generation, authVersion: user.authVersion, aud: scope, exp }, key),
        expiresAt: exp * 1000,
      };
    },
    verify(credential: string, deviceId: string) {
      try {
        const payload = jwt.verify(credential, key, { audience: scope, algorithms: ['HS256'] });
        if (typeof payload === 'string' || !payload.sub || !deviceId || deviceId !== payload.deviceId) return undefined;
        const binding = currentBinding(payload.sub, deviceId);
        return binding && binding.generation === payload.generation && binding.auth_version === payload.authVersion ? payload.sub : undefined;
      } catch { return undefined; }
    },
  };
}

export function reminderOccurrenceKey(sourceType: 'schedule' | 'reminder', sourceId: string, instanceId: string | null, triggerAt: string) {
  return createHash('sha256').update(JSON.stringify([sourceType, sourceId, instanceId ?? '', new Date(triggerAt).toISOString()])).digest('hex');
}

export function androidReminderOccurrences(userId: string, from: number, until: number, scheduleId?: string) {
  const timezone = getReminder(userId)?.timezone || 'Asia/Shanghai';
  const unique = new Map<string, AndroidReminderOccurrence>();
  for (const candidate of proactiveCandidates(userId, scheduleId)) {
    const trigger = Date.parse(candidate.trigger);
    if (trigger < from || trigger > until || !Number.isFinite(trigger)) continue;
    const triggerAt = new Date(trigger).toISOString();
    if (quietAdjustedDate(userId, triggerAt) !== triggerAt) continue;
    const { schedule, instanceId, taskId } = candidate;
    const occurrenceKey = reminderOccurrenceKey(taskId ? 'reminder' : 'schedule', taskId ?? schedule.id, instanceId, triggerAt);
    const tier = candidate.strong ? 1 : !candidate.snoozed && schedule.priority === 'low' ? 3 : 2;
    // A lead reminder stops being useful when the event starts. Zero-offset,
    // recurring and snoozed reminders keep their own local delivery grace.
    const start = candidate.start.getTime();
    const early = !taskId && !candidate.snoozed && trigger < start;
    const expires = early ? Math.min(start, trigger + localGrace) : trigger + localGrace;
    unique.set(occurrenceKey, {
      occurrenceKey, revision: createHash('sha256').update(JSON.stringify([candidate.expected, tier])).digest('hex'), tier, triggerAt,
      expiresAt: new Date(expires).toISOString(),
      title: schedule.title.slice(0, 180), body: candidate.start.toLocaleString('zh-CN', { timeZone: timezone, hour12: false }),
      targetPath: orbitObjectPath(taskId
        ? { type: 'reminder', id: taskId, instanceId: instanceId ?? undefined }
        : { type: 'schedule', id: schedule.id, date: schedule.start_time.slice(0, 10) }),
      scheduleId: schedule.id, expectedState: candidate.expected, start, snoozed: candidate.snoozed, recurring: !!taskId,
    });
  }
  return [...unique.values()].sort((a, b) => a.triggerAt.localeCompare(b.triggerAt));
}

interface AndroidReminderOccurrence {
  occurrenceKey: string; revision: string; tier: 1 | 2 | 3; triggerAt: string; expiresAt: string;
  title: string; body: string; targetPath: string;
  scheduleId: string; expectedState: string; start: number; snoozed: boolean; recurring: boolean;
}

function publicOccurrence({ scheduleId, expectedState, start, snoozed, recurring, ...item }: AndroidReminderOccurrence) { return item; }

export function androidReminderSnapshot(userId: string, now = Date.now(), watch: string[] = []) {
  // Watched keys let reconciliation remove completed/deleted notifications after their alarm window.
  const wanted = new Set(watch);
  const occurrences = androidReminderOccurrences(userId, now - (watch.length ? 7 * day : localGrace), now + 14 * day);
  return {
    reminders: occurrences.filter(item => Date.parse(item.triggerAt) >= now).map(publicOccurrence),
    recent: occurrences.filter(item => Date.parse(item.triggerAt) < now && Date.parse(item.expiresAt) > now).map(publicOccurrence),
    retained: occurrences.filter(item => wanted.has(item.occurrenceKey)).map(({ occurrenceKey, revision }) => ({ occurrenceKey, revision })),
  };
}

export function checkAndroidReminder(userId: string, occurrenceKey: string, revision: string, now = Date.now(), scheduleId?: string) {
  return androidReminderOccurrences(userId, now - localGrace, now + 14 * day, scheduleId)
    .some(item => item.occurrenceKey === occurrenceKey && item.revision === revision &&
      Date.parse(item.expiresAt) > now);
}
