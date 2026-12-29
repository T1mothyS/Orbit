import { isDeepStrictEqual } from 'node:util';
import {
  AI_ROUTABLE_FEATURES, BYOK_PROVIDERS, isByokProvider, isModelId, parseAiSelection, parseAiTarget, recommendedRouting,
  type AiProvider, type AiRoutableFeature, type AiRouting, type AiSelection, type AiTarget,
} from '../src/utils/ai-selection.js';
import { DEFAULT_HOME_PREFERENCES, parseHomePreferences, type HomePreferences } from '../src/utils/home.js';
import { AiConnectionError, legacyConnectionId } from './ai-connection-change.js';
import { accountModelFilter, assertAccountModelsSafe } from './ai-credential-source.js';
import { queryOne, run } from './database/connection.js';
import { pruneCatalogs } from './ai-model-catalog.js';
import { operationDigest } from './operation-service.js';

type Row = { ai_routing: string | null; ai_selection: string | null; home: string | null };
type Slot = 'default' | AiRoutableFeature;
const slots: Slot[] = ['default', ...AI_ROUTABLE_FEATURES];
const portableSlots = ['default', 'home'] as const;
type PortableSlot = typeof portableSlots[number];
interface State {
  routing: AiRouting;
  configured: boolean;
  unavailable: Slot[];
  chat: AiSelection | null;
  home: HomePreferences;
}

export function targetForLegacy(userId: string, provider: AiProvider, modelId: string): AiTarget {
  if (provider === 'anthropic') throw new AiConnectionError('请选择具体的 Anthropic 连接');
  return { connectionId: isByokProvider(provider) ? legacyConnectionId(userId, provider) : provider, modelId };
}

function selectionTarget(userId: string, value: AiSelection | null) {
  if (!value) return null;
  return parseAiTarget(targetForLegacy(userId, value.provider, value.models[value.provider]!));
}

// A named custom connection is not the same endpoint as a provider's old
// slot, even if it happens to use exactly the same provider and model.
function project(userId: string, target: AiTarget | null, previous: AiSelection | null): AiSelection | null {
  if (!target) return null;
  const id = target.connectionId;
  const provider = id === 'chatgpt' || id === 'workbuddy' ? id :
    BYOK_PROVIDERS.find(slot => legacyConnectionId(userId, slot) === id);
  return provider ? { provider, models: { ...previous?.models, [provider]: target.modelId } } : null;
}

function blockedSlots<T extends Slot>(value: unknown, permitted: readonly T[]): T[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some(item => !permitted.includes(item))) {
    throw new AiConnectionError('模型偏好状态无效');
  }
  return permitted.filter(slot => value.includes(slot));
}

// Old releases accepted some model names which cannot be dispatched today.
// Remember that an active choice needs repair, never its unsafe text. Invalid
// inactive choices are optional memory, not a reason to lose an account backup.
function historical(choice: AiSelection | null, sensitive: (model: string) => boolean) {
  if (!choice) return null;
  const models = Object.fromEntries(Object.entries(choice.models)
    .filter(([, model]) => !sensitive(model) && isModelId(model)));
  return choice.provider !== 'anthropic' && models[choice.provider] ? { provider: choice.provider, models } : null;
}

