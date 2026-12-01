import { useCallback, useEffect, useRef, useState } from 'react';
import {
  newBlankSystem,
  sameExampleRun,
  systemRevision,
  type AgentSystem,
} from '../core/schema.ts';
import { normalizeSystem } from '../core/graph.ts';
import { DEFAULT_STARTER, findStarter } from '../core/starters.ts';
import {
  createLocalDraftKey,
  deleteDraft,
  isStaleDraftKey,
  loadDrafts,
  parkStaleDraft,
  setLastActiveDraftKey,
  staleDraftKey,
  starterDraftKey,
  upsertDraft,
  type DraftOrigin,
  type DraftRecord,
  type StorageLike,
} from './drafts.ts';

export type ActiveWorkflowMeta = {
  key: string;
  origin: DraftOrigin;
  baseSystem?: AgentSystem;
  baseRevision: string;
};

export type StaleDraftConflict = {
  /** Key of the parked draft (see staleDraftKey). */
  key: string;
  draft: DraftRecord;
  sourceName: string;
};

export type RemovedDraft = {
  record: DraftRecord;
  wasActive: boolean;
};

/**
 * Older edits the user chose to open (see `openParkedWorkflowEdits`), so undoing that choice
 * re-parks them instead of leaving them stranded on the redo stack.
 */
export type AdoptedEdits = {
  before: AgentSystem;
  after: AgentSystem;
  conflict: StaleDraftConflict;
  parked: boolean;
};

export interface WorkflowStoreState {
  system: AgentSystem;
  past: AgentSystem[];
  future: AgentSystem[];
  activeMeta: ActiveWorkflowMeta;
  drafts: Record<string, DraftRecord>;
  staleDraft?: StaleDraftConflict;
  removedDraft?: RemovedDraft;
  resetUndo?: AgentSystem;
  adoptedEdits?: AdoptedEdits;
  historyGroupKey: string | null;
}

export interface StorePersistence {
  storage?: StorageLike;
  session?: StorageLike;
  onDraftSynced?: (meta: ActiveWorkflowMeta, saved: boolean) => void;
}

interface OpenSourceOptions {
  rememberAsLastActive?: boolean;
  /** A prefilled article link opens the published version and keeps earlier edits separately. */
  freshIfEdited?: boolean;
}

export interface CommitOptions {
  recordHistory?: boolean;
  historyGroup?: string;
  /** Default `true` for interactive edits; `false` for exact restores like Reset or parked drafts. */
  normalize?: boolean;
  notes?: string[];
  /** Internal flag used only by `resetWorkflowToBase` so `resetUndo` stays set for that step. */
  keepResetUndo?: boolean;
}

export const HISTORY_COALESCE_MS = 1000;
const MAX_HISTORY = 50;

/** Step positions are computed from wiring, so any stored visual layout is dropped on load. */
export function stripLayout(system: AgentSystem): AgentSystem {
  const { layout: _layout, ...rest } = system;
  return rest;
}

export function defaultStarterMeta(starter: AgentSystem = DEFAULT_STARTER): ActiveWorkflowMeta {
  return {
    key: starterDraftKey(starter.id),
    origin: { kind: 'starter', starterId: starter.id },
    baseSystem: structuredClone(starter),
    baseRevision: systemRevision(starter),
  };
}

export function createInitialWorkflowState(
  initialSystem: AgentSystem = DEFAULT_STARTER,
  persistence?: StorePersistence,
): WorkflowStoreState {
  return {
    system: structuredClone(initialSystem),
    past: [],
    future: [],
    activeMeta: defaultStarterMeta(initialSystem),
    drafts: loadDrafts(persistence?.storage),
    historyGroupKey: null,
  };
}

function syncDraftRecord(
  nextSystem: AgentSystem,
  meta: ActiveWorkflowMeta,
  persistence?: StorePersistence,
): Record<string, DraftRecord> {
  const storage = persistence?.storage;
  const session = persistence?.session;
  const nextRev = systemRevision(nextSystem);

  if (meta.origin.kind === 'blank' || meta.origin.kind === 'file') {
    const updated = upsertDraft(
      {
        key: meta.key,
        origin: meta.origin,
        baseRevision: meta.baseRevision,
        system: nextSystem,
        updatedAt: Date.now(),
      },
      storage,
    );
    setLastActiveDraftKey(meta.key, session);
    persistence?.onDraftSynced?.(meta, true);
    return updated;
  }

  const exampleEdited = meta.baseSystem
    ? !sameExampleRun(nextSystem.exampleRun, meta.baseSystem.exampleRun)
    : false;
  if (nextRev !== meta.baseRevision || exampleEdited) {
    const updated = upsertDraft(
      {
        key: meta.key,
        origin: meta.origin,
        baseRevision: meta.baseRevision,
        system: nextSystem,
        updatedAt: Date.now(),
      },
      storage,
    );
    if (meta.origin.kind === 'share' || meta.origin.kind === 'starter') {
      setLastActiveDraftKey(meta.key, session);
    }
    persistence?.onDraftSynced?.(meta, true);
    return updated;
  }

  const updated = deleteDraft(meta.key, storage, session);
  persistence?.onDraftSynced?.(meta, false);
  if (meta.origin.kind === 'starter') {
    setLastActiveDraftKey(meta.key, session);
  }
  return updated;
}

