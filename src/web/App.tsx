import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import {
  DEFAULT_WORKFLOW_ID,
  DEFAULT_WORKFLOW_NAME,
  decodeShareFragment,
  deleteStep,
  followOutputName,
  hasExampleRun,
  newBlankSystem,
  sameExampleRun,
  slugifyId,
  systemRevision,
  validateSystem,
  type AgentSystem,
  type RepoIndex,
} from '../core/schema.ts';
import {
  describePlacement,
  duplicateStep,
  insertComponent,
  type ComponentInsertResult,
} from '../core/flow.ts';
import { findRailItem, resolveRailItemId, type RailItemId } from '../core/components.ts';
import {
  assessForAuthor,
  assessPlatform,
  estimateCalls,
  groupFindings,
  type PlatformId,
  type PlatformFinding,
} from '../core/platforms.ts';
import { fetchRepoCatalog, loadFromGitHub, type GitHubLoadResult } from '../core/github.ts';
import {
  DEFAULT_STARTER,
  DEFAULT_STARTER_REF,
  DEFAULT_STARTER_REPO,
  findStarter,
  isPublishedStarter,
  matchOfficialStarter,
} from '../core/starters.ts';
import type { InputValues } from '../core/compile.ts';
import {
  createLocalDraftKey,
  deleteDraft,
  getLastActiveDraftKey,
  isStaleDraftKey,
  loadDrafts,
  parkStaleDraft,
  repoDraftKey,
  setLastActiveDraftKey,
  shareDraftKey,
  staleDraftKey,
  starterDraftKey,
  upsertDraft,
  type DraftOrigin,
  type DraftRecord,
} from './drafts.ts';
import { Flow, STEP_DRAG_TYPE } from './Flow.tsx';
import { Palette } from './Palette.tsx';
import { Inspector } from './Inspector.tsx';
import { RunDialog, type HostedWorkflowSource } from './RunDialog.tsx';
import { ExampleDialog } from './ExampleDialog.tsx';
import { TitleMenu, type LoadedCatalog, type MenuTools } from './TitleMenu.tsx';
import { loadAlsoCheck, loadPlatform, saveAlsoCheck, savePlatform } from './prefs.ts';
import { ChecksChip, checksState, type PlatformCheck } from './ChecksChip.tsx';
import {
  ChevronDownIcon,
  PencilIcon,
  PlayIcon,
  RedoIcon,
  UndoIcon,
  WarningIcon,
} from './icons.tsx';
import { ShareModal } from './ShareModal.tsx';
import { OpenRepoModal } from './OpenRepoModal.tsx';

type ExternalSource = {
  label: string;
  repo?: string;
  ref?: string;
  subdir?: string;
  revision?: string;
  catalog?: RepoIndex;
};

type ActiveWorkflowMeta = {
  key: string;
  origin: DraftOrigin;
  baseSystem?: AgentSystem;
  baseRevision: string;
};

type StaleDraftConflict = {
  /** Key of the parked draft (see staleDraftKey). */
  key: string;
  draft: DraftRecord;
  sourceName: string;
};

type RemovedDraft = {
  record: DraftRecord;
  wasActive: boolean;
};

/** A workflow the address asked for that could not be opened: what it was, and why. */
type LoadError = {
  what: string;
  reason: string;
};

/** A rail item picked up from the palette, waiting for a click on a slot in the flow. */
type HeldItem = {
  itemId: RailItemId;
  /** Picked up from the keyboard, so focus moves to the first slot. */
  keyboard: boolean;
};

/** A step (or 2-step motif) that was just added: the status line and what to flash briefly. */
type Placement = {
  stepIds: string[];
  message: string;
  changedEdges: string[];
  outputMoved: boolean;
};

const HISTORY_COALESCE_MS = 1000;
/** How long the marks on a newly added step and its connectors stay. */
const PLACEMENT_FLASH_MS = 1500;
/** How long the line that says what was added stays, unless dismissed or overtaken first. */
const PLACEMENT_NOTE_MS = 10_000;

/** Replaces the query string and clears any #s= fragment. */
function replaceUrl(search: string): void {
  const next = new URL(window.location.href);
  const query = new URLSearchParams(search).toString();
  next.search = query ? `?${query}` : '';
  next.hash = '';
  window.history.replaceState(null, '', next);
}

/** Removes query parameters that say how the page was opened, leaving the rest and the hash. */
function dropUrlParams(...names: string[]): void {
  const next = new URL(window.location.href);
  if (!names.some((name) => next.searchParams.has(name))) return;
  for (const name of names) next.searchParams.delete(name);
  window.history.replaceState(null, '', next);
}

function hasRunInputs(params: URLSearchParams): boolean {
  return params.has('task') || Array.from(params.keys()).some((key) => key.startsWith('input.'));
}

function linkedInputs(system: AgentSystem, params?: URLSearchParams): InputValues {
  const values: InputValues = {};
  for (const [index, input] of system.inputs.entries()) {
    const value = params?.get(`input.${input.id}`) ?? (index === 0 ? params?.get('task') : null);
    if (value != null) values[input.id] = value;
  }
  return values;
}

/** An ordinary article link opens the published example. An edited link resumes its draft. */
function markArticleDraft(meta: ActiveWorkflowMeta): void {
  const params = new URLSearchParams(window.location.search);
  if (!params.has('repo') || params.has('draft')) return;
  if (meta.origin.kind !== 'file' && !hasRunInputs(params)) return;

  if (hasRunInputs(params) && meta.baseSystem) {
    // Bind the positional task to its published input before the user can reorder inputs.
    const values = linkedInputs(meta.baseSystem, params);
    params.delete('task');
    params.set('run', '0');
    for (const [id, value] of Object.entries(values)) params.set(`input.${id}`, value);
  }
  params.set('draft', meta.key);
  replaceUrl(params.toString());
}

/** Links with inputs open Run by default. Article links use run=0 to show the workflow first. */
function opensRunDialog(): boolean {
  if (typeof window === 'undefined') return false;
  const params = new URLSearchParams(window.location.search);
  const run = params.get('run');
  return run === '1' || (run !== '0' && hasRunInputs(params));
}

/** The repository the host page names as holding the built-in starters, if it names one. */
function hostStarterRepo(): string | undefined {
  if (typeof document === 'undefined') return undefined;
  return document.body.dataset.starterRepo?.trim() || undefined;
}

/** Step positions are computed from the wiring, so any stored layout is dropped on load. */
function stripLayout(system: AgentSystem): AgentSystem {
  const { layout: _layout, ...rest } = system;
  return rest;
}

function defaultStarterMeta(): ActiveWorkflowMeta {
  const starter = DEFAULT_STARTER;
  return {
    key: starterDraftKey(starter.id),
    origin: { kind: 'starter', starterId: starter.id },
    baseSystem: structuredClone(starter),
    baseRevision: systemRevision(starter),
  };
}

