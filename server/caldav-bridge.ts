import { acquireBridgeLock, bridgeLockStatus } from './caldav-lock.js';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { assertBridgeMayStart } from './caldav-control.js';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteFile } from './persistence.js';
import { CaldavError, digest, icalHash, projectEvent, type ProjectedEvent } from './caldav-projection.js';
import type { Schedule } from './schedule-store.js';
import type { ReminderTask, ReminderCycle } from './reminder-store.js';

export interface BridgeConfig {
  userId: string; calendarIds: string[]; collectionUrl: string;
  username: string; password: string; timezone: string; alarms: boolean; writeEnabled: boolean; includeCompleted: boolean;
  scope?: 'selected' | 'all';
}
export interface SourceSnapshot { complete: true; calendars: string[]; schedules: Schedule[]; cycles?: Array<{ task: ReminderTask; cycle: ReminderCycle | null; current?: boolean }> }
export interface SourceMapping { sourceId: string; cycleId: string; taskId: string; derivedSourceIds: string[]; current: boolean; status: string; enabled: boolean; included: boolean }
interface WriteAttempt { writeId: string; hash: string }
interface Entry {
  hash: string; etag: string | null; sourceId: string; pending?: boolean; previousHash?: string;
  writeId?: string; priorWrites?: WriteAttempt[];
}
interface Ledger { version: 1 | 2; binding: string; entries: Record<string, Entry> }
type Action = 'create' | 'update' | 'delete' | 'unchanged' | 'recover' | 'held';
interface Operation { key: string; sourceId: string; action: Action; etag: string | null; remoteHash?: string; desired?: ProjectedEvent; confirmed?: Entry }
export interface BridgePlan {
  planToken: string; operations: Array<{ key: string; sourceId: string; action: Action }>;
  issues: Array<{ sourceId: string; code: string }>; excluded: number;
  counts?: Record<string, number>; exclusions?: Record<string, number>; scopeVersion?: string;
  breakdown?: Record<string, number>; sourceMappings?: SourceMapping[];
  migrationRequired?: boolean; requiresDeleteConfirmation?: boolean; complete?: boolean;
}
export interface DavTransport {
  get(key: string, preview?: AbortSignal): Promise<{ etag: string; hash: string; ical?: string } | null>;
  put(key: string, ical: string, etag: string | null): Promise<void>;
  delete(key: string, etag: string): Promise<void>;
}
const KEY = /^aical-[a-f0-9]{64}\.ics$/;
const HASH = /^[a-f0-9]{64}$/;
const strongEtag = (value: unknown): value is string => typeof value === 'string' && /^"[^"\r\n]+"$/.test(value);

export function bridgeConfig(env: NodeJS.ProcessEnv = process.env): BridgeConfig | null {
  if (env.CALDAV_BRIDGE_ENABLED !== 'true') return null;
  const calendarIds = [...new Set((env.CALDAV_BRIDGE_CALENDAR_IDS || '').split(',').map(s => s.trim()).filter(Boolean))].sort();
  const result = {
    userId: env.CALDAV_BRIDGE_USER_ID || '', calendarIds, collectionUrl: env.CALDAV_BRIDGE_COLLECTION_URL || '',
    username: env.CALDAV_BRIDGE_USERNAME || '', password: env.CALDAV_BRIDGE_PASSWORD || '',
    timezone: env.CALDAV_BRIDGE_TIMEZONE || 'Asia/Shanghai', alarms: env.CALDAV_BRIDGE_ALARMS_ENABLED === 'true',
    writeEnabled: env.CALDAV_BRIDGE_WRITE_ENABLED === 'true', includeCompleted: env.CALDAV_BRIDGE_INCLUDE_COMPLETED === 'true',
    scope: (env.CALDAV_BRIDGE_SCOPE || 'all') as 'selected' | 'all',
  };
  let url: URL;
  try { url = new URL(result.collectionUrl); } catch { throw new CaldavError('INVALID_BRIDGE_CONFIG', 503); }
  if (!result.userId || (result.scope === 'selected' && !calendarIds.length) || calendarIds.length > 10 || !result.username || !result.password
    || !['all', 'selected'].includes(result.scope)
    || /[:\r\n]/.test(result.username) || url.username || url.password || url.search || url.hash
    || url.protocol !== 'https:' || url.pathname === '/' || !url.pathname.endsWith('/')
    || !['Asia/Shanghai', 'Asia/Hong_Kong', 'UTC'].includes(result.timezone)) throw new CaldavError('INVALID_BRIDGE_CONFIG', 503);
  result.collectionUrl = url.href;
  return result;
}