export function flushWorkflowHistoryGroup(state: WorkflowStoreState): WorkflowStoreState {
  return state.historyGroupKey === null ? state : { ...state, historyGroupKey: null };
}

/**
 * Pure transition for committing a workflow change. Interactive edits (`normalize !== false`)
 * route through `normalizeSystem(state.system, candidate)` and clear `resetUndo` (`B9`) so a
 * stale "Undo reset" banner can never survive later edits and overwrite new work.
 */
export function commitWorkflowChange(
  state: WorkflowStoreState,
  candidate: AgentSystem,
  opts: CommitOptions = {},
  persistence?: StorePersistence,
): { state: WorkflowStoreState; notes: string[] } {
  const recordHistory = opts.recordHistory ?? true;
  const groupKey = opts.historyGroup;
  const shouldNormalize = opts.normalize ?? true;

  let nextSystem = candidate;
  const notes: string[] = [...(opts.notes ?? [])];
  if (shouldNormalize) {
    const normalized = normalizeSystem(state.system, candidate);
    nextSystem = normalized.system;
    for (const note of normalized.notes) {
      if (!notes.includes(note)) notes.push(note);
    }
  }

  let past = state.past;
  let future = state.future;
  let historyGroupKey = state.historyGroupKey;

  if (recordHistory) {
    if (groupKey && state.historyGroupKey === groupKey) {
      historyGroupKey = groupKey;
    } else {
      past = [...state.past.slice(-(MAX_HISTORY - 1)), state.system];
      future = [];
      historyGroupKey = groupKey ?? null;
    }
  }

  const drafts = syncDraftRecord(nextSystem, state.activeMeta, persistence);
  return {
    state: {
      ...state,
      system: nextSystem,
      past,
      future,
      drafts,
      historyGroupKey,
      resetUndo: opts.keepResetUndo ? state.resetUndo : undefined,
    },
    notes,
  };
}

/**
 * Pure Undo/Redo transition. Clears `historyGroupKey` and `resetUndo` (`B9`), and re-parks or
 * un-parks `adoptedEdits` when crossing the boundary of "Open my edits".
 */
export function applyWorkflowUndo(
  state: WorkflowStoreState,
  redo = false,
  persistence?: StorePersistence,
): WorkflowStoreState {
  const sourceStack = redo ? state.future : state.past;
  if (sourceStack.length === 0) {
    return flushWorkflowHistoryGroup(state);
  }
  const next = sourceStack[sourceStack.length - 1];
  const remainingSource = sourceStack.slice(0, -1);
  const nextPast = redo ? [...state.past, state.system] : remainingSource;
  const nextFuture = redo ? remainingSource : [...state.future, state.system];

  let drafts = syncDraftRecord(next, state.activeMeta, persistence);
  let staleDraft = state.staleDraft;
  let adoptedEdits = state.adoptedEdits;

  if (adoptedEdits && !adoptedEdits.parked && next === adoptedEdits.before) {
    adoptedEdits = { ...adoptedEdits, parked: true };
    drafts = upsertDraft(adoptedEdits.conflict.draft, persistence?.storage);
    staleDraft = adoptedEdits.conflict;
  } else if (adoptedEdits && adoptedEdits.parked && next === adoptedEdits.after) {
    adoptedEdits = { ...adoptedEdits, parked: false };
    drafts = deleteDraft(adoptedEdits.conflict.key, persistence?.storage, persistence?.session);
    staleDraft = undefined;
  }

  return {
    ...state,
    system: next,
    past: nextPast,
    future: nextFuture,
    drafts,
    staleDraft,
    adoptedEdits,
    historyGroupKey: null,
    resetUndo: undefined,
  };
}

