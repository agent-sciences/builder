import { uniqueStepId, type AgentSystem, type WorkflowStep } from './schema.ts';
import {
  analyzeGraph,
  deleteStepMutation,
  duplicateStep,
  isCheckerOnlyInput,
  normalizeSystem,
  resolveOutputStep,
  stepReceivesWinnerOnly,
  type StepEditResult,
} from './graph.ts';
import {
  COMPONENT_REGISTRY,
  createComponentStep,
  findRailItem,
  isExploratoryRetryTarget,
  resolveComponent,
  stepPatternSummary,
  type ComponentId,
  type RailItemId,
} from './components.ts';

export { duplicateStep, isCheckerOnlyInput, stepReceivesWinnerOnly, type StepEditResult };

/**
 * - `next`: feeds the row directly below.
 * - `drop`: feeds a row further down through a column the rows between leave empty, so it is
 *   drawn straight down to its step.
 * - `skip`: feeds a row further down, so it is drawn in a side gutter.
 * - `retry`: an outside check sending work back up to an earlier step.
 */
export type FlowEdgeKind = 'next' | 'drop' | 'skip' | 'retry';

export interface FlowEdge {
  id: string;
  kind: FlowEdgeKind;
  from: string;
  to: string;
  label: string;
  /** Gutter lane for `skip` and `retry` edges; always 0 for `next` and `drop`. */
  lane: number;
}

/**
 * Short label for a retry connector. Open-ended exploration targets (`Work apart` without fixed
 * roles, `Sample diverse ideas`) ask for new directions ("Explore again"); all other targets send
 * work back for revisions ("Send back").
 */
export function retryEdgeLabel(target: WorkflowStep, maxRetries: number): string {
  const verb = isExploratoryRetryTarget(target) ? 'Explore again' : 'Send back';
  return `${verb} (max ${maxRetries})`;
}