const WRITE_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const MAX_PENDING_WRITES = 4;
const WRITE_PREFIX = 'X-ORBIT-WRITE-ID:';
const maxBytes = 128 * 1024;
function markedEvent(event: ProjectedEvent, writeId: string) {
  const ical = event.ical.replace('BEGIN:VEVENT\r\n', `BEGIN:VEVENT\r\n${WRITE_PREFIX}${writeId}\r\n`);
  if (ical === event.ical) throw new CaldavError('INVALID_PROJECTION');
  return { ical, hash: icalHash(ical) };
}

function hasWriteId(ical: string | undefined, writeId: string) {
  const markers = ical?.replace(/\r\n[ \t]/g, '').split(/\r?\n/).filter(line => /^X-ORBIT-WRITE-ID[:;]/i.test(line));
  return markers?.length === 1 && markers[0] === WRITE_PREFIX + writeId;
}

function pendingWrites(entry?: Entry): WriteAttempt[] {
  if (!entry?.pending || !entry.writeId) return [];
  return [...(entry.priorWrites ?? []), { writeId: entry.writeId, hash: entry.hash }];
}
function validWrites(entry: Entry) {
  if (entry.writeId !== undefined && (typeof entry.writeId !== 'string' || !WRITE_ID.test(entry.writeId))) return false;
  if (entry.priorWrites === undefined) return true;
  if (!entry.pending || !entry.etag || !entry.writeId || !Array.isArray(entry.priorWrites)
    || !entry.priorWrites.length || entry.priorWrites.length >= MAX_PENDING_WRITES) return false;
  const ids = new Set([entry.writeId]);
  for (const item of entry.priorWrites) {
    if (!item || typeof item.writeId !== 'string' || !WRITE_ID.test(item.writeId) || ids.has(item.writeId)
      || typeof item.hash !== 'string' || !HASH.test(item.hash)) return false;
    ids.add(item.writeId);
  }
  return true;
}

function discard(response: Response) {
  // Status is authoritative for unused bodies. A broken peer can stall cancel itself.
  void response.body?.cancel().catch(() => {});
}

async function readCalendar(response: Response, signal: AbortSignal) {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (let reads = 0; ; reads++) {
      // Even a stream of empty chunks must give cancellation a turn.
      if (reads && reads % 64 === 0) await nextTurn();
      signal.throwIfAborted();
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 128 * 1024) { cancel(); throw new Error('size'); }
      if (value.byteLength) chunks.push(value);
    }
    return Buffer.concat(chunks).toString('utf8');
  } catch { throw new CaldavError('CALDAV_BODY_FAILED', 502); }
  finally { signal.removeEventListener('abort', cancel); reader.releaseLock(); }
}

