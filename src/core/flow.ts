import {
  orderedSteps,
  resolveOutputStep,
  uniqueStepId,
  type AgentSystem,
  type WorkflowStep,
} from './schema.ts';
import {
  COMPONENT_REGISTRY,
  createComponentStep,
  findRailItem,
  type ComponentId,
  type RailItemId,
} from './components.ts';

/**
 * - `next`: feeds the row directly below.
 * - `skip`: feeds a row further down, so it is drawn in a side gutter.
 * - `retry`: an outside check sending work back up to an earlier step.
 */
export type FlowEdgeKind = 'next' | 'skip' | 'retry';

export interface FlowEdge {
  id: string;
  kind: FlowEdgeKind;
  from: string;
  to: string;
  label: string;
  /** Gutter lane for `skip` and `retry` edges; always 0 for `next`. */
  lane: number;
}

/**
 * Short label for a retry connector. Returning to a `parallel` step restarts independent
 * exploration ("Explore again"); returning to any other step sends work back for changes.
 */
export function retryEdgeLabel(target: WorkflowStep, maxRetries: number): string {
  const verb = target.kind === 'parallel' ? 'Explore again' : 'Send back';
  return `${verb} (max ${maxRetries})`;
}

export interface FlowLayout {
  /** Step IDs, top row first. Steps in one row do not depend on each other. */
  rows: string[][];
  rowOf: Record<string, number>;
  /** 1-based step numbers, identical to the step numbers in the compiled prompt. */
  numberOf: Record<string, number>;
  edges: FlowEdge[];
  skipLanes: number;
  retryLanes: number;
}

function assignLanes(edges: FlowEdge[], rowOf: Record<string, number>): number {
  const spans = edges.map((edge) => {
    const a = rowOf[edge.from] ?? 0;
    const b = rowOf[edge.to] ?? 0;
    return { edge, top: Math.min(a, b), bottom: Math.max(a, b) };
  });
  spans.sort((a, b) => a.top - b.top || a.bottom - b.bottom);
  const laneBottoms: number[] = [];
  for (const span of spans) {
    let lane = laneBottoms.findIndex((bottom) => bottom < span.top);
    if (lane === -1) {
      lane = laneBottoms.length;
      laneBottoms.push(span.bottom);
    } else {
      laneBottoms[lane] = span.bottom;
    }
    span.edge.lane = lane;
  }
  return laneBottoms.length;
}

/**
 * Computes a top-to-bottom layout. Each step sits one row below the deepest step it reads
 * from, so positions follow from the wiring and are never stored.
 */
export function flowLayout(system: AgentSystem): FlowLayout {
  const ordered = orderedSteps(system);
  const known = new Set(ordered.map((step) => step.id));
  const rowOf: Record<string, number> = {};
  const numberOf: Record<string, number> = {};
  const rows: string[][] = [];

  ordered.forEach((step, idx) => {
    numberOf[step.id] = idx + 1;
    let row = 0;
    for (const ref of step.inputs) {
      if (ref.startsWith('$input:') || !known.has(ref)) continue;
      const parentRow = rowOf[ref];
      if (parentRow !== undefined) row = Math.max(row, parentRow + 1);
    }
    rowOf[step.id] = row;
    (rows[row] ??= []).push(step.id);
  });

  const stepById = new Map(ordered.map((step) => [step.id, step]));
  const edges: FlowEdge[] = [];
  const skipEdges: FlowEdge[] = [];
  const retryEdges: FlowEdge[] = [];

  for (const step of ordered) {
    for (const ref of step.inputs) {
      if (ref.startsWith('$input:')) continue;
      const upstream = stepById.get(ref);
      if (!upstream) continue;
      const span = rowOf[step.id] - rowOf[ref];
      const edge: FlowEdge = {
        id: `data:${ref}->${step.id}`,
        kind: span === 1 ? 'next' : 'skip',
        from: ref,
        to: step.id,
        label: upstream.outputLabel?.trim() ?? '',
        lane: 0,
      };
      edges.push(edge);
      if (edge.kind === 'skip') skipEdges.push(edge);
    }
    if (step.kind === 'check' && step.retry) {
      const target = stepById.get(step.retry.targetStepId);
      if (target) {
        const edge: FlowEdge = {
          id: `retry:${step.id}->${step.retry.targetStepId}`,
          kind: 'retry',
          from: step.id,
          to: step.retry.targetStepId,
          label: retryEdgeLabel(target, step.retry.maxRetries),
          lane: 0,
        };
        edges.push(edge);
        retryEdges.push(edge);
      }
    }
  }

  return {
    rows: rows.map((row) => row ?? []),
    rowOf,
    numberOf,
    edges,
    skipLanes: assignLanes(skipEdges, rowOf),
    retryLanes: assignLanes(retryEdges, rowOf),
  };
}

