import { checkRequest } from '../../services/json-client';
import { CloudContextRequestError,requestCloudContext,type CloudContextEnvelope } from '../../services/daily-report-context';
import { checkPreferenceFields,loadNotificationPreferences,saveAndReloadNotificationPreferences } from '../../services/notification-preferences';
import { isContextObject,updateContextField,type ContextObject,type ContextPath } from '../../utils/daily-report-context';

export type ContextDomain = 'profile' | 'report';
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical((value as Record<string, unknown>)[key])]));
  return value;
}
const equal = (a: unknown, b: unknown) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
const message = (error: unknown) => error instanceof Error ? error.message : '读取或保存失败，请重试。';
const domainKeys = (context: ContextObject, domain: ContextDomain) => Object.keys(context).filter(key => (key === 'profile') === (domain === 'profile'));
function mergeDomain(base: ContextObject, from: ContextObject, domain: ContextDomain): ContextObject {
  const next = structuredClone(base);
  for (const key of domainKeys(next, domain)) delete next[key];
  for (const key of domainKeys(from, domain)) next[key] = structuredClone(from[key]);
  return next;
}
function domainValue(context: ContextObject, domain: ContextDomain) { return mergeDomain({}, context, domain); }

export type ContextDifference = { path: string[]; local: unknown; remote: unknown; both: boolean };
// Lists have no stable row IDs. Resolve a changed list as a unit, never by index.
export function compareContext(base: ContextObject, local: ContextObject, remote: ContextObject, useRemote = new Set<string>()) {
  const differences: ContextDifference[] = [];
  function reconcile(path: string[], old: unknown, mine: unknown, latest: unknown): unknown {
    if (equal(mine, latest) || equal(old, mine)) return latest;
    if (isContextObject(mine) && (isContextObject(latest) || (old === undefined && latest === undefined)) && (old === undefined || isContextObject(old))) {
      const keys = new Set([...Object.keys(mine), ...Object.keys(latest || {})]);
      const merged = Object.fromEntries([...keys].map(key => [key, reconcile([...path, key], old?.[key], mine[key], latest?.[key])])
        .filter(([, value]) => value !== undefined));
      return latest === undefined && !Object.keys(merged).length ? undefined : merged;
    }
    differences.push({ path, local: mine, remote: latest, both: !equal(old, latest) });
    return useRemote.has(JSON.stringify(path)) ? latest : mine;
  }
  const draft = structuredClone(reconcile([], base, local, remote)) as ContextObject;
  return { differences, draft };
}