function read(userId: string, sensitive = accountModelFilter(userId)): State {
  const row = queryOne<Row>('SELECT ai_routing,ai_selection,home FROM orbit_preferences WHERE user_id=?', [userId]);
  let previous: AiSelection | null = null, home = DEFAULT_HOME_PREFERENCES;
  let invalidChat = false, invalidHome = false;
  if (row?.ai_selection != null) {
    try { previous = parseAiSelection(JSON.parse(row.ai_selection)); }
    catch { invalidChat = true; }
  }
  if (row?.home != null) {
    try { home = parseHomePreferences(JSON.parse(row.home)); }
    catch { invalidHome = true; }
  }
  const chat = historical(previous, sensitive);
  const selection = historical(home.selection, sensitive);
  if (!row?.ai_routing) {
    const unavailable: Slot[] = [];
    if (invalidChat || previous && !chat) unavailable.push('default');
    if (invalidHome || home.selection && !selection) unavailable.push('home');
    const target = selectionTarget(userId, selection);
    return { configured: false, chat, home: { ...home, selection }, unavailable, routing: {
      default: selectionTarget(userId, chat), overrides: target ? { home: target } : {},
    } };
  }

  const stored = JSON.parse(row.ai_routing) as AiRouting & { unavailable?: Slot[] };
  const blocked = blockedSlots(stored.unavailable, slots);
  const routing: AiRouting = { default: null, overrides: {} };
  for (const key of slots) {
    const target = key === 'default' ? stored.default : stored.overrides[key];
    if (!target) continue;
    if (sensitive(target.modelId) || !isModelId(target.modelId)) blocked.push(key);
    else if (key === 'default') routing.default = parseAiTarget(target);
    else routing.overrides[key] = parseAiTarget(target);
  }
  const unavailable = slots.filter(key => blocked.includes(key));
  const homeTarget = unavailable.includes('home') ? null : routing.overrides.home ?? routing.default;
  return { configured: true, routing, unavailable, chat: project(userId, routing.default, chat),
    home: { ...home, selection: project(userId, homeTarget, selection) } };
}

export const getAiRouting = (userId: string) => read(userId).routing;
export function configuredTarget(userId: string, feature: string) {
  const { routing, unavailable } = read(userId);
  const key = feature as AiRoutableFeature;
  const override = routing.overrides[key];
  if (unavailable.includes(key) || (!override && unavailable.includes('default'))) {
    throw new AiConnectionError('旧模型偏好无法定位有效连接，请重新选择连接与模型', 409);
  }
  return override ?? routing.default;
}
export function storedAiRouting(userId: string): AiRouting | undefined {
  const state = read(userId);
  return state.configured ? state.routing : undefined;
}

const routingIds = (routing: AiRouting) => [
  ...(routing.default ? [routing.default.modelId] : []),
  ...Object.values(routing.overrides).map(target => target.modelId),
];
const modelIds = (choice: AiSelection | null) => Object.values(choice?.models ?? {});
const revision = (userId: string, { routing, configured, unavailable }: State) => operationDigest({ userId, routing, configured, unavailable });
function checkRevision(actual: string, expected: unknown) {
  if (actual !== expected) throw new AiConnectionError('模型设置已更改，请刷新后重试', 409);
}

export function routingView(userId: string) {
  const state = read(userId);
  return { ...state.routing, configured: state.configured || !!state.unavailable.length, revision: revision(userId, state),
    ...(state.unavailable.length ? { unavailable: state.unavailable } : {}) };
}
export function checkRoutingRevision(userId: string, input: object) {
  // Legacy clients can omit a revision. A deliberate return to inheritance
  // for a blocked feature always requires an up-to-date snapshot.
  for (const field of ['expectedRevision', 'revision'] as const) {
    if (Object.hasOwn(input, field)) checkRevision(revision(userId, read(userId)), (input as Record<string, unknown>)[field]);
  }
}

export const getAiSelection = (userId: string) => read(userId).chat;
export const getHomePreferences = (userId: string) => read(userId).home;
export function homeRevision(userId: string) {
  const { routing, home, configured, unavailable } = read(userId);
  return operationDigest({ userId, home, configured, target: routing.overrides.home ?? routing.default, explicit: !!routing.overrides.home,
    unavailable: unavailable.filter(slot => slot === 'home' || slot === 'default') });
}