/** What the input node at the top of the flow shows, and where the inputs go from it. */
export interface FlowInputs {
  /** One line per workflow input. `shared` inputs are given to every step. */
  lines: Array<{ id: string; name: string; shared: boolean }>;
  /** First-row steps that receive a connector from the input node. */
  targets: string[];
  /**
   * For each step below the first row, the names of the inputs it reads that are not given to
   * every step. The flow marks these with a chip, since no connector reaches that far.
   */
  chips: Record<string, string[]>;
}

/**
 * Lays out the workflow's inputs as one start node. An input given to every step needs no
 * mark on any step: the node says so. An input given to chosen steps is drawn to the first-row
 * steps that read it, and named on any later step that reads it, so no step looks as if it is
 * missing an input it gets, or getting one it does not.
 */
export function flowInputs(system: AgentSystem, layout: FlowLayout): FlowInputs {
  const lines = system.inputs.map((input) => ({
    id: input.id,
    name: input.name,
    shared: Boolean(input.shared),
  }));
  const anyShared = lines.some((line) => line.shared);
  const chosen = lines.filter((line) => !line.shared);
  const targets: string[] = [];
  const chips: Record<string, string[]> = {};
  for (const step of system.steps) {
    const row = layout.rowOf[step.id];
    if (row === undefined) continue;
    const reads = chosen.filter((line) => step.inputs.includes(`$input:${line.id}`));
    if (row === 0) {
      if (anyShared || reads.length > 0) targets.push(step.id);
    } else if (reads.length > 0) {
      chips[step.id] = reads.map((line) => line.name);
    }
  }
  return { lines, targets, chips };
}

/** What the output node at the foot of the flow shows, and which step feeds it. */
export interface FlowOutput {
  /** The workflow's final output name. */
  name: string;
  /** The step whose output is the workflow's result. */
  from: string;
  /**
   * True when that step sits in the last row, so one connector runs straight down to the
   * node. False when later rows lie between them and the connector takes the side gutter.
   */
  direct: boolean;
}

/**
 * Lays out the workflow's result as one end node, the counterpart of the input node. It makes
 * the final output a thing on the page: a step added at the end visibly takes the connector,
 * instead of a tag moving from one card to another. A workflow with no steps has no node.
 */
export function flowOutput(system: AgentSystem, layout: FlowLayout): FlowOutput | undefined {
  const step = resolveOutputStep(system);
  const row = step ? layout.rowOf[step.id] : undefined;
  if (!step || row === undefined) return undefined;
  return { name: system.outputName, from: step.id, direct: row === layout.rows.length - 1 };
}

export interface StepEditResult {
  system: AgentSystem;
  stepId: string;
}

export type InsertPosition =
  | { kind: 'start' }
  | { kind: 'end' }
  | { kind: 'after'; afterId: string }
  | { kind: 'between'; fromId: string; toId: string };

export interface ComponentInsertResult extends StepEditResult {
  /** All step IDs added by this insertion in flow order (1 normally; 2 for Split & map). */
  addedStepIds: string[];
}