/** Account-scoped, in-memory Cloud Context owner. Version and unknown fields stay together. */
export class ContextStore {
  private listeners = new Set<() => void>();
  private loading?: Promise<void>;
  state = { saved: null as CloudContextEnvelope | null, draft: {} as ContextObject, busy: false, error: '', conflict: false, notice: '' };
  constructor(private headers: Record<string, string>, private fetcher: typeof fetch, private signal?: AbortSignal) {}
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  snapshot = () => this.state;
  private set(patch: Partial<typeof this.state>) { this.state = { ...this.state, ...patch }; this.listeners.forEach(fn => fn()); }
  dirty(domain?: ContextDomain) { return !!this.state.saved && !equal(domain ? domainValue(this.state.draft, domain) : this.state.draft, domain ? domainValue(this.state.saved.context, domain) : this.state.saved.context); }
  validationContext(domain: ContextDomain) { return mergeDomain(this.state.saved?.context || {}, this.state.draft, domain); }
  ensure = () => this.state.saved || this.loading ? this.loading : this.reload();
  reload = () => {
    if (this.state.busy) return this.loading;
    this.set({ busy: true, error: '', notice: '' });
    this.loading = (async () => {
      try {
        const saved = await requestCloudContext(this.headers, undefined, this.fetcher, this.signal);
        checkRequest(this.fetcher, this.signal);
        this.set({ saved, draft: structuredClone(saved.context), conflict: false });
      }
      catch (error) { this.set({ error: message(error) }); }
      finally { this.loading = undefined; this.set({ busy: false }); }
    })(); return this.loading;
  };
  readLatest = async () => {
    if (this.state.busy || !this.state.saved) return;
    this.set({ busy: true });
    try {
      const latest = await requestCloudContext(this.headers, undefined, this.fetcher, this.signal);
      checkRequest(this.fetcher, this.signal);
      return latest;
    }
    catch (error) { this.set({ error: message(error) }); }
    finally { this.set({ busy: false }); }
  };
  reconcile = (latest: CloudContextEnvelope, useRemote: Set<string>) => {
    if (!this.state.saved || this.state.busy || !this.state.conflict) return;
    const { draft } = compareContext(this.state.saved.context, this.state.draft, latest.context, useRemote);
    this.set({ saved: latest, draft, conflict: false, error: '', notice: equal(latest.context, draft) ? '已与最新版本一致。' : '已更新草稿，请核对后保存。' });
  };
  change = (path: ContextPath, value: unknown) => { if (!this.state.busy) this.set({ draft: updateContextField(this.state.draft, path, value), notice: '' }); };
  update = (transform: (draft: ContextObject) => ContextObject) => { if (!this.state.busy) this.set({ draft: transform(this.state.draft), notice: '' }); };
  reset = (domain: ContextDomain) => { if (this.state.saved && !this.state.busy) this.set({ draft: mergeDomain(this.state.draft, this.state.saved.context, domain), notice: '已取消当前分区的修改。' }); };
  save = async (domain: ContextDomain) => {
    const { saved, draft, busy, conflict } = this.state;
    if (!saved || busy || conflict || !this.dirty(domain)) return;
    this.set({ busy: true, error: '', notice: '' });
    try {
      // Submit only the chosen domain against the shared latest snapshot/version.
      const result = await requestCloudContext(this.headers, { context: mergeDomain(saved.context, draft, domain), expectedVersion: saved.version }, this.fetcher, this.signal);
      checkRequest(this.fetcher, this.signal);
      const other: ContextDomain = domain === 'profile' ? 'report' : 'profile';
      this.set({ saved: result, draft: this.dirty(other) ? mergeDomain(this.state.draft, result.context, domain) : structuredClone(result.context), notice: '已保存，下一次 Cloud 日报读取时生效。' });
    } catch (error) { this.set({ error: message(error), conflict: error instanceof CloudContextRequestError && error.status === 409 }); }
    finally { this.set({ busy: false }); }
  };
}