export function resetWorkflowToBase(
  state: WorkflowStoreState,
  persistence?: StorePersistence,
): WorkflowStoreState {
  const base = state.activeMeta.baseSystem;
  if (!base) return state;
  const restored = stripLayout(structuredClone(base));
  const withResetUndo: WorkflowStoreState = { ...state, resetUndo: state.system };
  return commitWorkflowChange(
    withResetUndo,
    restored,
    { recordHistory: true, normalize: false, keepResetUndo: true },
    persistence,
  ).state;
}

export function undoWorkflowReset(
  state: WorkflowStoreState,
  persistence?: StorePersistence,
): WorkflowStoreState {
  if (!state.resetUndo) return state;
  return commitWorkflowChange(
    state,
    state.resetUndo,
    { recordHistory: true, normalize: false },
    persistence,
  ).state;
}

export function openParkedWorkflowEdits(
  state: WorkflowStoreState,
  persistence?: StorePersistence,
): WorkflowStoreState {
  if (!state.staleDraft) return state;
  const before = state.system;
  const after = stripLayout(structuredClone(state.staleDraft.draft.system));
  const conflict = state.staleDraft;
  const committed = commitWorkflowChange(
    state,
    after,
    { recordHistory: true, normalize: false },
    persistence,
  ).state;
  const drafts = deleteDraft(conflict.key, persistence?.storage, persistence?.session);
  return {
    ...committed,
    drafts,
    staleDraft: undefined,
    adoptedEdits: { before, after, conflict, parked: false },
  };
}

export function openSourceWorkflowState(
  state: WorkflowStoreState,
  base: AgentSystem,
  origin: DraftOrigin,
  key: string,
  opts: OpenSourceOptions = {},
  persistence?: StorePersistence,
): WorkflowStoreState {
  const storage = persistence?.storage;
  const session = persistence?.session;
  let currentDrafts = loadDrafts(storage);
  const baseRev = systemRevision(base);
  if (opts.freshIfEdited && currentDrafts[key]) {
    key = createLocalDraftKey('file');
    origin = { kind: 'file', label: base.name };
  }
  if (currentDrafts[key] && currentDrafts[key].baseRevision !== baseRev) {
    currentDrafts = parkStaleDraft(key, storage);
  }
  const existing = currentDrafts[key];
  const effective = stripLayout(structuredClone(existing ? existing.system : base));
  const parked = currentDrafts[staleDraftKey(key)];

  if (opts.rememberAsLastActive && origin.kind !== 'file') {
    setLastActiveDraftKey(key, session);
  }

  return {
    ...state,
    system: effective,
    past: [],
    future: [],
    activeMeta: {
      key,
      origin,
      baseSystem: structuredClone(base),
      baseRevision: baseRev,
    },
    drafts: currentDrafts,
    staleDraft: parked ? { key: parked.key, draft: parked, sourceName: base.name } : undefined,
    resetUndo: undefined,
    adoptedEdits: undefined,
    historyGroupKey: null,
  };
}

export function openStoredDraftState(
  state: WorkflowStoreState,
  record: DraftRecord,
  persistence?: StorePersistence,
  repoBase?: AgentSystem,
): WorkflowStoreState {
  const storage = persistence?.storage;
  const session = persistence?.session;
  const effective = stripLayout(structuredClone(record.system));
  const baseSystem =
    record.origin.kind === 'starter' ? findStarter(record.origin.starterId) : repoBase;
  const currentDrafts = loadDrafts(storage);
  const parked = currentDrafts[staleDraftKey(record.key)];

  if (record.origin.kind !== 'repo') {
    setLastActiveDraftKey(record.key, session);
  }

  return {
    ...state,
    system: effective,
    past: [],
    future: [],
    activeMeta: {
      key: record.key,
      origin: record.origin,
      baseSystem,
      baseRevision: record.baseRevision,
    },
    drafts: currentDrafts,
    staleDraft: parked
      ? { key: parked.key, draft: parked, sourceName: record.system.name }
      : undefined,
    resetUndo: undefined,
    adoptedEdits: undefined,
    historyGroupKey: null,
  };
}

export function createBlankWorkflowState(state: WorkflowStoreState): WorkflowStoreState {
  const blank = newBlankSystem();
  const key = createLocalDraftKey('blank');
  const origin: DraftOrigin = { kind: 'blank', label: 'Blank draft' };
  return {
    ...state,
    system: blank,
    past: [],
    future: [],
    activeMeta: { key, origin, baseRevision: systemRevision(blank) },
    staleDraft: undefined,
    resetUndo: undefined,
    adoptedEdits: undefined,
    historyGroupKey: null,
  };
}