function buildStep(
  system: AgentSystem,
  componentId: ComponentId,
  inputs: string[],
  recipeId?: string,
): WorkflowStep {
  let step = createComponentStep(componentId, 'new-step', inputs);
  const recipe = recipeId
    ? COMPONENT_REGISTRY[componentId].recipes.find((r) => r.id === recipeId)
    : undefined;
  if (recipe) step = recipe.apply(step, system);
  return { ...step, id: uniqueStepId(system, step.name) };
}

function withCheckDefaults(step: WorkflowStep, upstreamId: string): WorkflowStep {
  if (step.kind !== 'check') return step;
  return { ...step, retry: { targetStepId: upstreamId, maxRetries: 1 } };
}

/**
 * Adds a step at the very start of the workflow, between the inputs and the current first
 * row. Every step that previously had no upstream step now reads the new step in place of
 * its workflow-input refs (shared inputs still reach every step automatically).
 */
export function prependStep(
  system: AgentSystem,
  componentId: ComponentId,
  recipeId?: string,
): StepEditResult {
  if (system.steps.length === 0) return appendStep(system, componentId, recipeId);
  const layout = flowLayout(system);
  const firstRow = new Set(layout.rows[0] ?? []);
  const firstInput = system.inputs[0];
  const inputs = firstInput ? [`$input:${firstInput.id}`] : [];
  const step = buildStep(system, componentId, inputs, recipeId);
  const updated = system.steps.map((existing) => {
    if (!firstRow.has(existing.id)) return existing;
    const next: WorkflowStep = { ...existing, inputs: [step.id] };
    if (next.kind === 'map' && next.listInput) {
      const isSharedInput =
        next.listInput.startsWith('$input:') &&
        system.inputs.some((inp) => inp.shared && `$input:${inp.id}` === next.listInput);
      if (!isSharedInput) {
        const { listInput: _listInput, ...rest } = next;
        return rest;
      }
    }
    return next;
  });
  const outputStepId = system.outputStepId ?? resolveOutputStep(system)?.id;
  return { system: { ...system, steps: [step, ...updated], outputStepId }, stepId: step.id };
}

/**
 * Adds a step after the current output step and makes it the new output. In an empty
 * workflow the step reads the first workflow input.
 */
export function appendStep(
  system: AgentSystem,
  componentId: ComponentId,
  recipeId?: string,
): StepEditResult {
  const previous = resolveOutputStep(system) ?? orderedSteps(system).at(-1);
  const firstInput = system.inputs[0];
  const inputs = previous ? [previous.id] : firstInput ? [`$input:${firstInput.id}`] : [];
  let step = buildStep(system, componentId, inputs, recipeId);
  if (previous) step = withCheckDefaults(step, previous.id);
  return {
    system: { ...system, steps: [...system.steps, step], outputStepId: step.id },
    stepId: step.id,
  };
}

/**
 * Splits the connection from `fromId` to `toId`: the new step reads `fromId`, and `toId`
 * reads the new step in its place. Other steps that read `fromId` are unchanged.
 */
export function insertStepBetween(
  system: AgentSystem,
  componentId: ComponentId,
  fromId: string,
  toId: string,
  recipeId?: string,
): StepEditResult {
  const from = system.steps.find((s) => s.id === fromId);
  const to = system.steps.find((s) => s.id === toId);
  if (!from || !to || !to.inputs.includes(fromId)) return appendStep(system, componentId, recipeId);

  const step = withCheckDefaults(buildStep(system, componentId, [fromId], recipeId), fromId);
  const steps: WorkflowStep[] = [];
  for (const existing of system.steps) {
    if (existing.id === toId) {
      const nextInputs = existing.inputs.map((ref) => (ref === fromId ? step.id : ref));
      steps.push(
        existing.kind === 'map' && existing.listInput === fromId
          ? { ...existing, inputs: nextInputs, listInput: step.id }
          : { ...existing, inputs: nextInputs },
      );
    } else {
      steps.push(existing);
    }
    if (existing.id === fromId) steps.push(step);
  }
  return { system: { ...system, steps }, stepId: step.id };
}

/**
 * Adds a step straight after `afterId`: the new step reads it, and every step that read it
 * reads the new step in its place, so a branching step stays connected. When nothing read it,
 * this is an append; if it was the workflow's output step, the new step becomes the output.
 */