/** Notifications and report email share one serialized PUT→GET owner. */
export class NotificationStore {
  private listeners = new Set<() => void>();
  private loading?: Promise<void>;
  private queue: Promise<unknown> = Promise.resolve();
  private fieldEdits = new Map<string, number>();
  // A failed readback stops the queue, so at most one write needs checking.
  private recheck?: { payload: Record<string, unknown>; drafts: Map<string, number | undefined> };
  state = { saved: null as Record<string, any> | null, draft: {} as Record<string, any>, loading: false, pending: 0,
    readRequired: false, lastRead: null as Date | null, error: '', notice: '' };
  constructor(private headers: Record<string, string>, private fetcher: typeof fetch, private signal?: AbortSignal) {}
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  snapshot = () => this.state;
  private set(patch: Partial<typeof this.state>) { this.state = { ...this.state, ...patch }; this.listeners.forEach(fn => fn()); }
  dirty(registrationEmail?: string) {
    const { saved, draft } = this.state;
    if (!saved) return false;
    if (this.recheck?.drafts.size) return true;
    if (!registrationEmail) return !equal(saved, draft);
    // The editor represents the registration address as an empty input.
    const address = String(draft.reminderEmail ?? '').trim() || registrationEmail;
    return !equal({ ...saved, reminderEmail: saved.reminderEmail || registrationEmail }, { ...draft, reminderEmail: address });
  }
  ensure = () => this.state.saved && !this.state.readRequired ? undefined : this.reload();
  reload = () => {
    if (this.state.loading || this.state.pending) return this.loading;
    this.set({ loading: true, error: '', notice: '' });
    this.loading = (async () => {
      try {
        const { preference: actual } = await loadNotificationPreferences(this.headers, this.fetcher, this.signal);
        checkRequest(this.fetcher, this.signal);
        checkPreferenceFields(this.state.saved, actual);
        const check = this.recheck;
        if (check) checkPreferenceFields(check.payload, actual);
        const draft = { ...actual };
        for (const [field, value] of Object.entries(this.state.draft)) {
          if (check?.drafts.has(field)) {
            const edited = this.fieldEdits.get(field) !== check.drafts.get(field);
            if (edited || !equal(check.payload[field], actual[field])) draft[field] = value;
          } else if (this.state.saved && !equal(value, this.state.saved[field])) draft[field] = value;
        }
        this.recheck = undefined;
        this.set({ saved: actual, draft, readRequired: false, lastRead: new Date() });
      }
      catch (error) { this.set({ error: message(error), readRequired: true }); }
      finally { this.loading = undefined; this.set({ loading: false }); }
    })(); return this.loading;
  };
  change = (field: string, value: unknown) => {
    this.fieldEdits.set(field, (this.fieldEdits.get(field) ?? 0) + 1);
    this.set({ draft: { ...this.state.draft, [field]: value }, notice: '' });
  };
  discard = (field: string) => {
    if (!this.state.saved || this.state.pending) return;
    this.recheck?.drafts.delete(field);
    const draft = { ...this.state.draft };
    if (field in this.state.saved) draft[field] = this.state.saved[field];
    else delete draft[field];
    this.set({ draft, notice: '' });
  };
  reset = () => {
    if (!this.state.saved || this.state.pending) return;
    this.recheck?.drafts.clear();
    this.set({ draft: structuredClone(this.state.saved), error: this.state.readRequired ? this.state.error : '', notice: '' });
  };
  saveImmediate = (values: Record<string, unknown>) => this.save(Object.keys(values), values, 'immediate');
  save = (fields: string[], overrides: Record<string, unknown> = {}, mode: 'stage' | 'immediate' | 'input' = 'stage') => {
    if (!this.state.saved || this.state.loading || this.state.readRequired) return Promise.resolve(false);
    const payload = Object.fromEntries(fields.map(field => [field, field in overrides ? overrides[field] : this.state.draft[field]]));
    const rollback = mode === 'immediate';
    // Keep raw inputs (including an empty address for the default) until confirmed.
    if (mode !== 'input') for (const [field, value] of Object.entries(payload)) this.change(field, value);
    const edits = new Map(fields.map(field => [field, this.fieldEdits.get(field)]));
    const stillCurrent = (field: string) => this.fieldEdits.get(field) === edits.get(field);
    this.set({ pending: this.state.pending + 1, error: '', notice: '' });
    const operation = async () => {
      let verifying = false, interrupted = '';
      try {
        // An earlier queued write may have lost its readback.
        if (this.state.readRequired) throw new Error(this.state.error || '请先重新读取通知设置。');
        const { preference: actual } = await saveAndReloadNotificationPreferences(
          payload, this.headers, this.fetcher, this.signal, issue => {
            verifying = true;
            if (issue) interrupted = message(issue);
          },
        );
        checkRequest(this.fetcher, this.signal);
        checkPreferenceFields(this.state.saved, actual);
        checkPreferenceFields(payload, actual);
        const preserved = { ...actual };
        // Rebase every other dirty field and edits made while this request was in flight.
        for (const field of Object.keys(this.state.draft)) {
          const changed = !equal(this.state.draft[field], this.state.saved?.[field]);
          // A newer edit can intentionally restore the *previous* saved value.
          if (field in payload ? !stillCurrent(field) : changed) preserved[field] = this.state.draft[field];
        }
        const matches = fields.every(field => equal(payload[field], actual[field]));
        if (!matches && !rollback) for (const field of fields) preserved[field] = this.state.draft[field];
        this.set({
          saved: actual, draft: preserved, lastRead: new Date(), readRequired: false,
          error: matches ? '' : interrupted || (rollback ? '服务器未确认本次修改，已显示服务器回读值。' : '服务器回读与本次修改不一致，草稿已保留，请核对后重试。'),
          notice: matches ? (interrupted ? '已重新读取，当前设置与选择一致。' : '设置已保存并回读确认。') : '',
        });
        return matches;
      } catch (error) {
        if (verifying) this.recheck = { payload, drafts: rollback ? new Map() : edits };
        const draft = { ...this.state.draft };
        if (rollback) for (const field of fields) if (stillCurrent(field)) {
          if (field in this.state.saved!) draft[field] = this.state.saved![field];
          else delete draft[field];
        }
        this.set({ draft, error: message(error), notice: '', readRequired: this.state.readRequired || verifying });
        return false;
      }
      finally { this.set({ pending: this.state.pending - 1 }); }
    };
    const result = this.queue.then(operation, operation);
    this.queue = result;
    return result;
  };
}