// The effective choice and both downgrade projections publish together.
// Changing one slot cannot accidentally unblock another or pin inherited Home.
function save(userId: string, state: State) {
  const { routing } = state;
  const unavailable = state.unavailable.filter(slot => !(slot === 'default' ? routing.default : routing.overrides[slot]));
  const configured = state.configured || unavailable.length > 0;
  const chat = project(userId, routing.default, state.chat);
  const homeTarget = unavailable.includes('home') ? null : routing.overrides.home ?? (configured ? routing.default : null);
  const home = { ...state.home, selection: project(userId, homeTarget, state.home.selection) };
  assertAccountModelsSafe(userId, [...routingIds(routing), ...modelIds(chat), ...modelIds(home.selection)]);
  const stored = unavailable.length ? { ...routing, unavailable } : routing;
  run(`INSERT INTO orbit_preferences(user_id,ai_routing,ai_selection,home) VALUES (?,?,?,?)
    ON CONFLICT(user_id) DO UPDATE SET ai_routing=excluded.ai_routing,ai_selection=excluded.ai_selection,home=excluded.home`,
  [userId, configured ? JSON.stringify(stored) : null, chat ? JSON.stringify(chat) : null, JSON.stringify(home)]);
}

// Invoke before a secret disappears, in the same transaction as its logical
// replacement/removal. Reads alone never mutate historical preferences.
export function pruneMisplacedModels(userId: string, incoming: string[] = []) {
  const containsCredential = accountModelFilter(userId, incoming);
  let misplaced = false;
  const state = read(userId, model => {
    const match = containsCredential(model);
    if (match) misplaced = true;
    return match;
  });
  if (misplaced) save(userId, state);
  pruneCatalogs(userId, containsCredential);
  pruneMisplacedParser(userId, containsCredential);
}

export function pruneMisplacedParser(userId: string, containsCredential = accountModelFilter(userId)) {
  const parser = queryOne<{ preferred_model: string | null }>('SELECT preferred_model FROM users WHERE id=?', [userId]);
  if (parser?.preferred_model && containsCredential(parser.preferred_model)) {
    run('UPDATE users SET preferred_model=NULL WHERE id=?', [userId]);
  }
}

export function storeAiRouting(userId: string, routing: AiRouting, followDefault?: AiRoutableFeature) {
  const state = read(userId);
  if (followDefault !== undefined) state.unavailable = state.unavailable.filter(key => key !== followDefault);
  save(userId, { ...state, routing, configured: true });
}

// Undo the setup dialog's automatic-to-explicit change only. A normal PUT of
// default: null is still an explicit choice and must never re-enable inference.
export function undoAutomaticSetup(userId: string, routing: AiRouting, expectedRevision: string, previousRevision: string) {
  const state = read(userId);
  checkRevision(revision(userId, state), expectedRevision);
  const previous = { ...state, configured: false, routing };
  checkRevision(revision(userId, previous), previousRevision);
  const current = state.routing.default;
  const projectBack = (target: AiTarget | null) => selectionTarget(userId, project(userId, target, null));
  const home = routing.overrides.home;
  if (!state.configured || state.unavailable.length || current?.connectionId !== 'chatgpt'
    || routing.default?.connectionId === 'chatgpt'
    || !isDeepStrictEqual(state.routing, recommendedRouting(routing, current.modelId))
    || !isDeepStrictEqual(routing.default, projectBack(routing.default))
    || !isDeepStrictEqual(routing.overrides, home ? { home: projectBack(home) } : {})) {
    throw new AiConnectionError('无法确认原有自动选择，请重新核对模型设置', 409);
  }
  save(userId, previous);
}

// Removing a link is not an opt-in to the unified editor. Keep the account's
// current storage mode and remove only exact references inside the decision.
export function clearRoutingReferences(userId: string, id: string) {
  const state = read(userId);
  const { routing } = state;
  const cleared: Slot[] = [];
  if (routing.default?.connectionId === id) {
    routing.default = null;
    cleared.push('default');
  }
  for (const feature of AI_ROUTABLE_FEATURES) {
    if (routing.overrides[feature]?.connectionId === id) {
      delete routing.overrides[feature];
      cleared.push(feature);
    }
  }
  if (cleared.length) save(userId, state);
  return cleared;
}