export function App() {
  const [system, setSystem] = useState<AgentSystem>(() => structuredClone(DEFAULT_STARTER));
  const [activeMeta, setActiveMeta] = useState<ActiveWorkflowMeta>(defaultStarterMeta);
  const [drafts, setDrafts] = useState<Record<string, DraftRecord>>(() => loadDrafts());
  const [staleDraft, setStaleDraft] = useState<StaleDraftConflict | undefined>();
  const [removedDraft, setRemovedDraft] = useState<RemovedDraft | undefined>();
  const [resetUndo, setResetUndo] = useState<AgentSystem | undefined>();
  const [flowKey, setFlowKey] = useState(0);
  const [selectedId, setSelectedId] = useState<string>('');
  // The right panel shows a selected step, or the workflow's own details when asked for.
  const [sidePanel, setSidePanel] = useState<'' | 'details' | 'inputs' | 'output'>('');
  const [canvasDropOver, setCanvasDropOver] = useState(false);
  const [held, setHeld] = useState<HeldItem | undefined>();
  const [placement, setPlacement] = useState<Placement | undefined>();
  const [flashing, setFlashing] = useState(false);
  const [platform, setPlatform] = useState<PlatformId>(loadPlatform);
  const [alsoCheck, setAlsoCheck] = useState<PlatformId[]>(loadAlsoCheck);
  const [checksOpen, setChecksOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  // The title's text while it is being renamed in place; null when it is not.
  const [renameDraft, setRenameDraft] = useState<string | null>(null);
  const [inputValues, setInputValues] = useState<InputValues>({});
  const [source, setSource] = useState<ExternalSource | undefined>();
  // The last repository list that was loaded. It stays in the title menu after the user opens
  // a starter or a draft.
  const [loadedCatalog, setLoadedCatalog] = useState<LoadedCatalog | undefined>();
  const [shareOpen, setShareOpen] = useState(false);
  const [openRepoOpen, setOpenRepoOpen] = useState(false);
  const [runOpen, setRunOpen] = useState(opensRunDialog);
  const [exampleOpen, setExampleOpen] = useState(false);
  const [notice, setNotice] = useState('');
  // Set when the address named a workflow that could not be opened. Nothing else is shown in
  // its place, so a visitor is never handed a different workflow without being told.
  const [loadError, setLoadError] = useState<LoadError | undefined>();
  // The revisions the starter repository lists on GitHub: undefined until it answers, null
  // when it cannot be read. A starter's 3-line prompt is offered only while it is listed there
  // unchanged, so the app never hands out a link that does not resolve.
  const [starterRevisions, setStarterRevisions] = useState<
    Record<string, string> | null | undefined
  >();
  const [loadingUrl, setLoadingUrl] = useState(false);
  // False until the address has been read, so a dialog never opens over the wrong workflow.
  const [hydrated, setHydrated] = useState(false);

  const history = useRef<{ past: AgentSystem[]; future: AgentSystem[] }>({ past: [], future: [] });
  const historyGroup = useRef<{ key: string; timer?: ReturnType<typeof setTimeout> } | null>(null);
  const systemRef = useRef(system);
  systemRef.current = system;
  const activeMetaRef = useRef(activeMeta);
  activeMetaRef.current = activeMeta;
  // Older edits the user chose to open (see openParkedEdits), so that undoing that choice can
  // park them again and they are never left only on the redo stack.
  const adoptedEdits = useRef<{
    before: AgentSystem;
    after: AgentSystem;
    conflict: StaleDraftConflict;
    parked: boolean;
  } | null>(null);

  const flushHistoryGroup = useCallback(() => {
    if (historyGroup.current?.timer) {
      clearTimeout(historyGroup.current.timer);
    }
    historyGroup.current = null;
  }, []);

  /** Called whenever a different workflow is opened. */
  const resetHistory = useCallback(() => {
    flushHistoryGroup();
    history.current = { past: [], future: [] };
    adoptedEdits.current = null;
    setResetUndo(undefined);
    setChecksOpen(false);
    setMenuOpen(false);
    setRenameDraft(null);
    setSidePanel('');
    setExampleOpen(false);
    setLoadError(undefined);
    setHeld(undefined);
    setPlacement(undefined);
  }, [flushHistoryGroup]);

  useEffect(() => () => flushHistoryGroup(), [flushHistoryGroup]);

  const syncDraftForState = useCallback((nextSystem: AgentSystem, meta: ActiveWorkflowMeta) => {
    const nextRev = systemRevision(nextSystem);
    if (meta.origin.kind === 'blank' || meta.origin.kind === 'file') {
      const updated = upsertDraft({
        key: meta.key,
        origin: meta.origin,
        baseRevision: meta.baseRevision,
        system: nextSystem,
        updatedAt: Date.now(),
      });
      setDrafts(updated);
      setLastActiveDraftKey(meta.key);
      if (meta.origin.kind === 'file') markArticleDraft(meta);
      return;
    }

    const exampleEdited = meta.baseSystem
      ? !sameExampleRun(nextSystem.exampleRun, meta.baseSystem.exampleRun)
      : false;
    if (nextRev !== meta.baseRevision || exampleEdited) {
      const updated = upsertDraft({
        key: meta.key,
        origin: meta.origin,
        baseRevision: meta.baseRevision,
        system: nextSystem,
        updatedAt: Date.now(),
      });
      setDrafts(updated);
      if (meta.origin.kind === 'starter' || meta.origin.kind === 'repo') markArticleDraft(meta);
      if (meta.origin.kind === 'share') {
        if (window.location.hash.startsWith('#s=')) {
          replaceUrl('');
        }
        setLastActiveDraftKey(meta.key);
      } else if (meta.origin.kind === 'starter') {
        setLastActiveDraftKey(meta.key);
      }
    } else {
      const updated = deleteDraft(meta.key);
      setDrafts(updated);
      if (new URLSearchParams(window.location.search).get('draft') === meta.key) {
        dropUrlParams('draft');
      }
      if (meta.origin.kind === 'starter') {
        setLastActiveDraftKey(meta.key);
      }
    }
  }, []);

  const commitChange = useCallback(
    (next: AgentSystem, opts?: { recordHistory?: boolean; historyGroup?: string }) => {
      const recordHistory = opts?.recordHistory ?? true;
      const groupKey = opts?.historyGroup;
      if (recordHistory) {
        if (groupKey) {
          if (historyGroup.current?.key === groupKey) {
            if (historyGroup.current.timer) clearTimeout(historyGroup.current.timer);
            historyGroup.current.timer = setTimeout(flushHistoryGroup, HISTORY_COALESCE_MS);
          } else {
            flushHistoryGroup();
            history.current.past = [...history.current.past.slice(-49), systemRef.current];
            history.current.future = [];
            historyGroup.current = {
              key: groupKey,
              timer: setTimeout(flushHistoryGroup, HISTORY_COALESCE_MS),
            };
          }
        } else {
          flushHistoryGroup();
          history.current.past = [...history.current.past.slice(-49), systemRef.current];
          history.current.future = [];
        }
      }
      systemRef.current = next;
      setSystem(next);
      // Any edit overtakes the line about the step added before it, so its Undo is never stale.
      setPlacement(undefined);
      syncDraftForState(next, activeMetaRef.current);
    },
    [flushHistoryGroup, syncDraftForState],
  );

  /**
   * An edit made in the editor. The final output name follows the last step's output name
   * until the author sets one (see followOutputName).
   */
  const commitEdit = useCallback(
    (next: AgentSystem, opts?: { recordHistory?: boolean; historyGroup?: string }) =>
      commitChange(followOutputName(systemRef.current, next), opts),
    [commitChange],
  );

  const applyUndo = useCallback(
    (redo = false) => {
      flushHistoryGroup();
      const list = redo ? history.current.future : history.current.past;
      const next = list.pop();
      if (!next) return;
      (redo ? history.current.past : history.current.future).push(systemRef.current);
      systemRef.current = next;
      setSystem(next);
      setPlacement(undefined);
      syncDraftForState(next, activeMetaRef.current);

      const adopted = adoptedEdits.current;
      if (adopted && !adopted.parked && next === adopted.before) {
        // Undoing "Open my edits": park the older edits again and offer them once more.
        adopted.parked = true;
        setDrafts(upsertDraft(adopted.conflict.draft));
        setStaleDraft(adopted.conflict);
      } else if (adopted && adopted.parked && next === adopted.after) {
        // Redoing it: the older edits are open again, so they no longer need parking.
        adopted.parked = false;
        setDrafts(deleteDraft(adopted.conflict.key));
        setStaleDraft(undefined);
      }
    },
    [flushHistoryGroup, syncDraftForState],
  );

  const openSourceWorkflow = useCallback(
    (
      base: AgentSystem,
      origin: DraftOrigin,
      key: string,
      opts: {
        source?: ExternalSource;
        runParams?: URLSearchParams;
        rememberAsLastActive?: boolean;
      } = {},
    ) => {
      resetHistory();
      let currentDrafts = loadDrafts();
      const baseRev = systemRevision(base);
      // Article runs open the published input contract. Keep an existing edit under its
      // original key, and save any new edits to this run as a separate local copy.
      if (currentDrafts[key] && opts.runParams?.has('repo') && hasRunInputs(opts.runParams)) {
        key = createLocalDraftKey('file');
        origin = { kind: 'file', label: base.name };
      }
      // A draft based on an older version of this workflow is parked under its own key, so
      // editing the current version can never overwrite or delete it.
      if (currentDrafts[key] && currentDrafts[key].baseRevision !== baseRev) {
        currentDrafts = parkStaleDraft(key);
      }
      setDrafts(currentDrafts);
      const existing = currentDrafts[key];
      const effective = stripLayout(structuredClone(existing ? existing.system : base));
      const parked = currentDrafts[staleDraftKey(key)];
      setStaleDraft(parked ? { key: parked.key, draft: parked, sourceName: base.name } : undefined);

      const nextMeta: ActiveWorkflowMeta = {
        key,
        origin,
        baseSystem: structuredClone(base),
        baseRevision: baseRev,
      };
      activeMetaRef.current = nextMeta;
      systemRef.current = effective;
      setActiveMeta(nextMeta);
      setSystem(effective);
      setSelectedId('');
      setSource(opts.source);
      setFlowKey((k) => k + 1);
      setInputValues(linkedInputs(effective, opts.runParams));
      if (opts.rememberAsLastActive && origin.kind !== 'file') {
        setLastActiveDraftKey(key);
      }
    },
    [resetHistory],
  );

  const openStoredDraft = useCallback(
    (
      record: DraftRecord,
      opts: { updateUrl?: boolean; runParams?: URLSearchParams; repoBase?: GitHubLoadResult } = {},
    ) => {
      resetHistory();
      const effective = stripLayout(structuredClone(record.system));
      const baseSystem =
        record.origin.kind === 'starter'
          ? findStarter(record.origin.starterId)
          : opts.repoBase?.system;
      const nextMeta: ActiveWorkflowMeta = {
        key: record.key,
        origin: record.origin,
        baseSystem,
        baseRevision: record.baseRevision,
      };
      activeMetaRef.current = nextMeta;
      systemRef.current = effective;
      setActiveMeta(nextMeta);
      setSystem(effective);
      setSelectedId('');
      setInputValues(linkedInputs(effective, opts.runParams));
      const parked = loadDrafts()[staleDraftKey(record.key)];
      setStaleDraft(
        parked ? { key: parked.key, draft: parked, sourceName: record.system.name } : undefined,
      );
      setFlowKey((k) => k + 1);

      if (record.origin.kind === 'repo') {
        setSource({
          label: record.origin.label,
          repo: record.origin.repo,
          ref: record.origin.ref,
          subdir: record.origin.subdir,
          revision: record.baseRevision,
          catalog: opts.repoBase?.catalog,
        });
        if (opts.updateUrl !== false) {
          const params = new URLSearchParams({
            repo: record.origin.repo,
            ref: record.origin.ref,
          });
          if (record.origin.subdir) params.set('path', record.origin.subdir);
          replaceUrl(`?${params.toString()}`);
        }
      } else {
        setSource(
          record.origin.kind === 'file' || record.origin.kind === 'share'
            ? { label: record.origin.label, revision: record.baseRevision }
            : undefined,
        );
        setLastActiveDraftKey(record.key);
        if (opts.updateUrl !== false) {
          replaceUrl(
            record.origin.kind === 'starter'
              ? `?system=${encodeURIComponent(record.origin.starterId)}`
              : '',
          );
        }
      }
    },
    [resetHistory],
  );

  useEffect(() => {
    savePlatform(platform);
  }, [platform]);

  useEffect(() => {
    saveAlsoCheck(alsoCheck);
  }, [alsoCheck]);

  useEffect(() => {
    const repo = hostStarterRepo();
    if (!repo) {
      setStarterRevisions(null);
      return;
    }
    let cancelled = false;
    void fetchRepoCatalog(repo, DEFAULT_STARTER_REF).then((index) => {
      if (cancelled) return;
      setStarterRevisions(
        index
          ? Object.fromEntries(index.workflows.map((entry) => [entry.id, entry.revision]))
          : null,
      );
      if (index)
        setLoadedCatalog((current) => current ?? { repo, ref: DEFAULT_STARTER_REF, index });
    });
    return () => {
      cancelled = true;
    };
  }, []);

  /**
   * Opens a workflow that was loaded from GitHub. A copy of a built-in starter in the starter
   * repository opens as that starter, so it is one workflow however the user reached it.
   */
  const openLoadedRepo = useCallback(
    (result: GitHubLoadResult, opts: { runParams?: URLSearchParams; updateUrl?: boolean } = {}) => {
      const starter = matchOfficialStarter(result, [hostStarterRepo(), DEFAULT_STARTER_REPO]);
      if (starter) {
        openSourceWorkflow(
          starter,
          { kind: 'starter', starterId: starter.id },
          starterDraftKey(starter.id),
          { runParams: opts.runParams, rememberAsLastActive: true },
        );
        if (opts.updateUrl !== false) replaceUrl(`?system=${encodeURIComponent(starter.id)}`);
        return;
      }
      const label = `${result.repo}${result.subdir ? ` / ${result.subdir}` : ''}`;
      openSourceWorkflow(
        result.system,
        {
          kind: 'repo',
          repo: result.repo,
          ref: result.ref,
          subdir: result.subdir,
          label,
        },
        repoDraftKey(result.repo, result.ref, result.subdir),
        {
          source: {
            label,
            repo: result.repo,
            ref: result.ref,
            subdir: result.subdir,
            revision: systemRevision(result.system),
            catalog: result.catalog,
          },
          runParams: opts.runParams,
        },
      );
      if (opts.updateUrl !== false) {
        const params = new URLSearchParams({ repo: result.repo, ref: result.ref });
        if (result.subdir) params.set('path', result.subdir);
        replaceUrl(`?${params.toString()}`);
      }
    },
    [openSourceWorkflow],
  );

  useEffect(() => {
    let cancelled = false;
    /** Shows the failure in place of a workflow, and keeps the Run dialog from opening on it. */
    const fail = (what: string, err: unknown) => {
      setLoadError({ what, reason: err instanceof Error ? err.message : String(err) });
      setRunOpen(false);
    };
    async function hydrateFromUrl() {
      const params = new URLSearchParams(window.location.search);

      if (window.location.hash.startsWith('#s=')) {
        try {
          const decoded = decodeShareFragment(window.location.hash);
          if (!cancelled) {
            const rev = systemRevision(decoded);
            openSourceWorkflow(
              decoded,
              { kind: 'share', label: 'Direct shared link' },
              shareDraftKey(rev),
              {
                source: { label: 'Direct shared link', revision: rev },
                runParams: params,
              },
            );
          }
        } catch (err) {
          if (!cancelled) fail('The shared link', err);
        }
        return;
      }

      const draftParam = params.get('draft');
      if (draftParam) {
        const currentDrafts = loadDrafts();
        const found =
          currentDrafts[draftParam] ??
          Object.values(currentDrafts).find((d) => d.key.endsWith(`:${draftParam}`));
        if (!found) {
          if (!cancelled)
            fail(
              `Draft “${draftParam}”`,
              'Drafts are saved only in the browser where they were made. Ask for a link made with Share instead.',
            );
          return;
        }
        let repoBase: GitHubLoadResult | undefined;
        if (params.has('repo') && found.origin.kind === 'repo') {
          // The saved workflow is authoritative. GitHub supplies its Reset target when available.
          const { repo, ref, subdir } = found.origin;
          setLoadingUrl(true);
          try {
            const loaded = await loadFromGitHub({ repo, ref, path: subdir });
            if (systemRevision(loaded.system) === found.baseRevision) repoBase = loaded;
          } catch {
            // A saved draft also opens when its source is unavailable.
          } finally {
            if (!cancelled) setLoadingUrl(false);
          }
        }
        if (!cancelled) openStoredDraft(found, { updateUrl: false, runParams: params, repoBase });
        return;
      }

      const repoParam = params.get('repo');
      if (repoParam) {
        setLoadingUrl(true);
        try {
          const loaded = await loadFromGitHub({
            repo: repoParam,
            ref: params.get('ref') ?? undefined,
            path: params.get('path') ?? undefined,
            system: params.get('system') ?? params.get('starter') ?? undefined,
          });
          if (!cancelled) openLoadedRepo(loaded, { runParams: params, updateUrl: false });
        } catch (err) {
          const pathParam = params.get('path')?.trim();
          if (!cancelled) fail(`${repoParam}${pathParam ? ` / ${pathParam}` : ''}`, err);
        } finally {
          if (!cancelled) setLoadingUrl(false);
        }
        return;
      }

      const starterKey = params.get('system') ?? params.get('starter');
      if (starterKey) {
        const starter = findStarter(starterKey);
        if (starter && !cancelled) {
          openSourceWorkflow(
            starter,
            { kind: 'starter', starterId: starter.id },
            starterDraftKey(starter.id),
            { runParams: params, rememberAsLastActive: true },
          );
          return;
        }
        if (!cancelled) fail(`“${starterKey}”`, 'No starter workflow has that name.');
        return;
      }

      if (!cancelled) {
        const currentDrafts = loadDrafts();
        const lastKey = getLastActiveDraftKey();
        if (!hasRunInputs(params) && lastKey && currentDrafts[lastKey]) {
          const lastDraft = currentDrafts[lastKey];
          if (
            lastDraft.origin.kind === 'blank' ||
            lastDraft.origin.kind === 'file' ||
            lastDraft.origin.kind === 'share'
          ) {
            openStoredDraft(lastDraft, { updateUrl: false });
            return;
          }
        }
        const defaultStarter = DEFAULT_STARTER;
        openSourceWorkflow(
          defaultStarter,
          { kind: 'starter', starterId: defaultStarter.id },
          starterDraftKey(defaultStarter.id),
          { runParams: params, rememberAsLastActive: true },
        );
      }
    }
    void hydrateFromUrl().finally(() => {
      if (!cancelled) setHydrated(true);
    });
    return () => {
      cancelled = true;
    };
  }, [openSourceWorkflow, openLoadedRepo, openStoredDraft]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // An open dialog handles its own keys, including Escape.
      if (document.querySelector('dialog[open]')) return;
      if (event.key === 'Escape') {
        // Whatever is on top closes first: a menu, then the right panel.
        if (menuOpen) setMenuOpen(false);
        else if (checksOpen) setChecksOpen(false);
        else if (held) {
          // Puts the item back, and returns focus to its row where it was picked up.
          setHeld(undefined);
          document
            .querySelector<HTMLElement>(`.palette-btn[data-pattern="${held.itemId}"]`)
            ?.focus({ preventScroll: true });
        } else {
          setSelectedId('');
          setSidePanel('');
        }
        return;
      }
      const targetEl = event.target as HTMLElement | null;
      const tag = targetEl?.tagName ?? '';
      if (
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        targetEl?.isContentEditable
      ) {
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        applyUndo(event.shiftKey);
        return;
      }
      const inFlow = Boolean(targetEl?.closest('.flow')) || targetEl === document.body;
      const inMenu = Boolean(targetEl?.closest('.step-menu'));
      if (
        inFlow &&
        !inMenu &&
        selectedId &&
        (event.key === 'Backspace' || event.key === 'Delete')
      ) {
        event.preventDefault();
        commitEdit(deleteStep(systemRef.current, selectedId));
        setSelectedId('');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [menuOpen, checksOpen, held, selectedId, applyUndo, commitEdit]);

  const loadStarter = (wf: AgentSystem) => {
    openSourceWorkflow(wf, { kind: 'starter', starterId: wf.id }, starterDraftKey(wf.id), {
      rememberAsLastActive: true,
    });
    replaceUrl(`?system=${encodeURIComponent(wf.id)}`);
  };

  const createBlankWorkflow = () => {
    resetHistory();
    const blank = newBlankSystem();
    const key = createLocalDraftKey('blank');
    const origin: DraftOrigin = { kind: 'blank', label: 'Blank draft' };
    const rev = systemRevision(blank);
    // Nothing is saved until the first edit, so repeated clicks do not pile up empty drafts.
    const nextMeta: ActiveWorkflowMeta = { key, origin, baseRevision: rev };
    activeMetaRef.current = nextMeta;
    systemRef.current = blank;
    setActiveMeta(nextMeta);
    setSystem(blank);
    setSelectedId('');
    setInputValues({});
    setSource(undefined);
    setStaleDraft(undefined);
    setFlowKey((k) => k + 1);
    // A new workflow is named first, in the title itself.
    setRenameDraft('');

    replaceUrl('');
  };

  const handleLoadedRepo = (result: GitHubLoadResult) => openLoadedRepo(result);

  const handleLoadedFile = (loaded: AgentSystem, filename: string) => {
    resetHistory();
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
    const updatedDrafts = upsertDraft(record);
    setDrafts(updatedDrafts);
    setLastActiveDraftKey(key);

    const nextMeta: ActiveWorkflowMeta = {
      key,
      origin,
      baseSystem: structuredClone(laidOut),
      baseRevision: rev,
    };
    activeMetaRef.current = nextMeta;
    systemRef.current = laidOut;
    setActiveMeta(nextMeta);
    setSystem(laidOut);
    setSelectedId('');
    setInputValues({});
    setSource({ label: filename, revision: rev });
    setStaleDraft(undefined);
    setFlowKey((k) => k + 1);

    replaceUrl('');
  };

  const handleRemoveDraft = (draftKey: string) => {
    const record = loadDrafts()[draftKey];
    const wasActive = activeMetaRef.current.key === draftKey;
    const updated = deleteDraft(draftKey);
    setDrafts(updated);
    if (record) setRemovedDraft({ record, wasActive });
    if (adoptedEdits.current?.conflict.key === draftKey) adoptedEdits.current = null;
    if (staleDraft?.key === draftKey) {
      setStaleDraft(undefined);
    }
    if (wasActive) {
      loadStarter(DEFAULT_STARTER);
    }
  };

  const undoRemoveDraft = () => {
    if (!removedDraft) return;
    const { record, wasActive } = removedDraft;
    setDrafts(upsertDraft(record));
    setRemovedDraft(undefined);
    if (isStaleDraftKey(record.key)) {
      if (staleDraftKey(activeMetaRef.current.key) === record.key) {
        setStaleDraft({ key: record.key, draft: record, sourceName: systemRef.current.name });
      }
    } else if (wasActive) {
      openStoredDraft(record);
    }
  };

  const openParkedEdits = () => {
    if (!staleDraft) return;
    // Undoable: the current version goes onto the undo stack before the older edits replace it.
    const before = systemRef.current;
    const after = stripLayout(structuredClone(staleDraft.draft.system));
    commitChange(after);
    adoptedEdits.current = { before, after, conflict: staleDraft, parked: false };
    setDrafts(deleteDraft(staleDraft.key));
    setStaleDraft(undefined);
    setSelectedId('');
    setFlowKey((k) => k + 1);
  };

  const resetToBase = () => {
    const meta = activeMetaRef.current;
    if (!meta.baseSystem) return;
    const restored = stripLayout(structuredClone(meta.baseSystem));
    // On a narrow screen Undo sits inside the title menu, so Reset gets an Undo of its own.
    setResetUndo(systemRef.current);
    commitChange(restored, { recordHistory: true });
    if (selectedId && !restored.steps.some((s) => s.id === selectedId)) {
      setSelectedId('');
    }
  };

  const switchCatalogWorkflow = async (entryPath: string) => {
    if (!loadedCatalog) return;
    setLoadingUrl(true);
    try {
      const loaded = await loadFromGitHub({
        repo: loadedCatalog.repo,
        ref: loadedCatalog.ref,
        path: entryPath,
      });
      handleLoadedRepo({ ...loaded, catalog: loaded.catalog ?? loadedCatalog.index });
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingUrl(false);
    }
  };

  const showStep = (stepId: string) => {
    setSelectedId(stepId);
    requestAnimationFrame(() => {
      document
        .querySelector(`.flow-card[data-step-id="${CSS.escape(stepId)}"]`)
        ?.scrollIntoView({ block: 'nearest' });
    });
  };

  /**
   * Commits a step that was just added, however it was added (placed from the palette,
   * dropped, or chosen from a "+" menu), then says what changed: where the step went, and
   * whether it now produces the final output. Adding a step can rewire its neighbours, so the
   * step and every connector that changed are marked for a moment.
   */
  const commitPlacement = (result: ComponentInsertResult) => {
    const before = systemRef.current;
    commitEdit(result.system);
    const note = describePlacement(before, systemRef.current, result.stepId, result.addedStepIds);
    setHeld(undefined);
    setPlacement({ stepIds: result.addedStepIds, ...note });
    setFlashing(true);
    showStep(result.stepId);
    if (note.outputMoved) {
      // The result moved to the new step, so the node that shows it comes into view too.
      requestAnimationFrame(() => {
        document.querySelector('.flow-output-row')?.scrollIntoView({ block: 'nearest' });
      });
    }
  };

  const addItem = (itemId: RailItemId) =>
    commitPlacement(insertComponent(systemRef.current, itemId, { kind: 'end' }));

  const prependItemToFlow = (itemId: RailItemId) =>
    commitPlacement(insertComponent(systemRef.current, itemId, { kind: 'start' }));

  const insertItemBetweenSteps = (itemId: RailItemId, fromId: string, toId: string) =>
    commitPlacement(insertComponent(systemRef.current, itemId, { kind: 'between', fromId, toId }));

  const insertItemAfterStep = (itemId: RailItemId, afterId: string) =>
    commitPlacement(insertComponent(systemRef.current, itemId, { kind: 'after', afterId }));

  /**
   * From the palette: a click picks the item up, and a click on a slot in the flow then
   * places it (see Flow's slots). A second click on the same row puts it back; a click on
   * another row swaps what is held. A workflow with no steps has only one place a step can
   * go, so there it is added at once.
   */
  const pickUpItem = (itemId: RailItemId, viaKeyboard: boolean) => {
    if (systemRef.current.steps.length === 0) {
      addItem(itemId);
      return;
    }
    setChecksOpen(false);
    setMenuOpen(false);
    setHeld((current) =>
      current?.itemId === itemId ? undefined : { itemId, keyboard: viaKeyboard },
    );
  };

  const duplicateSelectedStep = (stepId: string) => {
    const result = duplicateStep(systemRef.current, stepId);
    if (!result) return;
    commitEdit(result.system);
    setSelectedId(result.stepId);
  };

  /** Selecting something in the flow puts back any step type that was picked up. */
  const selectStep = (stepId: string) => {
    setHeld(undefined);
    setSelectedId(stepId);
  };

  const removeStep = (stepId: string) => {
    commitEdit(deleteStep(systemRef.current, stepId));
    setSelectedId('');
  };

  useEffect(() => {
    if (source?.catalog && source.repo) {
      setLoadedCatalog({ repo: source.repo, ref: source.ref || 'main', index: source.catalog });
    }
  }, [source]);

  // Selecting a step takes over the right panel from the workflow's details or inputs.
  useEffect(() => {
    if (selectedId) setSidePanel('');
  }, [selectedId]);

  // When the selected step no longer exists (an Undo took it out, or a Reset did), nothing is
  // selected, so the right panel closes instead of falling back to the workflow's details.
  useEffect(() => {
    if (selectedId && !system.steps.some((step) => step.id === selectedId)) setSelectedId('');
  }, [system, selectedId]);

  // The marks on a newly added step fade first; the line that describes it stays longer.
  useEffect(() => {
    if (!placement) {
      setFlashing(false);
      return;
    }
    const flash = setTimeout(() => setFlashing(false), PLACEMENT_FLASH_MS);
    const note = setTimeout(() => setPlacement(undefined), PLACEMENT_NOTE_MS);
    return () => {
      clearTimeout(flash);
      clearTimeout(note);
    };
  }, [placement]);

  const issues = useMemo(() => validateSystem(system), [system]);
  // What the chip, the step cards and the Share dialog say about the chosen platform. It
  // includes any step that still has placeholder wording, so "Ready" means ready.
  const assessment = useMemo(
    () => groupFindings(assessForAuthor(system, platform)),
    [system, platform],
  );
  // Platforms an author also wants checked. Their problems are named beside the chip's own
  // state, on the steps they concern, and in the Share dialog.
  const alsoChecks = useMemo<PlatformCheck[]>(
    () =>
      alsoCheck
        .filter((id) => id !== platform)
        .map((id) => ({ platformId: id, findings: assessPlatform(system, id) })),
    [alsoCheck, platform, system],
  );
  // The same problems by step, so a card can say where else it fails.
  const alsoByStep = useMemo(() => {
    const byStep: Record<string, PlatformFinding[]> = {};
    for (const check of alsoChecks) {
      for (const finding of check.findings) {
        if (finding.severity === 'info' || finding.stepId === 'system') continue;
        (byStep[finding.stepId] ??= []).push(finding);
      }
    }
    return byStep;
  }, [alsoChecks]);
  const calls = useMemo(() => estimateCalls(system), [system]);
  const fullRevision = useMemo(() => systemRevision(system), [system]);
  const essayUrl = typeof document !== 'undefined' ? document.body.dataset.essay : undefined;
  const starterRepo = hostStarterRepo();
  const isEditedFromBase = Boolean(
    activeMeta.baseSystem &&
    (fullRevision !== activeMeta.baseRevision ||
      !sameExampleRun(system.exampleRun, activeMeta.baseSystem.exampleRun)),
  );
  // On GitHub exactly as it is open here: a workflow loaded from a repository, or a built-in
  // starter when the host page names the repository that holds the starters.
  const hostedSource = useMemo<HostedWorkflowSource | undefined>(() => {
    if (source?.repo && source.revision === fullRevision) {
      return { repo: source.repo, ref: source.ref || 'main', subdir: source.subdir ?? '' };
    }
    if (!source && starterRepo && isPublishedStarter(system, starterRevisions ?? undefined)) {
      return { repo: starterRepo, ref: DEFAULT_STARTER_REF, subdir: system.id };
    }
    return undefined;
  }, [source, fullRevision, system, starterRepo, starterRevisions]);
  // The original is on GitHub and what is open here has edits that are not: a workflow loaded
  // from a repository, or a starter the starter repository lists.
  const editedFromHosted = source?.repo
    ? !hostedSource
    : !source &&
      activeMeta.origin.kind === 'starter' &&
      Boolean(starterRevisions?.[system.id]) &&
      isEditedFromBase;

  const ownDrafts = useMemo(() => {
    const activeCatalogRepo = loadedCatalog ? loadedCatalog.repo.toLowerCase() : '';
    return Object.values(drafts)
      .filter((d) => {
        if (isStaleDraftKey(d.key)) return false;
        if (d.origin.kind === 'starter') return false;
        if (d.origin.kind === 'repo') {
          return !activeCatalogRepo || d.origin.repo.toLowerCase() !== activeCatalogRepo;
        }
        return true;
      })
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }, [drafts, loadedCatalog]);

  const checks = checksState(system, platform, assessment.all, issues, alsoChecks);
  // While a workflow is on its way from GitHub the title must not name the one it replaces.
  const workflowName = loadingUrl
    ? 'Loading…'
    : loadError
      ? 'Couldn’t open workflow'
      : system.name || DEFAULT_WORKFLOW_NAME;
  const panelOpen = !loadError && (Boolean(selectedId) || sidePanel !== '');

  const closePanel = () => {
    setSelectedId('');
    setSidePanel('');
  };

  const selectStepFromList = (stepId: string) => {
    setChecksOpen(false);
    showStep(stepId);
  };

  const startRename = () => {
    if (loadError) return;
    setMenuOpen(false);
    setRenameDraft(system.name === DEFAULT_WORKFLOW_NAME ? '' : system.name);
  };

  /**
   * The schema does not allow an empty name, so an emptied title stores the default name. A
   * workflow started from blank also takes its folder name from its name, until the author
   * edits the folder name.
   */
  const commitRename = () => {
    if (renameDraft === null) return;
    const current = systemRef.current;
    const name = renameDraft.trim() || DEFAULT_WORKFLOW_NAME;
    setRenameDraft(null);
    if (name === current.name) return;
    const follows =
      activeMetaRef.current.origin.kind === 'blank' &&
      current.id === slugifyId(current.name, DEFAULT_WORKFLOW_ID);
    commitEdit({
      ...current,
      name,
      id: follows ? slugifyId(name, DEFAULT_WORKFLOW_ID) : current.id,
    });
  };

  const closeRun = () => {
    setRunOpen(false);
    const params = new URLSearchParams(window.location.search);
    if (params.get('run') === '0') return;
    const namedInputs = Array.from(params.keys()).filter((key) => key.startsWith('input.'));
    dropUrlParams('run', 'task', ...namedInputs);
  };

  const canUndo = history.current.past.length > 0;
  const canRedo = history.current.future.length > 0;
  // On a phone the chip leaves the top bar, so a mark beside the title stands in for it: for a
  // blocker, and for a warning too, which would otherwise show only once Run is open.
  const hasBlocker = checks.severity === 'hard' || checks.also?.severity === 'hard';
  const hasProblem = hasBlocker || checks.severity === 'warning';

  const menuTools: MenuTools = {
    canUndo,
    canRedo,
    onUndo: () => applyUndo(false),
    onRedo: () => applyUndo(true),
    onRename: startRename,
    onShare: () => setShareOpen(true),
    shareDisabled: issues.length > 0,
    checks,
    onChecks: () => setChecksOpen(true),
    onReset: isEditedFromBase ? resetToBase : undefined,
  };

  return (
    <div className="studio-shell">
      <header className="studio-header">
        <a
          className="brand"
          href="./"
          aria-label="Agent Systems Studio"
          title="Agent Systems Studio"
        >
          <span className="brand-mark" aria-hidden="true">
            A
          </span>
        </a>

        <div className="title-area">
          {renameDraft === null ? (
            <>
              <h1 className="title-heading">
                <button
                  type="button"
                  className="title-switch"
                  aria-haspopup="dialog"
                  aria-expanded={menuOpen}
                  title="Switch workflow"
                  onClick={() => setMenuOpen((open) => !open)}
                  onDoubleClick={startRename}
                >
                  <span className="title-text">{workflowName}</span>
                  <ChevronDownIcon size={14} />
                </button>
              </h1>
              {hasProblem && !loadError && (
                <button
                  type="button"
                  className={'icon-btn title-alert' + (hasBlocker ? '' : ' is-warning')}
                  aria-label={
                    hasBlocker ? 'This workflow has a problem' : 'This workflow has a warning'
                  }
                  aria-haspopup="dialog"
                  aria-expanded={checksOpen}
                  title="Show platform checks"
                  onClick={() => setChecksOpen((open) => !open)}
                >
                  <WarningIcon />
                </button>
              )}
              {!loadError && (
                <button
                  type="button"
                  className="icon-btn bar-rename"
                  aria-label="Rename workflow"
                  title="Rename"
                  onClick={startRename}
                >
                  <PencilIcon />
                </button>
              )}
            </>
          ) : (
            <input
              className="title-input"
              aria-label="Workflow name"
              placeholder={DEFAULT_WORKFLOW_NAME}
              value={renameDraft}
              autoFocus
              onFocus={(event) => event.currentTarget.select()}
              onChange={(event) => setRenameDraft(event.target.value)}
              onBlur={commitRename}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  commitRename();
                } else if (event.key === 'Escape') {
                  // Cancels the rename only; the right panel stays as it is.
                  event.stopPropagation();
                  setRenameDraft(null);
                }
              }}
            />
          )}

          {isEditedFromBase && !loadError && (
            <span className="edited-chip bar-edited" role="status">
              <span>Edited</span>
              <span aria-hidden="true">·</span>
              <button type="button" className="edited-reset-btn" onClick={resetToBase}>
                Reset
              </button>
            </span>
          )}

          {menuOpen && (
            <TitleMenu
              catalog={loadedCatalog}
              drafts={drafts}
              ownDrafts={ownDrafts}
              activeKey={loadError ? '' : activeMeta.key}
              sourceLabel={loadError ? undefined : source?.label}
              essayUrl={essayUrl}
              tools={loadError ? undefined : menuTools}
              onStarter={loadStarter}
              onDraft={(record) => openStoredDraft(record)}
              onCatalog={(path) => void switchCatalogWorkflow(path)}
              onRemoveDraft={handleRemoveDraft}
              onBlank={createBlankWorkflow}
              onOpen={() => setOpenRepoOpen(true)}
              onDetails={
                loadError
                  ? undefined
                  : () => {
                      setSelectedId('');
                      setSidePanel('details');
                    }
              }
              onClose={() => setMenuOpen(false)}
            />
          )}
        </div>

        <div className="bar-history">
          <button
            type="button"
            className="icon-btn"
            aria-label="Undo"
            title="Undo (Ctrl/Cmd+Z)"
            disabled={!canUndo}
            onClick={() => applyUndo(false)}
          >
            <UndoIcon />
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label="Redo"
            title="Redo (Ctrl/Cmd+Shift+Z)"
            disabled={!canRedo}
            onClick={() => applyUndo(true)}
          >
            <RedoIcon />
          </button>
        </div>

        <span className="bar-spacer" />

        {!loadError && (
          <ChecksChip
            system={system}
            platform={platform}
            onPlatformChange={setPlatform}
            state={checks}
            findings={assessment.all}
            issues={issues}
            alsoCheck={alsoCheck}
            onAlsoCheckChange={setAlsoCheck}
            also={alsoChecks}
            calls={calls}
            open={checksOpen}
            onOpenChange={setChecksOpen}
            onSelectStep={selectStepFromList}
          />
        )}
        <button
          type="button"
          className="bar-share"
          onClick={() => setShareOpen(true)}
          disabled={issues.length > 0 || Boolean(loadError)}
        >
          Share
        </button>
        <button
          type="button"
          className="primary bar-run"
          disabled={system.steps.length === 0 || Boolean(loadError)}
          title={system.steps.length === 0 && !loadError ? 'Add a step first' : undefined}
          onClick={() => setRunOpen(true)}
        >
          <PlayIcon size={14} />
          Run
        </button>
      </header>

      {staleDraft && (
        <div className="draft-bar" role="status">
          <span>
            You have edits based on an older version of <strong>{staleDraft.sourceName}</strong>.
          </span>
          <div className="row-tight">
            <button type="button" className="small" onClick={openParkedEdits}>
              Open my edits
            </button>
            <button
              type="button"
              className="small subtle"
              onClick={() => handleRemoveDraft(staleDraft.key)}
            >
              Discard
            </button>
          </div>
        </div>
      )}

      {removedDraft && (
        <div className="draft-bar" role="status">
          <span>
            Deleted draft <strong>{removedDraft.record.system.name || 'Untitled workflow'}</strong>.
          </span>
          <div className="row-tight">
            <button type="button" className="small" onClick={undoRemoveDraft}>
              Undo
            </button>
            <button
              type="button"
              className="small subtle"
              aria-label="Dismiss"
              onClick={() => setRemovedDraft(undefined)}
            >
              ×
            </button>
          </div>
        </div>
      )}

      {resetUndo && (
        <div className="draft-bar" role="status">
          <span>Reset to the original version.</span>
          <div className="row-tight">
            <button
              type="button"
              className="small"
              onClick={() => {
                commitChange(resetUndo);
                setResetUndo(undefined);
              }}
            >
              Undo reset
            </button>
            <button
              type="button"
              className="small subtle"
              aria-label="Dismiss"
              onClick={() => setResetUndo(undefined)}
            >
              ×
            </button>
          </div>
        </div>
      )}

      {notice && (
        <div className="notice-bar" role="alert">
          <span>{notice}</span>
          <button
            type="button"
            className="small subtle"
            aria-label="Dismiss"
            onClick={() => setNotice('')}
          >
            ×
          </button>
        </div>
      )}

      <div className={'studio-main' + (panelOpen ? ' has-panel' : '')}>
        <Palette
          held={held?.itemId ?? ''}
          onPick={pickUpItem}
          onDragStart={() => setHeld(undefined)}
          disabled={Boolean(loadError)}
        />

        <main className="workspace">
          {loadingUrl ? (
            <div className="empty-state">Loading workflow from GitHub…</div>
          ) : loadError ? (
            <div className="load-error" role="alert">
              <h2 className="load-error-title">This workflow couldn’t be opened</h2>
              <p className="load-error-what">{loadError.what}</p>
              <p className="load-error-reason">{loadError.reason}</p>
              <div className="load-error-actions">
                <button type="button" className="primary" onClick={() => window.location.reload()}>
                  Try again
                </button>
                <button type="button" onClick={() => setMenuOpen(true)}>
                  Open a starter
                </button>
              </div>
            </div>
          ) : (
            <div
              className={'flow-scroll' + (canvasDropOver ? ' canvas-drop-over' : '')}
              onClick={(event) => {
                // A click on the empty canvas closes the right panel, and puts back a step
                // type that was picked up.
                const target = event.target as HTMLElement;
                if (
                  !target.closest(
                    '.flow-card, .flow-input, .flow-output, .flow-brief, button, .step-menu',
                  )
                ) {
                  closePanel();
                  setHeld(undefined);
                }
              }}
              onDragOver={(event: DragEvent<HTMLDivElement>) => {
                if (event.defaultPrevented) {
                  if (canvasDropOver) setCanvasDropOver(false);
                  return;
                }
                if (!event.dataTransfer.types.includes(STEP_DRAG_TYPE)) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = 'copy';
                if (!canvasDropOver) setCanvasDropOver(true);
              }}
              onDragLeave={(event: DragEvent<HTMLDivElement>) => {
                if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
                setCanvasDropOver(false);
              }}
              onDrop={(event: DragEvent<HTMLDivElement>) => {
                setCanvasDropOver(false);
                if (event.defaultPrevented) return;
                const itemId = resolveRailItemId(event.dataTransfer.getData(STEP_DRAG_TYPE));
                delete document.body.dataset.dragStep;
                if (!itemId) return;
                event.preventDefault();
                addItem(itemId);
              }}
            >
              <Flow
                key={flowKey}
                system={system}
                selectedId={selectedId}
                inputsSelected={!selectedId && sidePanel === 'inputs'}
                outputSelected={!selectedId && sidePanel === 'output'}
                findingsByStep={assessment.byStep}
                alsoFindingsByStep={alsoByStep}
                heldItem={held?.itemId ?? ''}
                heldFromKeyboard={held?.keyboard ?? false}
                flash={
                  placement && flashing
                    ? {
                        stepIds: placement.stepIds,
                        edges: placement.changedEdges,
                        output: placement.outputMoved,
                      }
                    : undefined
                }
                onSelect={selectStep}
                onSelectInputs={() => {
                  setHeld(undefined);
                  setSelectedId('');
                  setSidePanel('inputs');
                }}
                onSelectOutput={() => {
                  setHeld(undefined);
                  setSelectedId('');
                  setSidePanel('output');
                }}
                onShowDetails={() => {
                  setHeld(undefined);
                  setSelectedId('');
                  setSidePanel('details');
                }}
                onShowExample={() => setExampleOpen(true)}
                onPrepend={prependItemToFlow}
                onInsert={insertItemBetweenSteps}
                onInsertAfter={insertItemAfterStep}
                onAppend={addItem}
                onDuplicate={duplicateSelectedStep}
                onDelete={removeStep}
              />
            </div>
          )}
          {/* One line about the flow, floating over the foot of the canvas so nothing moves
              when it comes and goes: how to place a component that is picked up, or what a step
              that was just added changed. It is always in the page, so a screen reader hears
              the line when it appears. */}
          <div className="canvas-status" role="status">
            {held ? (
              <div className="canvas-status-line">
                <span>
                  Click a <strong>+</strong> to place{' '}
                  <strong>{findRailItem(held.itemId)?.name ?? held.itemId}</strong>
                  <span className="canvas-status-aside"> · Esc to cancel</span>
                </span>
                <button type="button" className="small subtle" onClick={() => setHeld(undefined)}>
                  Cancel
                </button>
              </div>
            ) : placement && !loadError ? (
              <div className="canvas-status-line">
                <span>{placement.message}</span>
                <button type="button" className="small" onClick={() => applyUndo(false)}>
                  Undo
                </button>
                <button
                  type="button"
                  className="small subtle"
                  aria-label="Dismiss"
                  onClick={() => setPlacement(undefined)}
                >
                  ×
                </button>
              </div>
            ) : null}
          </div>
        </main>

        {panelOpen && (
          <Inspector
            system={system}
            selectedId={selectedId}
            view={sidePanel === 'inputs' || sidePanel === 'output' ? sidePanel : 'details'}
            primaryPlatform={platform}
            stepFindings={
              selectedId
                ? [...(assessment.byStep[selectedId] ?? []), ...(alsoByStep[selectedId] ?? [])]
                : []
            }
            onChange={(next, groupKey) =>
              commitEdit(next, { recordHistory: true, historyGroup: groupKey })
            }
            onFlushHistory={flushHistoryGroup}
            onSelect={setSelectedId}
            onSelectInputs={() => {
              setSelectedId('');
              setSidePanel('inputs');
            }}
            onSelectOutput={() => {
              setSelectedId('');
              setSidePanel('output');
            }}
            onShowDetails={() => {
              setSelectedId('');
              setSidePanel('details');
            }}
            onShowExample={() => setExampleOpen(true)}
            onClose={closePanel}
          />
        )}
      </div>

      {runOpen && hydrated && !loadingUrl && !loadError && system.steps.length > 0 && (
        <RunDialog
          system={system}
          platform={platform}
          onPlatformChange={setPlatform}
          values={inputValues}
          onChangeValues={setInputValues}
          hosted={hostedSource}
          editedFromHosted={editedFromHosted}
          sourceLabel={source?.label}
          onShowExample={() => {
            setRunOpen(false);
            setExampleOpen(true);
          }}
          onSwitchStarter={(starterId) => {
            const next = findStarter(starterId);
            if (!next) return;
            loadStarter(next);
          }}
          onClose={closeRun}
        />
      )}

      {exampleOpen && hasExampleRun(system) && (
        <ExampleDialog
          system={system}
          onEdit={() => {
            setExampleOpen(false);
            setSelectedId('');
            setSidePanel('output');
          }}
          onRun={
            system.steps.length > 0
              ? () => {
                  setExampleOpen(false);
                  setRunOpen(true);
                }
              : undefined
          }
          onClose={() => setExampleOpen(false)}
        />
      )}

      {shareOpen && (
        <ShareModal
          system={system}
          origin={
            source?.repo
              ? { repo: source.repo, ref: source.ref || 'main', subdir: source.subdir ?? '' }
              : undefined
          }
          loadedCatalog={loadedCatalog}
          checked={[{ platformId: platform, findings: assessment.all }, ...alsoChecks]}
          onShowChecks={() => {
            setShareOpen(false);
            setChecksOpen(true);
          }}
          onClose={() => setShareOpen(false)}
        />
      )}

      {openRepoOpen && (
        <OpenRepoModal
          onClose={() => setOpenRepoOpen(false)}
          onLoadedRepo={handleLoadedRepo}
          onLoadedFile={handleLoadedFile}
        />
      )}
    </div>
  );
}