export function insertAfter(
  system: AgentSystem,
  componentId: ComponentId,
  afterId: string,
  recipeId?: string,
): StepEditResult {
  const after = system.steps.find((s) => s.id === afterId);
  if (!after) return appendStep(system, componentId, recipeId);

  const wasOutput = resolveOutputStep(system)?.id === afterId;
  const step = withCheckDefaults(buildStep(system, componentId, [afterId], recipeId), afterId);
  const steps: WorkflowStep[] = [];
  for (const existing of system.steps) {
    if (existing.id !== afterId && existing.inputs.includes(afterId)) {
      const nextInputs = existing.inputs.map((ref) => (ref === afterId ? step.id : ref));
      steps.push(
        existing.kind === 'map' && existing.listInput === afterId
          ? { ...existing, inputs: nextInputs, listInput: step.id }
          : { ...existing, inputs: nextInputs },
      );
    } else {
      steps.push(existing);
    }
    if (existing.id === afterId) steps.push(step);
  }
  const outputStepId = wasOutput ? step.id : (system.outputStepId ?? resolveOutputStep(system)?.id);
  return { system: { ...system, steps, outputStepId }, stepId: step.id };
}

/**
 * Inserts a rail item from the unified Component Registry at `position`. Single-step components
 * delegate to the insertion helpers; `split-and-map` inserts two ordinary, individually editable
 * steps (`Split into parts` -> `Work each apart`) wired together in a single undoable edit,
 * returning `stepId` pointing to `Split into parts` so the Inspector opens on it first.
 */
export function insertComponent(
  system: AgentSystem,
  railItemId: RailItemId,
  position: InsertPosition,
): ComponentInsertResult {
  const item = findRailItem(railItemId);
  if (!item) {
    const res = appendStep(system, 'work-alone');
    return { ...res, addedStepIds: [res.stepId] };
  }

  if (item.motif === 'split-and-map') {
    if (position.kind === 'start') {
      if (system.steps.length === 0) {
        return insertComponent(system, railItemId, { kind: 'end' });
      }
      const first = prependStep(system, 'split-into-parts');
      const second = insertAfter(first.system, 'work-each-apart', first.stepId);
      return {
        system: second.system,
        stepId: first.stepId,
        addedStepIds: [first.stepId, second.stepId],
      };
    }
    if (position.kind === 'between') {
      const first = insertStepBetween(system, 'split-into-parts', position.fromId, position.toId);
      const second = insertStepBetween(
        first.system,
        'work-each-apart',
        first.stepId,
        position.toId,
      );
      return {
        system: second.system,
        stepId: first.stepId,
        addedStepIds: [first.stepId, second.stepId],
      };
    }
    if (position.kind === 'after') {
      const first = insertAfter(system, 'split-into-parts', position.afterId);
      const second = insertAfter(first.system, 'work-each-apart', first.stepId);
      return {
        system: second.system,
        stepId: first.stepId,
        addedStepIds: [first.stepId, second.stepId],
      };
    }
    const first = appendStep(system, 'split-into-parts');
    const second = appendStep(first.system, 'work-each-apart');
    return {
      system: second.system,
      stepId: first.stepId,
      addedStepIds: [first.stepId, second.stepId],
    };
  }

  const componentId = item.componentId ?? 'work-alone';
  let res: StepEditResult;
  if (position.kind === 'start') {
    res = prependStep(system, componentId);
  } else if (position.kind === 'between') {
    res = insertStepBetween(system, componentId, position.fromId, position.toId);
  } else if (position.kind === 'after') {
    res = insertAfter(system, componentId, position.afterId);
  } else {
    res = appendStep(system, componentId);
  }
  return { ...res, addedStepIds: [res.stepId] };
}