export function openFileWorkflowState(
  state: WorkflowStoreState,
  loaded: AgentSystem,
  filename: string,
  persistence?: StorePersistence,
): WorkflowStoreState {
  const storage = persistence?.storage;
  const session = persistence?.session;
  const laidOut = stripLayout(loaded);
  const key = createLocalDraftKey('file');
  const origin: DraftOrigin = { kind: 'file', label: filename };
  const rev = systemRevision(laidOut);
  const record: DraftRecord = {
    key,
    origin,
    baseRevision: rev,
    system: laidOut,
    updatedAt: Date.now(),
  };
  const updatedDrafts = upsertDraft(record, storage);
  setLastActiveDraftKey(key, session);

  return {
    ...state,
    system: laidOut,
    past: [],
    future: [],
    activeMeta: {
      key,
      origin,
      baseSystem: structuredClone(laidOut),
      baseRevision: rev,
    },
    drafts: updatedDrafts,
    staleDraft: undefined,
    resetUndo: undefined,
    adoptedEdits: undefined,
    historyGroupKey: null,
  };
}

export function removeDraftState(
  state: WorkflowStoreState,
  draftKey: string,
  persistence?: StorePersistence,
): { state: WorkflowStoreState; wasActive: boolean } {
  const storage = persistence?.storage;
  const session = persistence?.session;
  const record = loadDrafts(storage)[draftKey];
  const wasActive = state.activeMeta.key === draftKey;
  const updated = deleteDraft(draftKey, storage, session);

  return {
    wasActive,
    state: {
      ...state,
      drafts: updated,
      removedDraft: record ? { record, wasActive } : state.removedDraft,
      adoptedEdits: state.adoptedEdits?.conflict.key === draftKey ? undefined : state.adoptedEdits,
      staleDraft: state.staleDraft?.key === draftKey ? undefined : state.staleDraft,
    },
  };
}

export function undoRemoveDraftState(
  state: WorkflowStoreState,
  persistence?: StorePersistence,
): { state: WorkflowStoreState; reopenRecord?: DraftRecord } {
  if (!state.removedDraft) return { state };
  const { record, wasActive } = state.removedDraft;
  const updated = upsertDraft(record, persistence?.storage);
  let staleDraft = state.staleDraft;
  let reopenRecord: DraftRecord | undefined;

  if (isStaleDraftKey(record.key)) {
    if (staleDraftKey(state.activeMeta.key) === record.key) {
      staleDraft = { key: record.key, draft: record, sourceName: state.system.name };
    }
  } else if (wasActive) {
    reopenRecord = record;
  }

  return {
    reopenRecord,
    state: {
      ...state,
      drafts: updated,
      removedDraft: undefined,
      staleDraft,
    },
  };
}

/**
 * React store holding workflow state, undo/redo history, drafts, stale-draft recovery, and
 * reset-undo strictly in React state (zero ref reads during render).
 */