export function setAiSelection(userId: string, value: unknown) {
  const chat = value === null ? null : parseAiSelection(value);
  assertAccountModelsSafe(userId, modelIds(chat));
  const state = read(userId);
  state.routing.default = selectionTarget(userId, chat);
  save(userId, { ...state, chat, configured: state.configured || !!state.unavailable.length });
}

export function setHomePreferences(userId: string, value: HomePreferences, expectedRevision?: unknown) {
  if (expectedRevision !== undefined) checkRevision(homeRevision(userId), expectedRevision);
  const home = parseHomePreferences(value);
  assertAccountModelsSafe(userId, modelIds(home.selection));
  const state = read(userId);
  const target = selectionTarget(userId, home.selection);
  // A legacy Home-only edit must not retire the picker that made it.
  // Without a unified route its projection remains the source on reopen.
  if (!isDeepStrictEqual(target, selectionTarget(userId, state.home.selection))) {
    if (target) state.routing.overrides.home = target;
    else delete state.routing.overrides.home;
  }
  if (!isDeepStrictEqual(state.home, home)) save(userId, { ...state, home });
}

// Portable preferences contain no private connection IDs. Keep a blocked
// choice distinct from an automatic default, including after re-export.
export function exportModelPreferences(userId: string) {
  const { routing, chat, home, unavailable } = read(userId);
  const explicit = routing.overrides.home ? home : { ...home, selection: null };
  const blocked = portableSlots.filter(slot => unavailable.includes(slot));
  return { aiSelection: chat, homePreferences: explicit, ...(blocked.length ? { aiSelectionUnavailable: blocked } : {}) };
}

export function prepareModelRestore(userId: string, data: {
  aiSelection?: unknown; homePreferences?: unknown; aiSelectionUnavailable?: unknown;
}, mode: 'merge' | 'replace', foreign: boolean) {
  const sensitive = accountModelFilter(userId);
  const blocked = blockedSlots(data.aiSelectionUnavailable, portableSlots);
  const previous = data.aiSelection == null ? null : parseAiSelection(data.aiSelection);
  const priorHome = foreign || data.homePreferences == null ? undefined : parseHomePreferences(data.homePreferences);
  const chat = historical(previous, sensitive);
  const selection = historical(priorHome?.selection ?? null, sensitive);
  if (previous && !chat) blocked.push('default');
  if (priorHome?.selection && !selection) blocked.push('home');
  if ((chat && blocked.includes('default')) || (selection && blocked.includes('home'))) {
    throw new AiConnectionError('模型偏好状态冲突');
  }
  const applyChat = !!previous || blocked.includes('default') || mode === 'replace';
  const applyHomeModel = (!foreign && (!!priorHome?.selection || blocked.includes('home'))) || mode === 'replace';
  return () => {
    if (!applyChat && !applyHomeModel && !priorHome) return;
    const state = read(userId);
    function mark(slot: PortableSlot) {
      state.unavailable = state.unavailable.filter(item => item !== slot);
      if (blocked.includes(slot) && (slot === 'default' || !foreign)) state.unavailable.push(slot);
    }
    if (applyChat) {
      state.chat = chat;
      state.routing.default = selectionTarget(userId, chat);
      mark('default');
    }
    // A null portable selection cannot tell custom routing from inheritance.
    // Merge switches independently and leave an existing target or block alone.
    if (priorHome) state.home = { ...priorHome, selection: state.home.selection };
    else if (mode === 'replace') state.home = DEFAULT_HOME_PREFERENCES;
    if (applyHomeModel) {
      state.home = { ...state.home, selection };
      const homeTarget = selectionTarget(userId, selection);
      if (homeTarget) state.routing.overrides.home = homeTarget;
      else delete state.routing.overrides.home;
      mark('home');
    }
    // A portable backup contains no evidence that the owner opted into the
    // unified editor. A merge never changes this choice. A replace with no
    // surviving targets returns to the historical unconfigured state.
    if (mode === 'replace' && !state.routing.default && !Object.keys(state.routing.overrides).length) {
      state.configured = false;
    }
    save(userId, state);
  };
}