export interface FlowLayout {
  /** Step IDs, top row first. Steps in one row do not depend on each other. */
  rows: string[][];
  /**
   * The same rows as columns. A row whose steps continue a lane (see `laneSlots`) holds `null`
   * for each column it leaves empty. Every other row equals its entry in `rows`, and is centred
   * as a group.
   */
  slots: Array<Array<string | null>>;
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

/** What a card's pattern pane shows. Two steps with the same key look like the same kind of step. */
function patternKey(step: WorkflowStep): string {
  const summary = stepPatternSummary(step);
  return [resolveComponent(step).id, summary.actorCount, summary.config].join('|');
}

/**
 * Keeps the rounds of a repeated workflow in columns. Where two or more rows in a row hold the
 * same number of steps, a column in which each step reads the one above it, and all are the
 * same kind of step, is a lane. A shorter row just above or below those rows, as the first and
 * last rounds of an unrolled loop are, puts each of its steps in the lane it continues and
 * leaves the other columns empty, instead of being centred. A row is left as it is unless every
 * step in it continues exactly one lane.
 */
function laneSlots(
  rows: string[][],
  stepById: Map<string, WorkflowStep>,
): Array<Array<string | null>> {
  const slots: Array<Array<string | null>> = rows.map((row) => [...row]);
  const keys = new Map<string, string>();
  const keyOf = (id: string): string => {
    let key = keys.get(id);
    if (key === undefined) {
      const step = stepById.get(id);
      key = step ? patternKey(step) : id;
      keys.set(id, key);
    }
    return key;
  };
  /** True when `lower` reads `upper` and the two are the same kind of step. */
  const continues = (upper: string, lower: string): boolean =>
    Boolean(stepById.get(lower)?.inputs.includes(upper)) && keyOf(upper) === keyOf(lower);

  const padded = new Set<number>();
  /** Walks away from a block of rows, one row at a time, while every step continues a lane. */
  const extend = (start: number, dir: 1 | -1, width: number, lanes: Map<number, string>) => {
    let ends = lanes;
    for (let r = start; r >= 0 && r < rows.length && ends.size > 0; r += dir) {
      const row = rows[r];
      if (row.length >= width || padded.has(r)) return;
      const placed = new Map<number, string>();
      for (const id of row) {
        const cols = [...ends]
          .filter(([, end]) => (dir === 1 ? continues(end, id) : continues(id, end)))
          .map(([col]) => col);
        if (cols.length !== 1 || placed.has(cols[0])) return;
        placed.set(cols[0], id);
      }
      slots[r] = Array.from({ length: width }, (_, col) => placed.get(col) ?? null);
      padded.add(r);
      ends = placed;
    }
  };

  let top = 0;
  while (top < rows.length) {
    const width = rows[top].length;
    let bottom = top;
    while (bottom + 1 < rows.length && rows[bottom + 1].length === width) bottom++;
    if (width >= 2 && bottom > top) {
      const lanes: number[] = [];
      for (let col = 0; col < width; col++) {
        let chain = true;
        for (let r = top + 1; r <= bottom && chain; r++) {
          chain = continues(rows[r - 1][col], rows[r][col]);
        }
        if (chain) lanes.push(col);
      }
      extend(top - 1, -1, width, new Map(lanes.map((col) => [col, rows[top][col]])));
      extend(bottom + 1, 1, width, new Map(lanes.map((col) => [col, rows[bottom][col]])));
    }
    top = bottom + 1;
  }
  return slots;
}

/**
 * Computes a top-to-bottom layout from `analyzeGraph(system)`. Each step sits one row below
 * the deepest step it reads from, so positions follow from the wiring and are never stored.
 */
export function flowLayout(system: AgentSystem): FlowLayout {
  const graph = analyzeGraph(system);
  const rows = graph.waves.map((wave) => wave.map((step) => step.id));
  const slots = laneSlots(rows, graph.stepById);
  const rowOf = graph.rankOf;
  const numberOf = graph.numberOf;

  /** True when every row between the two steps leaves the reading step's column empty. */
  const dropsThrough = (from: string, to: string): boolean => {
    const toRow = rowOf[to];
    const col = slots[toRow].indexOf(to);
    for (let r = rowOf[from] + 1; r < toRow; r++) {
      if (slots[r].length !== slots[toRow].length || slots[r][col] !== null) return false;
    }
    return true;
  };

  const edges: FlowEdge[] = [];
  const skipEdges: FlowEdge[] = [];
  const retryEdges: FlowEdge[] = [];

  for (const step of graph.ordered) {
    for (const ref of step.inputs) {
      if (ref.startsWith('$input:')) continue;
      const upstream = graph.stepById.get(ref);
      if (!upstream) continue;
      const span = rowOf[step.id] - rowOf[ref];
      const edge: FlowEdge = {
        id: `data:${ref}->${step.id}`,
        kind: span === 1 ? 'next' : dropsThrough(ref, step.id) ? 'drop' : 'skip',
        from: ref,
        to: step.id,
        label: upstream.outputLabel?.trim() ?? '',
        lane: 0,
      };
      edges.push(edge);
      if (edge.kind === 'skip') skipEdges.push(edge);
    }
    if (step.kind === 'check' && step.retry) {
      const target = graph.stepById.get(step.retry.targetStepId);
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
    rows,
    slots,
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

export function flowOutput(system: AgentSystem, layout: FlowLayout): FlowOutput | undefined {
  const step = resolveOutputStep(system);
  const row = step ? layout.rowOf[step.id] : undefined;
  if (!step || row === undefined) return undefined;
  return { name: system.outputName, from: step.id, direct: row === layout.rows.length - 1 };
}

export type InsertPosition =
  | { kind: 'start' }
  | { kind: 'end' }
  | { kind: 'after'; afterId: string }
  | { kind: 'between'; fromId: string; toId: string }
  | { kind: 'branch'; siblingId: string };

export interface ComponentInsertResult extends StepEditResult {
  /** All step IDs added by this insertion in flow order (1 normally; 2 for Divide the work). */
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

function withCheckDefaults(step: WorkflowStep, upstreamIds: string[]): WorkflowStep {
  if (step.kind !== 'check') return step;
  // When a check step receives 2+ parallel branches, skip arbitrary single-target auto-retry
  // so the author chooses the intended retry target explicitly.
  if (upstreamIds.length !== 1) return step;
  return { ...step, retry: { targetStepId: upstreamIds[0], maxRetries: 1 } };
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
  const graph = analyzeGraph(system);
  const firstRow = new Set((graph.waves[0] ?? []).map((s) => s.id));
  const firstInput = system.inputs[0];
  const inputs = firstInput ? [`$input:${firstInput.id}`] : [];
  const step = buildStep(system, componentId, inputs, recipeId);
  const updated = system.steps.map((existing) => {
    if (!firstRow.has(existing.id)) return existing;
    return { ...existing, inputs: [step.id] };
  });
  const outputStepId = system.outputStepId ?? graph.outputStep?.id;
  const normalized = normalizeSystem(system, {
    ...system,
    steps: [step, ...updated],
    outputStepId,
  });
  return { system: normalized.system, stepId: step.id, notes: normalized.notes };
}

/**
 * Determines which upstream step(s) an end-appended component reads (`M5`):
 * - Converge components (`combine`, `choose`, `ask-me`): wire ALL open sinks in row order.
 * - Other components: wire all open sinks in the final row when 2+ parallel final-row sinks
 *   exist; otherwise wire the current output step (so an earlier-row abandoned duplicate is
 *   not unexpectedly pulled down across the entire graph).
 */
export function openEndAppendTargets(system: AgentSystem, componentId: ComponentId): string[] {
  const graph = analyzeGraph(system);
  if (graph.ordered.length === 0) return [];
  const isConverge = COMPONENT_REGISTRY[componentId].role === 'converge';
  if (isConverge && graph.sinks.length >= 2) {
    return graph.sinks.map((s) => s.id);
  }
  if (graph.finalRowSinks.length >= 2) {
    return graph.finalRowSinks.map((s) => s.id);
  }
  const previous = graph.outputStep ?? graph.ordered.at(-1);
  return previous ? [previous.id] : [];
}

/**
 * Adds a step at the end of the workflow and makes it the new output. When parallel branches
 * are open, converges them cleanly (`M5`); in an empty workflow reads the first workflow input.
 */
export function appendStep(
  system: AgentSystem,
  componentId: ComponentId,
  recipeId?: string,
): StepEditResult {
  const upstreamIds = openEndAppendTargets(system, componentId);
  const firstInput = system.inputs[0];
  const inputs =
    upstreamIds.length > 0 ? upstreamIds : firstInput ? [`$input:${firstInput.id}`] : [];
  let step = buildStep(system, componentId, inputs, recipeId);
  if (upstreamIds.length > 0) step = withCheckDefaults(step, upstreamIds);
  const normalized = normalizeSystem(system, {
    ...system,
    steps: [...system.steps, step],
    outputStepId: step.id,
  });
  return { system: normalized.system, stepId: step.id, notes: normalized.notes };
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

  const step = withCheckDefaults(buildStep(system, componentId, [fromId], recipeId), [fromId]);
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
  const normalized = normalizeSystem(system, { ...system, steps });
  return { system: normalized.system, stepId: step.id, notes: normalized.notes };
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
  const step = withCheckDefaults(buildStep(system, componentId, [afterId], recipeId), [afterId]);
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
  const normalized = normalizeSystem(system, { ...system, steps, outputStepId });
  return { system: normalized.system, stepId: step.id, notes: normalized.notes };
}

/**
 * Inserts a parallel sibling branch sharing the exact same upstream inputs as `siblingId`
 * (enabling 1-click parallel waves and AMS Finding 2's `2×5` subgroup topologies).
 */
export function insertBranch(
  system: AgentSystem,
  componentId: ComponentId,
  siblingId: string,
  recipeId?: string,
): StepEditResult {
  const sibling = system.steps.find((s) => s.id === siblingId);
  if (!sibling) return appendStep(system, componentId, recipeId);

  const inputs = [...sibling.inputs];
  const upstreamStepIds = inputs.filter((ref) => !ref.startsWith('$input:'));
  let step = buildStep(system, componentId, inputs, recipeId);
  if (upstreamStepIds.length > 0) step = withCheckDefaults(step, upstreamStepIds);

  const steps: WorkflowStep[] = [];
  for (const existing of system.steps) {
    steps.push(existing);
    if (existing.id === siblingId) steps.push(step);
  }
  const outputStepId = system.outputStepId ?? resolveOutputStep(system)?.id;
  const normalized = normalizeSystem(system, { ...system, steps, outputStepId });
  return { system: normalized.system, stepId: step.id, notes: normalized.notes };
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
        notes: [...(first.notes ?? []), ...(second.notes ?? [])],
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
        notes: [...(first.notes ?? []), ...(second.notes ?? [])],
      };
    }
    if (position.kind === 'after') {
      const first = insertAfter(system, 'split-into-parts', position.afterId);
      const second = insertAfter(first.system, 'work-each-apart', first.stepId);
      return {
        system: second.system,
        stepId: first.stepId,
        addedStepIds: [first.stepId, second.stepId],
        notes: [...(first.notes ?? []), ...(second.notes ?? [])],
      };
    }
    if (position.kind === 'branch') {
      const first = insertBranch(system, 'split-into-parts', position.siblingId);
      const second = insertAfter(first.system, 'work-each-apart', first.stepId);
      return {
        system: second.system,
        stepId: first.stepId,
        addedStepIds: [first.stepId, second.stepId],
        notes: [...(first.notes ?? []), ...(second.notes ?? [])],
      };
    }
    const first = appendStep(system, 'split-into-parts');
    const second = appendStep(first.system, 'work-each-apart');
    return {
      system: second.system,
      stepId: first.stepId,
      addedStepIds: [first.stepId, second.stepId],
      notes: [...(first.notes ?? []), ...(second.notes ?? [])],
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
  } else if (position.kind === 'branch') {
    res = insertBranch(system, componentId, position.siblingId);
  } else {
    res = appendStep(system, componentId);
  }
  return { ...res, addedStepIds: [res.stepId] };
}

/** True when a position is defined by `stepId` itself, so moving the step there changes nothing. */
function positionNamesStep(position: InsertPosition, stepId: string): boolean {
  if (position.kind === 'after') return position.afterId === stepId;
  if (position.kind === 'between') return position.fromId === stepId || position.toId === stepId;
  if (position.kind === 'branch') return position.siblingId === stepId;
  return false;
}

/** What a step reads and what loops back to it: enough to tell whether a move changed anything. */
function wiringSignature(system: AgentSystem): string {
  return JSON.stringify([
    resolveOutputStep(system)?.id ?? null,
    [...system.steps]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((step) => [
        step.id,
        step.inputs,
        step.kind === 'check' ? (step.retry ?? null) : null,
        step.kind === 'map' ? (step.listInput ?? null) : null,
      ]),
  ]);
}

/**
 * Moves an existing step to `position`, keeping its name, wording and settings. The step is
 * first taken out the way a delete takes it out (its readers read what it read), then wired in
 * at the new place by the rules a new step follows there. It keeps the workflow inputs it read
 * and takes its upstream steps from the new place. A retry loop survives when its target still
 * feeds into the check; otherwise it is removed with a note, as any other edit would.
 *
 * Returns `undefined` when there is nothing to move or the drop leaves the wiring as it was.
 */
export function moveStep(
  system: AgentSystem,
  stepId: string,
  position: InsertPosition,
): StepEditResult | undefined {
  const moving = system.steps.find((s) => s.id === stepId);
  if (!moving || system.steps.length < 2 || positionNamesStep(position, stepId)) return undefined;

  // A step that is already in the slot stays exactly as it is, extra inputs included: taking
  // it out and wiring it back in by the slot's rule would quietly drop the other steps it reads.
  const stepRefs = moving.inputs.filter((ref) => !ref.startsWith('$input:'));
  if (
    position.kind === 'after' &&
    stepRefs.includes(position.afterId) &&
    system.steps.every((s) => s.id === stepId || !s.inputs.includes(position.afterId))
  ) {
    return undefined;
  }

  const without = deleteStepMutation(system, stepId).system;
  const rest = without.steps;
  const find = (id: string) => rest.find((s) => s.id === id);
  const ownInputs = moving.inputs.filter((ref) => ref.startsWith('$input:'));

  /**
   * The moved step, reading `upstream` where it read its upstream steps before, and still
   * reading the workflow inputs it read. A step that read no step puts `upstream` first.
   */
  const placed = (upstream: string[]): WorkflowStep => {
    const inputs: string[] = [];
    const add = (ref: string) => {
      if (!inputs.includes(ref)) inputs.push(ref);
    };
    if (moving.inputs.some((ref) => !ref.startsWith('$input:'))) {
      let spliced = false;
      for (const ref of moving.inputs) {
        if (ref.startsWith('$input:')) add(ref);
        else if (!spliced) {
          upstream.forEach(add);
          spliced = true;
        }
      }
    } else {
      upstream.forEach(add);
      ownInputs.forEach(add);
    }
    let next: WorkflowStep = { ...moving, inputs };
    if (next.kind === 'map' && next.listInput && !inputs.includes(next.listInput)) {
      // Its list came from a step it no longer reads: follow the one step it reads now.
      const upstreamSteps = upstream.filter((ref) => !ref.startsWith('$input:'));
      if (upstreamSteps.length === 1) next = { ...next, listInput: upstreamSteps[0] };
    }
    return next;
  };
  /** `reader`, reading the moved step where it read `fromId`. */
  const rewired = (reader: WorkflowStep, fromId: string): WorkflowStep => {
    const inputs = reader.inputs.map((ref) => (ref === fromId ? stepId : ref));
    return reader.kind === 'map' && reader.listInput === fromId
      ? { ...reader, inputs, listInput: stepId }
      : { ...reader, inputs };
  };

  let steps: WorkflowStep[];
  let outputStepId = without.outputStepId ?? resolveOutputStep(without)?.id;

  if (position.kind === 'start') {
    // Already the one first step: putting it first again must not rewire the steps after it.
    const firstRowBefore = analyzeGraph(system).waves[0] ?? [];
    if (firstRowBefore.length === 1 && firstRowBefore[0].id === stepId) return undefined;
    const firstRow = new Set((analyzeGraph(without).waves[0] ?? []).map((s) => s.id));
    const firstInput = system.inputs[0];
    const step = placed(ownInputs.length === 0 && firstInput ? [`$input:${firstInput.id}`] : []);
    steps = [
      step,
      ...rest.map((existing) =>
        firstRow.has(existing.id) ? { ...existing, inputs: [stepId] } : existing,
      ),
    ];
  } else if (position.kind === 'between') {
    const { fromId, toId } = position;
    if (!find(fromId) || !find(toId)?.inputs.includes(fromId)) return undefined;
    steps = [];
    for (const existing of rest) {
      steps.push(existing.id === toId ? rewired(existing, fromId) : existing);
      if (existing.id === fromId) steps.push(placed([fromId]));
    }
  } else if (position.kind === 'after') {
    const { afterId } = position;
    if (!find(afterId)) return undefined;
    if (resolveOutputStep(without)?.id === afterId) outputStepId = stepId;
    steps = [];
    for (const existing of rest) {
      steps.push(
        existing.id !== afterId && existing.inputs.includes(afterId)
          ? rewired(existing, afterId)
          : existing,
      );
      if (existing.id === afterId) steps.push(placed([afterId]));
    }
  } else if (position.kind === 'branch') {
    const sibling = find(position.siblingId);
    if (!sibling) return undefined;
    steps = [];
    for (const existing of rest) {
      steps.push(existing);
      if (existing.id === sibling.id) steps.push(placed([...sibling.inputs]));
    }
  } else {
    const upstream = openEndAppendTargets(without, resolveComponent(moving).id);
    // Already the last step, reading what the end slot would give it.
    if (
      resolveOutputStep(system)?.id === stepId &&
      upstream.length > 0 &&
      upstream.every((ref) => stepRefs.includes(ref))
    ) {
      return undefined;
    }
    const firstInput = system.inputs[0];
    const step = placed(
      upstream.length > 0
        ? upstream
        : ownInputs.length === 0 && firstInput
          ? [`$input:${firstInput.id}`]
          : [],
    );
    steps = [...rest, step];
    outputStepId = stepId;
  }

  // Taking the step out dropped every retry loop that sent work back to it. Put those back
  // and let the invariants decide: a loop whose target no longer feeds its check is removed.
  const retriesToStep = new Map(
    system.steps.flatMap((s) =>
      s.kind === 'check' && s.retry?.targetStepId === stepId ? [[s.id, s.retry] as const] : [],
    ),
  );
  steps = steps.map((s) => {
    const retry = retriesToStep.get(s.id);
    return retry && s.kind === 'check' && !s.retry ? { ...s, retry } : s;
  });

  // Everything but the wiring comes from the workflow as it was, so the moved step keeps its
  // example output and the output name follows the result once, from before to after.
  const normalized = normalizeSystem(system, { ...system, steps, outputStepId });
  if (wiringSignature(normalized.system) === wiringSignature(system)) return undefined;
  return { system: normalized.system, stepId, notes: normalized.notes };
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
  verb: 'Added' | 'Moved' = 'Added',
): PlacementNote {
  const step = after.steps.find((s) => s.id === stepId);
  if (!step) return { message: '', changedEdges: [], outputMoved: false };

  const addedSteps = addedStepIds
    .map((id) => after.steps.find((s) => s.id === id))
    .filter((s): s is WorkflowStep => Boolean(s));
  const firstAdded = addedSteps[0] ?? step;
  const lastAdded = addedSteps.at(-1) ?? step;

  const upstreams = firstAdded.inputs
    .filter((ref) => !ref.startsWith('$input:'))
    .map((ref) => after.steps.find((s) => s.id === ref))
    .filter((s): s is WorkflowStep => Boolean(s));
  const where =
    upstreams.length > 2
      ? ` from ${upstreams
          .slice(0, -1)
          .map((u) => u.name)
          .join(', ')}, and ${upstreams.at(-1)!.name}`
      : upstreams.length === 2
        ? ` from ${upstreams[0].name} and ${upstreams[1].name}`
        : upstreams.length === 1
          ? ` after ${upstreams[0].name}`
          : before.steps.length
            ? ' at the start'
            : '';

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
    message: `${verb} ${label}${where}.${outputSentence}`,
    changedEdges,
    outputMoved,
  };
}

/**
 * Describes a step that was just moved, by comparing the workflow before and after. When the
 * moved step used to produce the final output, the line names the step that produces it now.
 */
export function describeMove(
  before: AgentSystem,
  after: AgentSystem,
  stepId: string,
): PlacementNote {
  const note = describePlacement(before, after, stepId, [stepId], 'Moved');
  const outputBefore = resolveOutputStep(before)?.id;
  const outputAfter = resolveOutputStep(after);
  if (outputBefore === stepId && outputAfter && outputAfter.id !== stepId) {
    return {
      ...note,
      message: `${note.message} ${outputAfter.name} now produces the final output.`,
      outputMoved: true,
    };
  }
  return note;
}