export function createDavTransport(config: BridgeConfig, fetcher: typeof fetch = fetch): DavTransport {
  const auth = 'Basic ' + Buffer.from(`${config.username}:${config.password}`).toString('base64');
  async function request(method: 'GET' | 'PUT' | 'DELETE', key: string, headers: Record<string, string>,
    body?: string, preview?: AbortSignal) {
    if (!KEY.test(key)) throw new CaldavError('INVALID_RESOURCE_KEY');
    if (preview?.aborted) throw new CaldavError('CALDAV_PREVIEW_CANCELLED');
    const controller = new AbortController();
    const { signal } = controller;
    let reading = false;
    let stop!: (error: CaldavError) => void;
    const interrupted = new Promise<never>((_, reject) => {
      stop = error => { reject(error); controller.abort(); };
    });
    const cancel = () => stop(new CaldavError('CALDAV_PREVIEW_CANCELLED'));
    const limit = 15_000;
    const expires = performance.now() + limit;
    const timeout = () => new CaldavError(reading ? 'CALDAV_BODY_FAILED' : 'CALDAV_NETWORK_ERROR', 502);
    const timer = setTimeout(() => stop(timeout()), limit);
    preview?.addEventListener('abort', cancel, { once: true });
    async function execute() {
      let response: Response;
      try {
        response = await fetcher(new URL(key, config.collectionUrl), {
          method, headers: { Authorization: auth, ...headers }, body, redirect: 'error', signal,
        });
      } catch { throw new CaldavError('CALDAV_NETWORK_ERROR', 502); }
      if (signal.aborted || performance.now() >= expires) { discard(response); throw timeout(); }
      const { status } = response;
      if (method !== 'GET' || status !== 200) discard(response);
      if (status === 401 || status === 403) throw new CaldavError('CALDAV_AUTH_FAILED', 502);
      if (method === 'GET') {
        if (status === 404) return null;
        if (status !== 200) throw new CaldavError('CALDAV_READ_FAILED', 502);
        const etag = response.headers.get('etag');
        if (!strongEtag(etag)) { discard(response); throw new CaldavError('CALDAV_READ_FAILED', 502); }
        reading = true;
        const ical = await readCalendar(response, signal);
        return { etag, hash: icalHash(ical), ical };
      }
      if (status === 412) throw new CaldavError('CALDAV_CONFLICT', 502);
      if (method === 'PUT' && ![201, 204].includes(status)) throw new CaldavError('CALDAV_WRITE_FAILED', 502);
      if (method === 'DELETE' && ![200, 204, 404].includes(status)) throw new CaldavError('CALDAV_DELETE_FAILED', 502);
      return null;
    }
    // A stalled event loop can deliver a response before an already due timer.
    // Check both outcomes before treating e.g. a 404 or 412 as authoritative.
    try {
      const result = await Promise.race([interrupted, execute()]);
      if (performance.now() >= expires) throw timeout();
      return result;
    } catch (error) {
      if (!signal.aborted && performance.now() >= expires) { controller.abort(); throw timeout(); }
      throw error;
    } finally { clearTimeout(timer); preview?.removeEventListener('abort', cancel); }
  }
  return {
    get: (key, preview) => request('GET', key, {}, undefined, preview),
    async put(key, ical, etag) {
      await request('PUT', key, { 'Content-Type': 'text/calendar; charset=utf-8', ...(etag ? { 'If-Match': etag } : { 'If-None-Match': '*' }) }, ical);
    },
    async delete(key, etag) { await request('DELETE', key, { 'If-Match': etag }); },
  };
}

