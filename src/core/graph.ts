import {
  DEFAULT_OUTPUT_NAME,
  cleanExampleRun,
  uniqueStepId,
  type AgentSystem,
  type WorkflowStep,
} from './schema.ts';

export interface GraphAnalysis {
  /** Steps in canonical topological order (preserving author order within ties). */
  ordered: WorkflowStep[];
  /** Lookup map by step ID. */
  stepById: Map<string, WorkflowStep>;
  /** 1-based step numbers, matching compiled prompts and canvas badges. */
  numberOf: Record<string, number>;
  /** 0-based settled-wave rank of each step (`max(parentRank) + 1`, or `0` for roots). */
  rankOf: Record<string, number>;
  /** Steps grouped by settled wave (`waves[rank]`). */
  waves: WorkflowStep[][];
  /** All steps whose output is not read by any other step. */
  sinks: WorkflowStep[];
  /** Sinks sitting in the deepest (`waves.length - 1`) wave. */
  finalRowSinks: WorkflowStep[];
  /** Step whose output is the workflow's final output. */
  outputStep: WorkflowStep | undefined;
  /** IDs of steps read by at least one downstream step. */
  readIds: Set<string>;
  /** Forward dataflow adjacency (`fromStepId -> toStepIds`). */
  forward: Map<string, string[]>;
  /** Step IDs involved in any directed cycle. */
  cycles: string[];
  /** True when `fromId === toId` or a directed path exists from `fromId` to `toId`. */
  reaches: (fromId: string, toId: string) => boolean;
  /** True when `fromId` reaches `toId` without passing through `blockedId`. */
  reachesWithout: (fromId: string, toId: string, blockedId: string) => boolean;
  /** Exact steps on directed paths from a check step's retry target to that check step. */
  retrySubgraph: (checkStepId: string) => WorkflowStep[];
}

export interface GraphMutationResult {
  system: AgentSystem;
  /** Plain-English descriptions of any automatic invariant repairs (e.g. pruned retries). */
  notes: string[];
}

export interface StepEditResult {
  system: AgentSystem;
  stepId: string;
  notes?: string[];
}

function buildForwardMap(steps: WorkflowStep[]): Map<string, string[]> {
  const stepIds = new Set(steps.map((s) => s.id));
  const forward = new Map<string, string[]>();
  for (const step of steps) {
    for (const ref of step.inputs) {
      if (ref.startsWith('$input:') || !stepIds.has(ref)) continue;
      const list = forward.get(ref) ?? [];
      list.push(step.id);
      forward.set(ref, list);
    }
  }
  return forward;
}