/** True when `fromId` can reach `toId` along step edges without passing through `blockedId`. */
function reachesWithout(
  system: AgentSystem,
  fromId: string,
  toId: string,
  blockedId: string,
): boolean {
  if (fromId === blockedId || toId === blockedId) return false;
  if (fromId === toId) return true;
  const forward = new Map<string, string[]>();
  for (const s of system.steps) {
    if (s.id === blockedId) continue;
    for (const ref of s.inputs) {
      if (ref.startsWith('$input:') || ref === blockedId) continue;
      const list = forward.get(ref) ?? [];
      list.push(s.id);
      forward.set(ref, list);
    }
  }
  const seen = new Set<string>([fromId]);
  const queue = [fromId];
  while (queue.length) {
    const cur = queue.shift()!;
    for (const next of forward.get(cur) ?? []) {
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
 * Edge-derived boundary check: returns `{ keepCount }` when `step` reads from a `choose` step
 * AND none of that selector's upstream candidate steps bypass the selector to reach `step`.
 * If the author wires candidates directly around `choose`, this returns `undefined`.
 */
export function stepReceivesWinnerOnly(
  system: AgentSystem,
  step: WorkflowStep,
): { keepCount: number } | undefined {
  const stepById = new Map(system.steps.map((s) => [s.id, s]));
  for (const ref of step.inputs) {
    if (ref.startsWith('$input:')) continue;
    const up = stepById.get(ref);
    if (!up || up.kind !== 'choose') continue;
    const candidateSources = up.inputs.filter((r) => !r.startsWith('$input:') && stepById.has(r));
    if (candidateSources.length === 0) continue;
    const bypassed = candidateSources.some((src) => reachesWithout(system, src, step.id, up.id));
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

/** What adding a step changed, for the line that says so and the marks that show it. */
export interface PlacementNote {
  /** One or two plain sentences: what was added and where, and whether the result moved. */
  message: string;
  /** IDs of the connectors that are new or carry a different label than before. */
  changedEdges: string[];
  /** True when the workflow already had a result and the new step now produces it. */
  outputMoved: boolean;
}

/**
 * Describes a step (or multi-step macro) that was just added, by comparing the workflow before
 * and after.
 */
export function describePlacement(
  before: AgentSystem,
  after: AgentSystem,
  stepId: string,
  addedStepIds: string[] = [stepId],
): PlacementNote {
  const step = after.steps.find((s) => s.id === stepId);
  if (!step) return { message: '', changedEdges: [], outputMoved: false };

  const addedSteps = addedStepIds
    .map((id) => after.steps.find((s) => s.id === id))
    .filter((s): s is WorkflowStep => Boolean(s));
  const firstAdded = addedSteps[0] ?? step;
  const lastAdded = addedSteps.at(-1) ?? step;

  const upstream = firstAdded.inputs
    .filter((ref) => !ref.startsWith('$input:'))
    .map((ref) => after.steps.find((s) => s.id === ref))
    .find((s): s is WorkflowStep => Boolean(s));
  const where = upstream ? ` after ${upstream.name}` : before.steps.length ? ' at the start' : '';

  const outputBefore = resolveOutputStep(before)?.id;
  const outputAfter = resolveOutputStep(after)?.id;
  const outputMoved =
    before.steps.length > 0 &&
    Boolean(outputAfter && addedStepIds.includes(outputAfter)) &&
    outputBefore !== outputAfter;

  const key = (edge: FlowEdge) => `${edge.from}\u0000${edge.to}\u0000${edge.label}`;
  const known = new Set(flowLayout(before).edges.map(key));
  const changedEdges = flowLayout(after)
    .edges.filter((edge) => !known.has(key(edge)))
    .map((edge) => edge.id);

  const label = addedSteps.length > 1 ? addedSteps.map((s) => s.name).join(' → ') : firstAdded.name;
  const outputSentence = outputMoved
    ? addedSteps.length > 1
      ? ` ${lastAdded.name} now produces the final output.`
      : ' It now produces the final output.'
    : '';

  return {
    message: `Added ${label}${where}.${outputSentence}`,
    changedEdges,
    outputMoved,
  };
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
  return { system: { ...system, steps, outputStepId }, stepId: copy.id };
}