export function createCaldavBridge(config: BridgeConfig, stateFile: string, readSource: () => SourceSnapshot, transport = createDavTransport(config)) {
  const legacyBinding = digest(JSON.stringify([config.userId, config.calendarIds, config.collectionUrl]));
  const binding = digest(JSON.stringify([config.userId, config.collectionUrl]));
  const scopeVersion = digest(JSON.stringify([binding, config.scope || 'selected', config.scope === 'all' ? [] : config.calendarIds, config.includeCompleted, config.timezone, config.alarms, 'projection-v3-history']));
  let busy = false;
  function readLedger(): Ledger {
    if (!fs.existsSync(stateFile)) return { version: 2, binding, entries: {} };
    try {
      const ledger = JSON.parse(fs.readFileSync(stateFile, 'utf8')) as Ledger;
      if ((ledger.version === 1 ? ledger.binding !== legacyBinding : ledger.version !== 2 || ledger.binding !== binding) || !ledger.entries || Array.isArray(ledger.entries) || typeof ledger.entries !== 'object') throw new Error();
      if (Object.keys(ledger.entries).length > 500) throw new Error();
      for (const [key, entry] of Object.entries(ledger.entries)) {
        if (!KEY.test(key) || !entry || !validWrites(entry) || !HASH.test(entry.hash) || typeof entry.sourceId !== 'string'
          || !(entry.etag === null || strongEtag(entry.etag)) || (entry.pending !== undefined && entry.pending !== true)
          || (entry.previousHash !== undefined && !HASH.test(entry.previousHash)) || (!entry.pending && !entry.etag)) throw new Error();
      }
      return ledger;
    } catch { throw new CaldavError('BRIDGE_STATE_INVALID_OR_BINDING_CHANGED'); }
  }
  const save = (ledger: Ledger) => atomicWriteFile(stateFile, Buffer.from(JSON.stringify(ledger)));
  function snapshot() {
    const source = readSource();
    const selected = config.scope === 'all' ? source.calendars : config.calendarIds;
    if (source.complete !== true || selected.some(id => !source.calendars.includes(id)) || source.schedules.some(row => row.user_id !== config.userId || !source.calendars.includes(row.calendar_id))
      || (config.scope === 'all' && !Array.isArray(source.cycles))) throw new CaldavError('SOURCE_SNAPSHOT_INCOMPLETE');
    const desired = new Map<string, ProjectedEvent>(); const issues: BridgePlan['issues'] = []; let excluded = 0;
    const held = new Set<string>(); const counts = { event: 0, todo: 0, cycle: 0 };
    const breakdown = { completed: 0, pending: 0, current_cycle: 0, historical_cycle: 0, disabled_cycle: 0, cancelled_cycle: 0, merged_copy: 0 };
    const sourceMappings: SourceMapping[] = [];
    const cycleSources = new Map<string, SourceMapping>();
    const exclusions: Record<string, number> = {};
    const exclude = (reason: string) => { excluded++; exclusions[reason] = (exclusions[reason] || 0) + 1; };
    const ids = new Set<string>();
    const rows = [...source.schedules];
    if (config.scope === 'all') for (const { task, cycle, current } of source.cycles!) {
      if (task.userId !== config.userId || (cycle && cycle.taskId !== task.id)) throw new CaldavError('SOURCE_SNAPSHOT_INCOMPLETE');
      if (!cycle) { if (task.enabled) throw new CaldavError('SOURCE_SNAPSHOT_INCOMPLETE'); continue; }
      if (cycleSources.has(cycle.id) || !['pending', 'expired', 'completed', 'cancelled'].includes(cycle.status)) throw new CaldavError('SOURCE_SNAPSHOT_INCOMPLETE');
      const mapping = { sourceId: `caldav-cycle:${cycle.id}`, cycleId: cycle.id, taskId: task.id, derivedSourceIds: [] as string[], current: current !== false, status: cycle.status, enabled: task.enabled, included: config.includeCompleted || cycle.status !== 'completed' };
      cycleSources.set(cycle.id, mapping); sourceMappings.push(mapping);
      if (!config.includeCompleted && cycle.status === 'completed') { exclude('completed_cycle'); continue; }
      breakdown[current === false ? 'historical_cycle' : 'current_cycle']++;
      if (!task.enabled) breakdown.disabled_cycle++;
      if (cycle.status === 'cancelled') breakdown.cancelled_cycle++;
      const state = [!task.enabled ? '已停用' : '', cycle.status === 'cancelled' ? '已取消' : ''].filter(Boolean);
      rows.push({ id: mapping.sourceId, user_id: task.userId, calendar_id: '@cycles', type: 'event', title: `${state.map(s => `【${s}】`).join('')}周期事务：${task.name}`,
        start_time: cycle.dueDate, all_day: true, is_completed: cycle.status === 'completed', is_repeated: false, reminders: [],
        description: `${current === false ? '历史' : '当前'}周期到期日；使用当前事务名称。${state.join('；')}。请在 Orbit 周期事务中登记完成。`, category: 'other', priority: 'medium', is_high_risk: false,
        created_at: cycle.createdAt, updated_at: [cycle.updatedAt, task.updatedAt].sort().at(-1)! });
    }
    for (const row of rows) {
      if (ids.has(row.id)) throw new CaldavError('DUPLICATE_SOURCE_ID'); ids.add(row.id);
      const isCycle = row.id.startsWith('caldav-cycle:') && row.calendar_id === '@cycles';
      if (row.id.startsWith('reminder-cycle:')) {
        if (config.scope !== 'all') { exclude('derived_cycle'); continue; }
        const mapping = cycleSources.get(row.id.slice('reminder-cycle:'.length));
        if (!mapping) throw new CaldavError('ORPHANED_CYCLE_COPY');
        mapping.derivedSourceIds.push(row.id); breakdown.merged_copy++; continue;
      }
      if (!isCycle && !selected.includes(row.calendar_id)) { exclude('outside_scope'); continue; }
      if (row.is_unscheduled) { exclude('unscheduled'); continue; }
      if (!config.includeCompleted && row.is_completed) { exclude('completed'); continue; }
      if (row.type !== 'event' && (row.type !== 'todo' || config.scope !== 'all')) { exclude('unsupported_type'); continue; }
      counts[isCycle ? 'cycle' : row.type === 'todo' ? 'todo' : 'event']++;
      breakdown[row.is_completed ? 'completed' : 'pending']++;
      try {
        const alarms = !row.is_completed && config.alarms && !row.all_day && row.reminders.length === 1 && /^\d{1,5}$/.test(row.reminders[0]) && +row.reminders[0] <= 10080;
        const title = `${row.is_completed ? '【已完成】' : ''}${row.type === 'todo' ? '待办：' : ''}${row.title}`;
        const description = [row.is_completed ? `状态：已完成${row.is_repeated ? '（系列级状态，不代表单次完成历史）' : ''}。` : '', row.description].filter(Boolean).join('\n');
        const projected = projectEvent({ ...row, title, description }, { ...config, alarms }); desired.set(projected.key, projected);
        if (!alarms && row.reminders.length && !row.is_completed) issues.push({ sourceId: row.id, code: 'ALARMS_DISABLED' });
      } catch (error) { held.add(row.id); issues.push({ sourceId: row.id, code: error instanceof CaldavError ? error.code : 'INVALID_SOURCE_EVENT' }); }
    }
    if (desired.size > 500 || Object.values(counts).reduce((sum, count) => sum + count, 0) > 500) throw new CaldavError('PILOT_LIMIT_EXCEEDED');
    const signature = digest(JSON.stringify({ desired: [...desired].sort(), issues, excluded, sourceMappings, breakdown, calendars: [...source.calendars].sort() }));
    return { desired, issues, excluded, signature, held, counts, exclusions, breakdown, sourceMappings };
  }
  async function prepare(preview?: AbortSignal) {
    const source = snapshot(); const ledger = readLedger(); const operations: Operation[] = [];
    const migrationBackup: Record<string, { etag: string; ical: string }> = {};
    const keys = [...new Set([...source.desired.keys(), ...Object.keys(ledger.entries)])].sort();
    // Include retiring resources: upserts precede deletes and their pending state must remain readable.
    if (keys.length > 500) throw new CaldavError('PILOT_LIMIT_EXCEEDED');
    let deferredDeletes = 0;
    const blockedMoves = new Set<string>();
    for (const key of keys) {
      assertBridgeMayStart(preview);
      const desired = source.desired.get(key); const old = ledger.entries[key]; const remote = await transport.get(key, preview);
      assertBridgeMayStart(preview);
      if (remote && !old) throw new CaldavError('UNMANAGED_RESOURCE_COLLISION');
      let confirmed: Entry | undefined;
      const attempts = pendingWrites(old);
      if (remote && old) {
        const accepted = attempts.find(item => item.hash === remote.hash);
        const expectedId = accepted?.writeId ?? (!old.pending ? old.writeId : undefined);
        if (expectedId && !hasWriteId(remote.ical, expectedId)) throw new CaldavError('REMOTE_CHANGED');
        if (accepted) {
          confirmed = { hash: remote.hash, etag: remote.etag, sourceId: old.sourceId, writeId: accepted.writeId };
        } else if (!(old.pending && !old.writeId && remote.hash === old.hash)
          && (remote.etag !== old.etag || remote.hash !== (old.previousHash || old.hash))) throw new CaldavError('REMOTE_CHANGED');
      }

      if (ledger.version === 1 && old) {
        if (!remote?.ical) throw new CaldavError('MIGRATION_RESOURCE_MISSING');
        migrationBackup[key] = { etag: remote.etag, ical: remote.ical };
      }
      const sourceId = desired?.sourceId || old.sourceId;
      const writeId = confirmed?.writeId ?? old?.writeId;
      const match = desired && remote && remote.hash === (writeId ? markedEvent(desired, writeId).hash : desired.hash);
      const waiting = old?.pending && !confirmed;
      let action: Action = old && source.held.has(old.sourceId) ? 'held' : desired
        ? !remote ? 'create' : match && !waiting ? (confirmed ? 'recover' : 'unchanged') : 'update'
        : 'delete';
      // A timed-out conditional create may arrive after a 404. A legacy
      // pending entry has no per-write proof, even for identical content.
      let issue: string | undefined;
      if (waiting && !old.writeId) issue = 'PENDING_RESOURCE_REVIEW';
      else if (waiting && !old.etag && !remote) issue = 'PENDING_RESOURCE_MISSING';
      else if (waiting && action === 'update' && attempts.length >= MAX_PENDING_WRITES) issue = 'PENDING_RESOURCE_REVIEW';
      else if (desired && (action === 'create' || action === 'update')
        && Buffer.byteLength(desired.ical) + WRITE_PREFIX.length + 36 + 2 > maxBytes) issue = 'EVENT_TOO_LARGE';
      if (issue) {
        if (action === 'delete') deferredDeletes++;
        if (desired) blockedMoves.add(sourceId);
        source.issues.push({ sourceId, code: issue });
        action = 'held';
      }
      operations.push({ key, sourceId, action, etag: remote?.etag || null, remoteHash: remote?.hash, desired, confirmed });
    }
    const deletions = deferredDeletes + operations.filter(op => op.action === 'delete').length; const owned = Object.keys(ledger.entries).length;
    // A move is represented by two keys. Preserve the original until the
    // replacement is available, independently of the keys' sort order.
    for (const op of operations) if (op.action === 'delete' && blockedMoves.has(op.sourceId)) op.action = 'held';
    const needsConfirmation = (removed: number, total: number) =>
      (removed >= 10 && removed >= total * 0.2) || (total >= 5 && removed === total);
    // Keep the historical ledger gate, and independently count only
    // projections whose ownership and presence were verified by this GET.
    const visible = operations.filter(op => {
      const old = ledger.entries[op.key];
      return op.etag && old && (!old.pending || old.writeId);
    });
    const visibleDeletes = visible.filter(op => op.action === 'delete').length;
    const planToken = digest(JSON.stringify([scopeVersion, source.signature, ledger, operations]));

    const publicPlan: BridgePlan = { planToken, operations: operations.map(({ key, sourceId, action }) => ({ key, sourceId, action })), issues: source.issues, excluded: source.excluded,
      counts: source.counts, exclusions: source.exclusions, breakdown: source.breakdown, sourceMappings: source.sourceMappings, scopeVersion, migrationRequired: ledger.version === 1,
      requiresDeleteConfirmation: needsConfirmation(deletions, owned) || needsConfirmation(visibleDeletes, visible.length),
      complete: !source.issues.some(issue => issue.code !== 'ALARMS_DISABLED') };
    return { source, ledger, operations, publicPlan, migrationBackup };
  }
  async function run(planToken?: string, preview?: AbortSignal) {
    assertBridgeMayStart(preview);
    if (busy) throw new CaldavError('BRIDGE_BUSY'); busy = true;
    let releaseLock: (() => Promise<void>) | undefined;
    try {
      if (planToken !== undefined) {
        if (!config.writeEnabled) throw new CaldavError('BRIDGE_WRITES_DISABLED', 403);
        fs.mkdirSync(path.dirname(stateFile), { recursive: true });
        releaseLock = acquireBridgeLock(stateFile + '.lock');
      }
      const prepared = await prepare(preview);
      assertBridgeMayStart(preview);
      if (planToken === undefined) return prepared.publicPlan;
      if (!prepared.publicPlan.planToken || planToken !== prepared.publicPlan.planToken) throw new CaldavError('PREVIEW_CHANGED_OR_BLOCKED');
      const { source, ledger, operations } = prepared;
      if (ledger.version === 1) {
        const backup = path.join(path.dirname(stateFile), `migration-${Date.now()}.json`);
        fs.writeFileSync(backup, JSON.stringify({ ledger, resources: prepared.migrationBackup }), { flag: 'wx', mode: 0o600 });
        ledger.version = 2; ledger.binding = binding; save(ledger);
      }
      // Only start deletions after all upserts have succeeded. Never purge a collection.
      for (const op of [...operations.filter(op => op.action !== 'delete'), ...operations.filter(op => op.action === 'delete')]) {
        assertBridgeMayStart();
        if (snapshot().signature !== source.signature) throw new CaldavError('SOURCE_CHANGED_RETRY_PREVIEW');
        if (op.action === 'unchanged' || op.action === 'held') continue;
        // A later timeout or refusal must not resurrect a settled intent.
        if (op.confirmed) { ledger.entries[op.key] = op.confirmed; save(ledger); }
        if (op.action === 'recover') continue;
        if (op.action === 'delete') {
          if (op.etag) await transport.delete(op.key, op.etag);
          delete ledger.entries[op.key]; save(ledger);
        } else {
          // Durable intent precedes remote mutation; ambiguous responses are reconciled by GET.
          const previous = ledger.entries[op.key];
          const writeId = randomUUID();
          const wire = markedEvent(op.desired!, writeId);
          // Only updates against the same strong ETag can still race. Preserve
          // every possible winner until one is observed, never evict a proof.
          const prior = op.etag ? pendingWrites(previous) : [];
          ledger.entries[op.key] = { hash: wire.hash, writeId, etag: op.etag, sourceId: op.sourceId,
            pending: true, previousHash: op.remoteHash, ...(prior.length ? { priorWrites: prior } : {}) }; save(ledger);
          try { await transport.put(op.key, wire.ical, op.etag); }
          catch (error) {
            // These explicit refusals did not apply this PUT. Never convert a
            // failed create into a claim on a matching third-party resource.
            if (error instanceof CaldavError && ['CALDAV_AUTH_FAILED', 'CALDAV_CONFLICT'].includes(error.code)) {
              if (previous) ledger.entries[op.key] = previous;
              else delete ledger.entries[op.key];
              save(ledger);
            }
            throw error;
          }
          // Leave the durable intent for the next preview if a drain is waiting.
          assertBridgeMayStart();
          const stored = await transport.get(op.key);
          if (!stored || stored.hash !== wire.hash || !hasWriteId(stored.ical, writeId)) throw new CaldavError('REMOTE_REPRESENTATION_MISMATCH');
          ledger.entries[op.key] = { hash: stored.hash, writeId, etag: stored.etag, sourceId: op.sourceId }; save(ledger);
        }
      }
      return { ...prepared.publicPlan, applied: true as const };
    } finally {
      try {
        await releaseLock?.();
      } finally { busy = false; }
    }
  }
  return { lockStatus: () => bridgeLockStatus(stateFile + ".lock"), preview: (signal?: AbortSignal) => run(undefined, signal), sync: (token: string) => run(token), scopeVersion, includeCompleted: config.includeCompleted, get busy() { return busy; } };
}