export function useWorkflowStore(onDraftSynced?: StorePersistence['onDraftSynced']) {
  const [state, setState] = useState<WorkflowStoreState>(() => createInitialWorkflowState());
  const stateRef = useRef(state);
  const coalesceTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const clearCoalesceTimer = useCallback(() => {
    if (coalesceTimer.current !== undefined) {
      clearTimeout(coalesceTimer.current);
      coalesceTimer.current = undefined;
    }
  }, []);

  const persistence = useCallback((): StorePersistence => ({ onDraftSynced }), [onDraftSynced]);

  const applyState = useCallback((next: WorkflowStoreState) => {
    stateRef.current = next;
    setState(next);
  }, []);

  const flushHistoryGroup = useCallback(() => {
    clearCoalesceTimer();
    const next = flushWorkflowHistoryGroup(stateRef.current);
    if (next !== stateRef.current) applyState(next);
  }, [applyState, clearCoalesceTimer]);

  useEffect(() => () => clearCoalesceTimer(), [clearCoalesceTimer]);

  const commitChange = useCallback(
    (
      candidate: AgentSystem,
      commitOpts: CommitOptions = {},
    ): { system: AgentSystem; notes: string[] } => {
      clearCoalesceTimer();
      const result = commitWorkflowChange(stateRef.current, candidate, commitOpts, persistence());
      applyState(result.state);
      if ((commitOpts.recordHistory ?? true) && commitOpts.historyGroup) {
        coalesceTimer.current = setTimeout(() => {
          coalesceTimer.current = undefined;
          const flushed = flushWorkflowHistoryGroup(stateRef.current);
          if (flushed !== stateRef.current) applyState(flushed);
        }, HISTORY_COALESCE_MS);
      }
      return { system: result.state.system, notes: result.notes };
    },
    [applyState, clearCoalesceTimer, persistence],
  );

  const commitEdit = useCallback(
    (candidate: AgentSystem, commitOpts: Omit<CommitOptions, 'normalize'> = {}) =>
      commitChange(candidate, { ...commitOpts, normalize: true }),
    [commitChange],
  );

  const applyUndo = useCallback(
    (redo = false) => {
      clearCoalesceTimer();
      const next = applyWorkflowUndo(stateRef.current, redo, persistence());
      applyState(next);
    },
    [applyState, clearCoalesceTimer, persistence],
  );

  const resetToBase = useCallback((): AgentSystem | undefined => {
    clearCoalesceTimer();
    const next = resetWorkflowToBase(stateRef.current, persistence());
    if (next === stateRef.current) return undefined;
    applyState(next);
    return next.system;
  }, [applyState, clearCoalesceTimer, persistence]);

  const undoReset = useCallback(() => {
    clearCoalesceTimer();
    const next = undoWorkflowReset(stateRef.current, persistence());
    applyState(next);
  }, [applyState, clearCoalesceTimer, persistence]);

  const dismissResetUndo = useCallback(() => {
    if (!stateRef.current.resetUndo) return;
    applyState({ ...stateRef.current, resetUndo: undefined });
  }, [applyState]);

  const openParkedEdits = useCallback(() => {
    clearCoalesceTimer();
    const next = openParkedWorkflowEdits(stateRef.current, persistence());
    applyState(next);
  }, [applyState, clearCoalesceTimer, persistence]);

  const openSourceWorkflow = useCallback(
    (
      base: AgentSystem,
      origin: DraftOrigin,
      key: string,
      openOpts: OpenSourceOptions = {},
    ): AgentSystem => {
      clearCoalesceTimer();
      const next = openSourceWorkflowState(
        stateRef.current,
        base,
        origin,
        key,
        openOpts,
        persistence(),
      );
      applyState(next);
      return next.system;
    },
    [applyState, clearCoalesceTimer, persistence],
  );

  const openStoredDraft = useCallback(
    (record: DraftRecord, repoBase?: AgentSystem): AgentSystem => {
      clearCoalesceTimer();
      const next = openStoredDraftState(stateRef.current, record, persistence(), repoBase);
      applyState(next);
      return next.system;
    },
    [applyState, clearCoalesceTimer, persistence],
  );

  const createBlankWorkflow = useCallback((): AgentSystem => {
    clearCoalesceTimer();
    const next = createBlankWorkflowState(stateRef.current);
    applyState(next);
    return next.system;
  }, [applyState, clearCoalesceTimer]);

  const openLoadedFile = useCallback(
    (loaded: AgentSystem, filename: string): AgentSystem => {
      clearCoalesceTimer();
      const next = openFileWorkflowState(stateRef.current, loaded, filename, persistence());
      applyState(next);
      return next.system;
    },
    [applyState, clearCoalesceTimer, persistence],
  );

  const removeDraft = useCallback(
    (draftKey: string): { wasActive: boolean } => {
      const result = removeDraftState(stateRef.current, draftKey, persistence());
      applyState(result.state);
      return { wasActive: result.wasActive };
    },
    [applyState, persistence],
  );

  const undoRemoveDraft = useCallback((): { reopenRecord?: DraftRecord } => {
    const result = undoRemoveDraftState(stateRef.current, persistence());
    applyState(result.state);
    return { reopenRecord: result.reopenRecord };
  }, [applyState, persistence]);

  const dismissRemovedDraft = useCallback(() => {
    if (!stateRef.current.removedDraft) return;
    applyState({ ...stateRef.current, removedDraft: undefined });
  }, [applyState]);

  const getCurrentSystem = useCallback(() => stateRef.current.system, []);
  const getCurrentMeta = useCallback(() => stateRef.current.activeMeta, []);

  return {
    state,
    system: state.system,
    activeMeta: state.activeMeta,
    drafts: state.drafts,
    staleDraft: state.staleDraft,
    removedDraft: state.removedDraft,
    resetUndo: state.resetUndo,
    canUndo: state.past.length > 0,
    canRedo: state.future.length > 0,
    getCurrentSystem,
    getCurrentMeta,
    commitChange,
    commitEdit,
    applyUndo,
    flushHistoryGroup,
    resetToBase,
    undoReset,
    dismissResetUndo,
    openParkedEdits,
    openSourceWorkflow,
    openStoredDraft,
    createBlankWorkflow,
    openLoadedFile,
    removeDraft,
    undoRemoveDraft,
    dismissRemovedDraft,
  };
}