function reachesInForward(
  forward: Map<string, string[]>,
  fromId: string,
  toId: string,
  blockedId?: string,
): boolean {
  if (blockedId !== undefined && (fromId === blockedId || toId === blockedId)) return false;
  if (fromId === toId) return true;
  const seen = new Set<string>([fromId]);
  const queue = [fromId];
  while (queue.length) {
    const cur = queue.shift()!;
    for (const next of forward.get(cur) ?? []) {
      if (next === blockedId) continue;
      if (next === toId) return true;
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return false;
}

/**
 * Single canonical DAG analysis for a workflow, shared by `diagnostics.ts`, `flow.ts`,
 * `platforms.ts`, `compile.ts`, and `diagram.ts`.
 */
export function analyzeGraph(system: AgentSystem): GraphAnalysis {
  const stepById = new Map(system.steps.map((s) => [s.id, s]));
  const forward = buildForwardMap(system.steps);

  // Canonical topological order (stable against step declaration order)
  const placed = new Set<string>();
  const remaining = [...system.steps];
  const ordered: WorkflowStep[] = [];
  while (remaining.length) {
    const ready = remaining.filter((step) =>
      step.inputs.filter((ref) => !ref.startsWith('$input:')).every((ref) => placed.has(ref)),
    );
    if (!ready.length) {
      ordered.push(...remaining);
      break;
    }
    for (const step of ready) {
      placed.add(step.id);
      ordered.push(step);
    }
    for (let i = remaining.length - 1; i >= 0; i--) {
      if (placed.has(remaining[i].id)) remaining.splice(i, 1);
    }
  }

  const numberOf: Record<string, number> = {};
  const rankOf: Record<string, number> = {};
  const waves: WorkflowStep[][] = [];

  ordered.forEach((step, idx) => {
    numberOf[step.id] = idx + 1;
    let rank = 0;
    for (const ref of step.inputs) {
      if (ref.startsWith('$input:') || !stepById.has(ref)) continue;
      const parentRank = rankOf[ref];
      if (parentRank !== undefined) rank = Math.max(rank, parentRank + 1);
    }
    rankOf[step.id] = rank;
    (waves[rank] ??= []).push(step);
  });

  const readIds = new Set<string>();
  for (const step of system.steps) {
    for (const ref of step.inputs) {
      if (!ref.startsWith('$input:') && stepById.has(ref)) readIds.add(ref);
    }
  }

  const sinks = ordered.filter((s) => !readIds.has(s.id));
  const lastRank = waves.length > 0 ? waves.length - 1 : -1;
  const finalRowSinks = lastRank >= 0 ? sinks.filter((s) => rankOf[s.id] === lastRank) : [];

  let outputStep: WorkflowStep | undefined;
  if (system.outputStepId) {
    outputStep = stepById.get(system.outputStepId);
  } else {
    const declaredSinks = system.steps.filter((s) => !readIds.has(s.id));
    outputStep = declaredSinks.length === 1 ? declaredSinks[0] : system.steps.at(-1);
  }

  // Directed cycle detection
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const cycles: string[] = [];
  const dfs = (id: string) => {
    if (visited.has(id)) return;
    if (visiting.has(id)) {
      if (!cycles.includes(id)) cycles.push(id);
      return;
    }
    visiting.add(id);
    const step = stepById.get(id);
    if (step) {
      for (const ref of step.inputs) {
        if (!ref.startsWith('$input:') && stepById.has(ref)) dfs(ref);
      }
    }
    visiting.delete(id);
    visited.add(id);
  };
  for (const step of system.steps) dfs(step.id);

  const reachesFn = (fromId: string, toId: string): boolean =>
    reachesInForward(forward, fromId, toId);
  const reachesWithoutFn = (fromId: string, toId: string, blockedId: string): boolean =>
    reachesInForward(forward, fromId, toId, blockedId);
  const retrySubgraphFn = (checkStepId: string): WorkflowStep[] => {
    const checkStep = stepById.get(checkStepId);
    if (!checkStep || checkStep.kind !== 'check' || !checkStep.retry) return [];
    const targetId = checkStep.retry.targetStepId;
    if (!reachesFn(targetId, checkStep.id)) return [];
    return ordered.filter((s) => reachesFn(targetId, s.id) && reachesFn(s.id, checkStep.id));
  };

  return {
    ordered,
    stepById,
    numberOf,
    rankOf,
    waves: waves.map((wave) => wave ?? []),
    sinks,
    finalRowSinks,
    outputStep,
    readIds,
    forward,
    cycles,
    reaches: reachesFn,
    reachesWithout: reachesWithoutFn,
    retrySubgraph: retrySubgraphFn,
  };
}

export function orderedSteps(system: AgentSystem): WorkflowStep[] {
  return analyzeGraph(system).ordered;
}

export function resolveOutputStep(system: AgentSystem): WorkflowStep | undefined {
  return analyzeGraph(system).outputStep;
}

export function reaches(system: AgentSystem, fromId: string, toId: string): boolean {
  return analyzeGraph(system).reaches(fromId, toId);
}

export function reachesWithout(
  system: AgentSystem,
  fromId: string,
  toId: string,
  blockedId: string,
): boolean {
  return analyzeGraph(system).reachesWithout(fromId, toId, blockedId);
}

export function wouldCreateCycle(
  system: AgentSystem,
  sourceStepId: string,
  targetStepId: string,
): boolean {
  return sourceStepId === targetStepId || reaches(system, targetStepId, sourceStepId);
}

export function autoLayout(system: AgentSystem): AgentSystem {
  const graph = analyzeGraph(system);
  const rows = new Map<number, number>();
  const layout: Record<string, { x: number; y: number }> = {};
  for (const step of graph.ordered) {
    const col = graph.rankOf[step.id] ?? 0;
    const row = rows.get(col) ?? 0;
    rows.set(col, row + 1);
    layout[step.id] = { x: col * 320, y: row * 150 + 40 };
  }
  return { ...system, layout };
}

function outputStepLabel(system: AgentSystem): string {
  return resolveOutputStep(system)?.outputLabel?.trim() ?? '';
}

/**
 * Keeps a workflow's final output name the same as its last step's output name, so the two
 * cannot disagree in the compiled prompt. It stops following once the user gives the workflow
 * an output name of its own. `prev` is the workflow before an edit, `next` the workflow after.
 */
export function followOutputName(prev: AgentSystem, next: AgentSystem): AgentSystem {
  if (next.outputName !== prev.outputName) return next;
  const prevLabel = outputStepLabel(prev);
  const following =
    prev.outputName === DEFAULT_OUTPUT_NAME || (prevLabel !== '' && prev.outputName === prevLabel);
  if (!following) return next;
  const target = outputStepLabel(next) || DEFAULT_OUTPUT_NAME;
  if (target === next.outputName) return next;
  return { ...next, outputName: target };
}

/**
 * Every input ref a step actually sees: its explicit `step.inputs` in order, followed by any
 * workflow inputs marked `shared: true` that are not already listed.
 */
export function effectiveStepInputs(system: AgentSystem, step: WorkflowStep): string[] {
  const seen = new Set<string>();
  const refs: string[] = [];
  for (const ref of step.inputs) {
    if (!seen.has(ref)) {
      seen.add(ref);
      refs.push(ref);
    }
  }
  for (const inp of system.inputs) {
    if (inp.shared) {
      const ref = `$input:${inp.id}`;
      if (!seen.has(ref)) {
        seen.add(ref);
        refs.push(ref);
      }
    }
  }
  return refs;
}

/**
 * Resolves which input ref holds the items for a `map` step:
 * 1. Explicit `listInput` if active;
 * 2. Upstream `split` or `unusual` step (explicit list producers);
 * 3. Upstream non-single-artifact steps (`parallel`, `map`, `single`, `team`);
 * 4. Active workflow inputs (lists supplied directly by the user);
 * 5. Any remaining upstream step (`choose`, `human`, `check`) as last resort.
 */
export function resolveMapListInput(
  system: AgentSystem,
  step: Extract<WorkflowStep, { kind: 'map' }>,
): string | undefined {
  const active = effectiveStepInputs(system, step);
  if (step.listInput && active.includes(step.listInput)) return step.listInput;

  const stepById = new Map(system.steps.map((s) => [s.id, s]));
  for (const ref of step.inputs) {
    if (ref.startsWith('$input:')) continue;
    const up = stepById.get(ref);
    if (up?.kind === 'single' && (up.outputMode === 'split' || up.outputMode === 'unusual')) {
      return ref;
    }
  }
  for (const ref of step.inputs) {
    if (ref.startsWith('$input:')) continue;
    const up = stepById.get(ref);
    if (up && up.kind !== 'choose' && up.kind !== 'human' && up.kind !== 'check') {
      return ref;
    }
  }
  const inputIds = new Set(system.inputs.map((i) => i.id));
  for (const ref of active) {
    if (ref.startsWith('$input:') && inputIds.has(ref.slice('$input:'.length))) return ref;
  }
  for (const ref of step.inputs) {
    if (!ref.startsWith('$input:') && stepById.has(ref)) return ref;
  }
  return undefined;
}

/**
 * Edge-derived boundary check: returns `{ keepCount }` when `step` reads from a `choose` step
 * AND none of that selector's upstream candidate steps bypass the selector to reach `step`.
 * If the author wires candidates directly around `choose`, this returns `undefined`.
 */
export function stepReceivesWinnerOnly(
  system: AgentSystem,
  step: WorkflowStep,
): { keepCount: number } | undefined {
  const graph = analyzeGraph(system);
  for (const ref of step.inputs) {
    if (ref.startsWith('$input:')) continue;
    const up = graph.stepById.get(ref);
    if (!up || up.kind !== 'choose') continue;
    const candidateSources = up.inputs.filter(
      (r) => !r.startsWith('$input:') && graph.stepById.has(r),
    );
    if (candidateSources.length === 0) continue;
    const bypassed = candidateSources.some((src) => graph.reachesWithout(src, step.id, up.id));
    if (!bypassed) {
      return { keepCount: up.keepCount ?? 1 };
    }
  }
  return undefined;
}

/**
 * True when a restricted (`shared: false`) workflow input is wired exclusively to `Outside check`
 * or `Test a counterexample` steps (and at least one check step reads it).
 */
export function isCheckerOnlyInput(system: AgentSystem, inputId: string): boolean {
  const inp = system.inputs.find((i) => i.id === inputId);
  if (!inp || inp.shared) return false;
  const ref = `$input:${inputId}`;
  const readers = system.steps.filter((s) => s.inputs.includes(ref));
  return readers.length > 0 && readers.every((s) => s.kind === 'check');
}

/**
 * Enforces graph invariants after an interactive editor mutation.
 *
 * Strict boundary: call ONLY from interactive editor mutations — NEVER from `parseSystemJson()`,
 * `loadFromGitHub()`, or `parseDraftSystem()`, so broken imported files still fail validation
 * explicitly rather than being silently repaired.
 */
export function normalizeSystem(before: AgentSystem, candidate: AgentSystem): GraphMutationResult {
  const notes: string[] = [];
  const inputIds = new Set(candidate.inputs.map((i) => i.id));
  const stepIds = new Set(candidate.steps.map((s) => s.id));
  const stepNameById = new Map(candidate.steps.map((s) => [s.id, s.name]));
  const beforeNameById = new Map(before.steps.map((s) => [s.id, s.name]));

  // 1. Strip dangling refs, duplicate refs, and self-references
  let steps: WorkflowStep[] = candidate.steps.map((step) => {
    const cleaned: string[] = [];
    for (const ref of step.inputs) {
      if (cleaned.includes(ref)) continue;
      if (ref.startsWith('$input:')) {
        if (inputIds.has(ref.slice('$input:'.length))) cleaned.push(ref);
      } else if (ref !== step.id && stepIds.has(ref)) {
        cleaned.push(ref);
      }
    }
    return cleaned.length === step.inputs.length && cleaned.every((r, i) => r === step.inputs[i])
      ? step
      : { ...step, inputs: cleaned };
  });

  // 2. Break any cycle-inducing edges defensively (removing only edges introduced in `candidate`)
  const working: AgentSystem = { ...candidate, steps };
  if (analyzeGraph(working).cycles.length > 0) {
    const beforeInputsByStep = new Map(before.steps.map((s) => [s.id, new Set(s.inputs)]));
    const fixedSteps: WorkflowStep[] = [];
    for (const step of steps) {
      const prevRefs = beforeInputsByStep.get(step.id);
      const kept: string[] = [];
      for (const ref of step.inputs) {
        if (ref.startsWith('$input:')) {
          kept.push(ref);
          continue;
        }
        const testSys: AgentSystem = {
          ...working,
          steps: [
            ...fixedSteps,
            { ...step, inputs: [...kept, ref] },
            ...steps.slice(fixedSteps.length + 1),
          ],
        };
        if (analyzeGraph(testSys).reaches(step.id, ref) && (!prevRefs || !prevRefs.has(ref))) {
          continue;
        }
        kept.push(ref);
      }
      fixedSteps.push(kept.length === step.inputs.length ? step : { ...step, inputs: kept });
    }
    steps = fixedSteps;
  }

  // 3. Prune dangling `map.listInput` and unreachable `check.retry` targets (`M1`)
  const postEdgeSystem: AgentSystem = { ...candidate, steps };
  const graph = analyzeGraph(postEdgeSystem);
  steps = steps.map((step) => {
    let next = step;
    if (next.kind === 'map' && next.listInput) {
      const active = effectiveStepInputs(postEdgeSystem, next);
      if (!active.includes(next.listInput)) {
        const { listInput: _listInput, ...rest } = next;
        next = rest;
      }
    }
    if (next.kind === 'check' && next.retry) {
      const targetId = next.retry.targetStepId;
      const targetExists = stepIds.has(targetId);
      const stillReaches = targetExists && targetId !== next.id && graph.reaches(targetId, next.id);
      if (!stillReaches) {
        const targetLabel = stepNameById.get(targetId) ?? beforeNameById.get(targetId) ?? targetId;
        if (targetExists && targetId !== next.id) {
          notes.push(
            `Removed retry loop on ${next.name} because ${targetLabel} no longer feeds into it.`,
          );
        }
        const { retry: _retry, ...rest } = next;
        next = rest;
      }
    }
    return next;
  });

  // 4. Clear dangling outputStepId and clean removed step outputs from exampleRun / layout
  const outputStepId =
    candidate.outputStepId && stepIds.has(candidate.outputStepId)
      ? candidate.outputStepId
      : undefined;

  let nextLayout = candidate.layout;
  if (nextLayout) {
    const filteredEntries = Object.entries(nextLayout).filter(([id]) => stepIds.has(id));
    nextLayout =
      filteredEntries.length === Object.keys(nextLayout).length
        ? nextLayout
        : Object.fromEntries(filteredEntries);
  }

  let nextExampleRun = candidate.exampleRun;
  if (nextExampleRun) {
    const stepOutputs = nextExampleRun.stepOutputs
      ? Object.fromEntries(
          Object.entries(nextExampleRun.stepOutputs).filter(([id]) => stepIds.has(id)),
        )
      : undefined;
    const inputs = nextExampleRun.inputs
      ? Object.fromEntries(Object.entries(nextExampleRun.inputs).filter(([id]) => inputIds.has(id)))
      : undefined;
    nextExampleRun = cleanExampleRun({
      ...nextExampleRun,
      ...(stepOutputs ? { stepOutputs } : {}),
      ...(inputs ? { inputs } : {}),
    });
  }

  const { exampleRun: _prevEx, layout: _prevLayout, outputStepId: _prevOut, ...base } = candidate;
  const normalized: AgentSystem = {
    ...base,
    steps,
    ...(outputStepId ? { outputStepId } : {}),
    ...(nextLayout ? { layout: nextLayout } : {}),
    ...(nextExampleRun ? { exampleRun: nextExampleRun } : {}),
  };

  return {
    system: followOutputName(before, normalized),
    notes,
  };
}

/** Updates a step's explicit inputs and enforces all downstream retry / map invariants. */
export function setStepInputs(
  system: AgentSystem,
  stepId: string,
  nextInputs: string[],
): GraphMutationResult {
  const candidate: AgentSystem = {
    ...system,
    steps: system.steps.map((s) => (s.id === stepId ? { ...s, inputs: nextInputs } : s)),
  };
  return normalizeSystem(system, candidate);
}

/**
 * One-click AMS epistemic boundary intervention: flips a shared workflow input to `shared: false`
 * and wires it explicitly to every step EXCEPT `stepId` (preserving every other step's access
 * while blinding `stepId`). Fully undoable in one edit.
 */
export function withholdSharedInputFromStep(
  system: AgentSystem,
  inputId: string,
  stepId: string,
): GraphMutationResult {
  const targetInput = system.inputs.find((inp) => inp.id === inputId);
  if (!targetInput) return { system, notes: [] };
  const ref = `$input:${inputId}`;
  const candidate: AgentSystem = {
    ...system,
    inputs: system.inputs.map((inp) => (inp.id === inputId ? { ...inp, shared: false } : inp)),
    steps: system.steps.map((s) => {
      if (s.id === stepId) {
        return { ...s, inputs: s.inputs.filter((r) => r !== ref) };
      }
      if (s.inputs.includes(ref)) return s;
      return { ...s, inputs: [ref, ...s.inputs] };
    }),
  };
  return normalizeSystem(system, candidate);
}

/** Replaces a step by ID and normalizes any affected downstream invariants. */
export function replaceStep(
  system: AgentSystem,
  stepId: string,
  nextStep: WorkflowStep,
): GraphMutationResult {
  const candidate: AgentSystem = {
    ...system,
    steps: system.steps.map((s) => (s.id === stepId ? nextStep : s)),
  };
  return normalizeSystem(system, candidate);
}

/** Removes a workflow input and cleans all step refs, `map.listInput`, and `exampleRun.inputs`. */
export function removeWorkflowInput(system: AgentSystem, inputId: string): GraphMutationResult {
  if (system.inputs.length <= 1) return { system, notes: [] };
  const ref = `$input:${inputId}`;
  const candidate: AgentSystem = {
    ...system,
    inputs: system.inputs.filter((inp) => inp.id !== inputId),
    steps: system.steps.map((s) => ({
      ...s,
      inputs: s.inputs.filter((r) => r !== ref),
    })),
  };
  return normalizeSystem(system, candidate);
}

/** Toggles whether a workflow input is shared with every step, normalizing any affected `map` refs. */
export function setWorkflowInputShared(
  system: AgentSystem,
  inputId: string,
  shared: boolean,
): GraphMutationResult {
  const candidate: AgentSystem = {
    ...system,
    inputs: system.inputs.map((inp) => (inp.id === inputId ? { ...inp, shared } : inp)),
  };
  return normalizeSystem(system, candidate);
}

/** Deletes a step, splicing upstream inputs into downstream readers, and returns repair notes. */
export function deleteStepMutation(system: AgentSystem, stepId: string): GraphMutationResult {
  const target = system.steps.find((s) => s.id === stepId);
  if (!target) return { system, notes: [] };

  const inheritedStepInputs = target.inputs.filter((ref) => !ref.startsWith('$input:'));
  const inheritedInputs = inheritedStepInputs.length > 0 ? inheritedStepInputs : target.inputs;

  const splicedSteps = system.steps
    .filter((s) => s.id !== stepId)
    .map((s) => {
      let nextInputs = s.inputs;
      if (s.inputs.includes(stepId)) {
        const replaced: string[] = [];
        for (const ref of s.inputs) {
          if (ref === stepId) {
            for (const inherited of inheritedInputs) {
              if (inherited !== s.id && !replaced.includes(inherited)) {
                replaced.push(inherited);
              }
            }
          } else if (!replaced.includes(ref)) {
            replaced.push(ref);
          }
        }
        nextInputs = replaced;
      }

      let nextStep: WorkflowStep = nextInputs === s.inputs ? s : { ...s, inputs: nextInputs };
      if (nextStep.kind === 'check' && nextStep.retry?.targetStepId === stepId) {
        const { retry: _retry, ...rest } = nextStep;
        nextStep = rest;
      }
      return nextStep;
    });

  const candidate: AgentSystem = {
    ...system,
    steps: splicedSteps,
    outputStepId: system.outputStepId === stepId ? undefined : system.outputStepId,
  };

  return normalizeSystem(system, candidate);
}

/** Backwards-compatible `deleteStep` returning the normalized `AgentSystem`. */
export function deleteStep(system: AgentSystem, stepId: string): AgentSystem {
  return deleteStepMutation(system, stepId).system;
}

/** Copies a step with the same inputs. Nothing reads the copy until it is wired in. */
export function duplicateStep(system: AgentSystem, stepId: string): StepEditResult | undefined {
  const original = system.steps.find((s) => s.id === stepId);
  if (!original) return undefined;
  const name = `${original.name} copy`.slice(0, 120);
  const copy: WorkflowStep = {
    ...structuredClone(original),
    id: uniqueStepId(system, name),
    name,
  };
  const steps: WorkflowStep[] = [];
  for (const existing of system.steps) {
    steps.push(existing);
    if (existing.id === stepId) steps.push(copy);
  }
  const outputStepId = system.outputStepId ?? resolveOutputStep(system)?.id;
  const normalized = normalizeSystem(system, { ...system, steps, outputStepId });
  return { system: normalized.system, stepId: copy.id, notes: normalized.notes };
}
