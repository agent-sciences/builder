import { systemSchema, type AgentSystem } from '../core/schema.ts';

export type DraftOrigin =
  | { kind: 'starter'; starterId: string }
  | { kind: 'repo'; repo: string; ref: string; subdir: string; label: string }
  | { kind: 'share'; label: string }
  | { kind: 'file'; label: string }
  | { kind: 'blank'; label: string };

export interface DraftRecord {
  key: string;
  origin: DraftOrigin;
  baseRevision: string;
  system: AgentSystem;
  updatedAt: number;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export const STORAGE_DRAFTS = 'agent-systems:v3:drafts';
export const STORAGE_LAST_ACTIVE = 'agent-systems:v3:last-active';

function defaultStorage(): StorageLike | undefined {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Where the last-open draft is remembered. It lasts for one browser tab, so a reload brings the
 * draft back, while a later visit starts on the default workflow with the draft listed under
 * "Your drafts".
 */
function defaultSessionStorage(): StorageLike | undefined {
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage : undefined;
  } catch {
    return undefined;
  }
}

export function starterDraftKey(starterId: string): string {
  return `starter:${starterId}`;
}

export function repoDraftKey(repo: string, ref = 'main', subdir = ''): string {
  const cleanSubdir = subdir.replace(/^\/+|\/+$/g, '');
  return `repo:${repo.trim().toLowerCase()}@${ref.trim() || 'main'}:${cleanSubdir}`;
}

export function shareDraftKey(baseRevision: string): string {
  return `share:${baseRevision.slice(0, 12)}`;
}

export function createLocalDraftKey(kind: 'blank' | 'file'): string {
  const rand = Math.random().toString(36).slice(2, 6);
  return `local:${kind}-${Date.now().toString(36)}-${rand}`;
}

const STALE_PREFIX = 'stale:';

/** Key under which a draft is parked when the workflow it was based on has changed. */
export function staleDraftKey(key: string): string {
  return `${STALE_PREFIX}${key}`;
}

export function isStaleDraftKey(key: string): boolean {
  return key.startsWith(STALE_PREFIX);
}

function isValidOrigin(value: unknown): value is DraftOrigin {
  if (!value || typeof value !== 'object') return false;
  const o = value as Record<string, unknown>;
  switch (o.kind) {
    case 'starter':
      return typeof o.starterId === 'string' && o.starterId.length > 0;
    case 'repo':
      return (
        typeof o.repo === 'string' &&
        typeof o.ref === 'string' &&
        typeof o.subdir === 'string' &&
        typeof o.label === 'string'
      );
    case 'share':
    case 'file':
    case 'blank':
      return typeof o.label === 'string';
    default:
      return false;
  }
}

/** Names the strict schema requires to be non-empty, but which a user can leave empty mid-edit. */
function fillEmptyNames(system: Record<string, unknown>): void {
  const fill = (target: unknown, key: string) => {
    if (target && typeof target === 'object') {
      const rec = target as Record<string, unknown>;
      if (typeof rec[key] === 'string' && !rec[key].trim()) rec[key] = 'x';
    }
  };
  fill(system, 'name');
  fill(system, 'outputName');
  if (Array.isArray(system.inputs)) for (const input of system.inputs) fill(input, 'name');
  if (Array.isArray(system.steps)) for (const step of system.steps) fill(step, 'name');
}

/**
 * Reads a stored draft's workflow. A draft is kept exactly as the user left it, including
 * while a name is empty (the editor reports that as a problem to fix). Only a draft whose
 * shape is wrong beyond that is dropped, since the editor could not show it.
 */
export function parseDraftSystem(value: unknown): AgentSystem | undefined {
  const strict = systemSchema.safeParse(value);
  if (strict.success) return strict.data;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const filled = structuredClone(value) as Record<string, unknown>;
  fillEmptyNames(filled);
  if (!systemSchema.safeParse(filled).success) return undefined;
  return structuredClone(value) as AgentSystem;
}

export function loadDrafts(
  storage: StorageLike | undefined = defaultStorage(),
): Record<string, DraftRecord> {
  if (!storage) return {};
  const result: Record<string, DraftRecord> = {};
  try {
    const raw = storage.getItem(STORAGE_DRAFTS);
    if (raw) {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [key, entry] of Object.entries(parsed as Record<string, unknown>)) {
          if (!entry || typeof entry !== 'object') continue;
          const rec = entry as Record<string, unknown>;
          if (
            typeof rec.key !== 'string' ||
            rec.key !== key ||
            !isValidOrigin(rec.origin) ||
            typeof rec.baseRevision !== 'string' ||
            typeof rec.updatedAt !== 'number'
          ) {
            continue;
          }
          const parsedSystem = parseDraftSystem(rec.system);
          if (parsedSystem) {
            result[key] = {
              key,
              origin: rec.origin,
              baseRevision: rec.baseRevision,
              system: parsedSystem,
              updatedAt: rec.updatedAt,
            };
          }
        }
      }
      return result;
    }
  } catch {
    /* Ignore storage errors. */
  }
  return result;
}

function persistDrafts(
  drafts: Record<string, DraftRecord>,
  storage: StorageLike | undefined = defaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(STORAGE_DRAFTS, JSON.stringify(drafts));
  } catch {
    /* Ignore storage quota errors. */
  }
}

export function upsertDraft(
  record: DraftRecord,
  storage: StorageLike | undefined = defaultStorage(),
): Record<string, DraftRecord> {
  const next = { ...loadDrafts(storage), [record.key]: record };
  persistDrafts(next, storage);
  return next;
}

export function deleteDraft(
  key: string,
  storage: StorageLike | undefined = defaultStorage(),
  session: StorageLike | undefined = defaultSessionStorage(),
): Record<string, DraftRecord> {
  const next = { ...loadDrafts(storage) };
  delete next[key];
  persistDrafts(next, storage);
  if (getLastActiveDraftKey(session) === key) {
    setLastActiveDraftKey(undefined, session);
  }
  return next;
}

/**
 * Move a draft whose source has changed out of the autosave slot and into a parked slot.
 * Later edits to the current version save under the original key and cannot touch the
 * parked draft; it stays until the user opens or discards it.
 */
export function parkStaleDraft(
  key: string,
  storage: StorageLike | undefined = defaultStorage(),
): Record<string, DraftRecord> {
  const current = loadDrafts(storage);
  const record = current[key];
  if (!record) return current;
  const parkedKey = staleDraftKey(key);
  const next = { ...current, [parkedKey]: { ...record, key: parkedKey } };
  delete next[key];
  persistDrafts(next, storage);
  return next;
}

export function getLastActiveDraftKey(
  storage: StorageLike | undefined = defaultSessionStorage(),
): string | undefined {
  if (!storage) return undefined;
  try {
    return storage.getItem(STORAGE_LAST_ACTIVE) || undefined;
  } catch {
    return undefined;
  }
}

export function setLastActiveDraftKey(
  key: string | undefined,
  storage: StorageLike | undefined = defaultSessionStorage(),
): void {
  if (!storage) return;
  try {
    if (key) {
      storage.setItem(STORAGE_LAST_ACTIVE, key);
    } else {
      storage.removeItem(STORAGE_LAST_ACTIVE);
    }
  } catch {
    /* Ignore storage errors. */
  }
}

export function draftSubtitle(origin: DraftOrigin): string {
  switch (origin.kind) {
    case 'blank':
      return 'Blank draft';
    case 'file':
      return origin.label || 'Imported file';
    case 'share':
      return 'Shared link';
    case 'repo':
      return origin.label || origin.repo;
    case 'starter':
      return 'Starter';
  }
}
