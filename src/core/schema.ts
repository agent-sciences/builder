import { z } from 'zod';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';

export const STEP_KINDS = [
  'single',
  'parallel',
  'map',
  'team',
  'choose',
  'human',
  'check',
] as const;
export type StepKind = (typeof STEP_KINDS)[number];

export const CAPABILITIES = [
  'web-search',
  'code-execution',
  'image-generation',
  'read-files',
  'run-tests',
] as const;
export type Capability = (typeof CAPABILITIES)[number];

export const EXECUTION_CONTEXTS = ['subagent', 'main-session'] as const;
export type ExecutionContext = (typeof EXECUTION_CONTEXTS)[number];

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const idSchema = z
  .string()
  .regex(/^[a-zA-Z0-9_-]{1,100}$/)
  .refine((v) => !FORBIDDEN_KEYS.has(v));

const textSchema = z.string().max(20_000);

const paramKeySchema = z
  .string()
  .min(1)
  .max(64)
  .refine((v) => !FORBIDDEN_KEYS.has(v), 'Reserved parameter key is not allowed.');

const paramValueSchema = z.union([
  z.string().max(1_000),
  z.number().finite(),
  z.boolean(),
  z.array(z.string().max(1_000)).max(32),
]);

const paramsSchema = z
  .unknown()
  .superRefine((val, ctx) => {
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      for (const key of Object.keys(val)) {
        if (FORBIDDEN_KEYS.has(key)) {
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message: 'Reserved parameter key is not allowed.',
          });
        }
      }
    }
  })
  .pipe(
    z
      .record(paramKeySchema, paramValueSchema)
      .refine(
        (rec) => Object.keys(rec).length <= 16,
        'At most 16 component parameters are allowed.',
      ),
  );

export const componentProvenanceSchema = z
  .object({
    ref: z.string().min(1).max(240),
    revision: z.string().min(1).max(80).optional(),
    params: paramsSchema.optional(),
  })
  .strict();
export type ComponentProvenance = z.infer<typeof componentProvenanceSchema>;

export const systemInputSchema = z
  .object({
    id: idSchema,
    name: z.string().min(1).max(120),
    sample: z.string().max(20_000).optional(),
    shared: z.boolean().optional(),
    required: z.boolean().optional(),
  })
  .strict();
export type SystemInput = z.infer<typeof systemInputSchema>;

/** Trait: BoundedRetry — optional verifier retry loop pointing to an ancestor step. */
export const retrySchema = z
  .object({
    targetStepId: idSchema,
    maxRetries: z.number().int().min(1).max(5),
    onExhausted: z.string().max(1000).optional(),
  })
  .strict();
export type RetryConfig = z.infer<typeof retrySchema>;

/** Trait: ScopedIO — identity, explicit input scoping, output naming, and optional overrides. */
const scopedIoFields = {
  id: idSchema,
  name: z.string().min(1).max(120),
  inputs: z.array(z.string().min(1).max(140)).max(32),
  outputLabel: z.string().max(80).optional(),
  instructionsOverride: textSchema.optional(),
  component: componentProvenanceSchema.optional(),
};

/** Trait: AgentExecution — tool capabilities and subagent/main-session routing (excluded from `human`). */
const agentExecutionFields = {
  capabilities: z.array(z.enum(CAPABILITIES)).max(8).optional(),
  executionContext: z.enum(EXECUTION_CONTEXTS).optional(),
};

/**
 * Minimal 7-primitive execution kernel composed from four orthogonal traits
 * (ScopedIO, AgentExecution, RoleDivision, BoundedRetry).
 */
export const stepSchema = z.discriminatedUnion('kind', [
  z
    .object({
      ...scopedIoFields,
      ...agentExecutionFields,
      kind: z.literal('single'),
      task: textSchema,
      outputMode: z.enum(['single', 'split', 'unusual', 'combine']).optional(),
      itemCount: z.number().int().min(2).max(20).optional(),
      /** When `outputMode === 'split'`, treat `itemCount` as an upper limit (default true) instead of an exact count. */
      splitCap: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      ...scopedIoFields,
      ...agentExecutionFields,
      kind: z.literal('parallel'),
      task: textSchema,
      members: z.number().int().min(2).max(32),
      /** Trait: RoleDivision — optional per-agent specialist angles. */
      roles: z.array(z.string().max(1000)).max(32).optional(),
    })
    .strict(),
  z
    .object({
      ...scopedIoFields,
      ...agentExecutionFields,
      kind: z.literal('map'),
      task: textSchema,
      maxItems: z.number().int().min(2).max(32).optional(),
      /** Which active input ref (`$input:<id>` or upstream step ID) holds the items to map. */
      listInput: z.string().min(1).max(140).optional(),
    })
    .strict(),
  z
    .object({
      ...scopedIoFields,
      ...agentExecutionFields,
      kind: z.literal('team'),
      task: textSchema,
      members: z.number().int().min(2).max(16),
      rounds: z.number().int().min(2).max(8),
      /** Trait: RoleDivision — optional per-teammate roles. */
      roles: z.array(z.string().max(1000)).max(16).optional(),
    })
    .strict(),
  z
    .object({
      ...scopedIoFields,
      ...agentExecutionFields,
      kind: z.literal('choose'),
      task: textSchema,
      keepCount: z.number().int().min(1).max(5).optional(),
    })
    .strict(),
  z
    .object({
      ...scopedIoFields,
      kind: z.literal('human'),
      task: textSchema,
    })
    .strict(),
  z
    .object({
      ...scopedIoFields,
      ...agentExecutionFields,
      kind: z.literal('check'),
      task: textSchema.optional(),
      strategy: z.enum(['criteria', 'counterfactual']).optional(),
      criterion: textSchema,
      evaluators: z.number().int().min(1).max(10).optional(),
      /** Trait: BoundedRetry. */
      retry: retrySchema.optional(),
    })
    .strict(),
]);
export type WorkflowStep = z.infer<typeof stepSchema>;

export const exampleRunSchema = z
  .object({
    inputs: z.record(idSchema, textSchema).optional(),
    stepOutputs: z.record(idSchema, textSchema).optional(),
    output: textSchema.optional(),
    note: z.string().max(400).optional(),
    revision: z.string().max(80).optional(),
    model: z.string().max(120).optional(),
    mode: z.string().max(120).optional(),
    stats: z.string().max(120).optional(),
  })
  .strict();
export type ExampleRun = z.infer<typeof exampleRunSchema>;

export const systemSchema = z
  .object({
    schemaVersion: z.literal(3),
    id: idSchema,
    name: z.string().min(1).max(160),
    description: z.string().max(1000),
    inputs: z.array(systemInputSchema).min(1).max(16),
    outputName: z.string().min(1).max(160),
    outputStepId: idSchema.optional(),
    steps: z.array(stepSchema).max(60),
    layout: z
      .record(idSchema, z.object({ x: z.number().finite(), y: z.number().finite() }).strict())
      .optional(),
    exampleRun: exampleRunSchema.optional(),
  })
  .strict();
export type AgentSystem = z.infer<typeof systemSchema>;

export const repoIndexEntrySchema = z
  .object({
    id: idSchema,
    name: z.string().min(1).max(160),
    description: z.string().max(1000),
    path: z.string().min(1).max(240),
    revision: z.string().min(1).max(80),
    /** Optional heading. Entries sharing one are listed together under a fold. */
    group: z.string().min(1).max(80).optional(),
  })
  .strict();
export type RepoIndexEntry = z.infer<typeof repoIndexEntrySchema>;

export const repoIndexSchema = z
  .object({
    schemaVersion: z.literal(3),
    name: z.string().min(1).max(160),
    description: z.string().max(2000),
    workflows: z.array(repoIndexEntrySchema).min(1).max(100),
  })
  .strict();
export type RepoIndex = z.infer<typeof repoIndexSchema>;

export interface ValidationIssue {
  owner: string;
  message: string;
}

export function slugifyId(text: string, fallback = 'workflow'): string {
  const cleaned = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 64);
  return cleaned || fallback;
}

export function resolveOutputStep(system: AgentSystem): WorkflowStep | undefined {
  if (system.outputStepId) {
    return system.steps.find((s) => s.id === system.outputStepId);
  }
  const referenced = new Set<string>();
  for (const step of system.steps) {
    for (const ref of step.inputs) {
      if (!ref.startsWith('$input:')) referenced.add(ref);
    }
  }
  const sinks = system.steps.filter((s) => !referenced.has(s.id));
  return sinks.length === 1 ? sinks[0] : system.steps.at(-1);
}

export function reaches(system: AgentSystem, fromId: string, toId: string): boolean {
  if (fromId === toId) return true;
  const forward = new Map<string, string[]>();
  for (const step of system.steps) {
    for (const ref of step.inputs) {
      if (!ref.startsWith('$input:')) {
        const list = forward.get(ref) ?? [];
        list.push(step.id);
        forward.set(ref, list);
      }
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

export function wouldCreateCycle(
  system: AgentSystem,
  sourceStepId: string,
  targetStepId: string,
): boolean {
  return sourceStepId === targetStepId || reaches(system, targetStepId, sourceStepId);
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
 * Resolves which input ref holds the items for a `map` step: an explicit `listInput` if active,
 * otherwise an upstream `split`/`unusual` step, else the first upstream step, else the first
 * active workflow input.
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
    if (!ref.startsWith('$input:') && stepById.has(ref)) return ref;
  }
  const inputIds = new Set(system.inputs.map((i) => i.id));
  for (const ref of active) {
    if (ref.startsWith('$input:') && inputIds.has(ref.slice('$input:'.length))) return ref;
  }
  return undefined;
}

export function deleteStep(system: AgentSystem, stepId: string): AgentSystem {
  const target = system.steps.find((s) => s.id === stepId);
  if (!target) return system;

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
      if (
        nextStep.kind === 'map' &&
        nextStep.listInput &&
        (nextStep.listInput === stepId ||
          (!nextStep.listInput.startsWith('$input:') &&
            !nextStep.inputs.includes(nextStep.listInput)))
      ) {
        const { listInput: _listInput, ...rest } = nextStep;
        nextStep = rest;
      }
      if (nextStep.kind === 'check' && nextStep.retry?.targetStepId === stepId) {
        const { retry: _retry, ...rest } = nextStep;
        return rest;
      }
      return nextStep;
    });

  const nextLayout = system.layout ? { ...system.layout } : undefined;
  if (nextLayout) delete nextLayout[stepId];

  let nextExampleRun = system.exampleRun;
  if (system.exampleRun?.stepOutputs && stepId in system.exampleRun.stepOutputs) {
    const nextOutputs = { ...system.exampleRun.stepOutputs };
    delete nextOutputs[stepId];
    nextExampleRun = cleanExampleRun({ ...system.exampleRun, stepOutputs: nextOutputs });
  }

  const { exampleRun: _prevExample, ...baseSystem } = system;
  const candidate: AgentSystem = {
    ...baseSystem,
    steps: splicedSteps,
    outputStepId: system.outputStepId === stepId ? undefined : system.outputStepId,
    ...(nextLayout ? { layout: nextLayout } : {}),
    ...(nextExampleRun ? { exampleRun: nextExampleRun } : {}),
  };

  // Defensive pass: remove any retry whose target no longer feeds into the check step.
  const cleanedSteps = candidate.steps.map((s) => {
    if (s.kind === 'check' && s.retry && !reaches(candidate, s.retry.targetStepId, s.id)) {
      const { retry: _retry, ...rest } = s;
      return rest;
    }
    return s;
  });

  return { ...candidate, steps: cleanedSteps };
}

export function validateSystem(system: AgentSystem): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const parsed = systemSchema.safeParse(system);
  if (!parsed.success) {
    for (const err of parsed.error.issues) {
      issues.push({
        owner: String(err.path[0] ?? 'system'),
        message: `${err.path.join('.') || 'system'}: ${err.message}`,
      });
    }
    return issues;
  }

  const inputIds = new Set<string>();
  for (const inp of system.inputs) {
    if (inputIds.has(inp.id)) {
      issues.push({ owner: inp.id, message: `Duplicate input id "${inp.id}".` });
    }
    inputIds.add(inp.id);
  }

  const stepIds = new Set<string>();
  for (const step of system.steps) {
    if (stepIds.has(step.id)) {
      issues.push({ owner: step.id, message: `Duplicate step id "${step.id}".` });
    }
    stepIds.add(step.id);
  }

  if (!system.steps.length) {
    issues.push({
      owner: system.id,
      message: 'Add at least one step to run or share this workflow.',
    });
  }

  const hasSharedInput = system.inputs.some((inp) => Boolean(inp.shared));

  for (const step of system.steps) {
    if (step.kind !== 'check' && !step.task.trim() && !step.instructionsOverride?.trim()) {
      issues.push({ owner: step.id, message: `"${step.name}" needs a short task description.` });
    }
    for (const ref of step.inputs) {
      if (ref.startsWith('$input:')) {
        const inputId = ref.slice('$input:'.length);
        if (!inputIds.has(inputId)) {
          issues.push({ owner: step.id, message: `Unknown system input "${inputId}".` });
        }
      } else if (!stepIds.has(ref)) {
        issues.push({ owner: step.id, message: `Unknown upstream step "${ref}".` });
      } else if (ref === step.id) {
        issues.push({ owner: step.id, message: `"${step.name}" cannot receive its own output.` });
      }
    }

    if (step.kind === 'single') {
      const outputMode = step.outputMode ?? 'single';
      if ((outputMode === 'single' || outputMode === 'combine') && step.itemCount !== undefined) {
        issues.push({
          owner: step.id,
          message: `"${step.name}" sets itemCount, which is only valid for split or unusual-options steps.`,
        });
      }
      if (outputMode !== 'split' && step.splitCap !== undefined) {
        issues.push({
          owner: step.id,
          message: `"${step.name}" sets splitCap, which is only valid for Split into parts steps.`,
        });
      }
    }

    if (step.kind === 'parallel' && step.roles && step.roles.length > step.members) {
      issues.push({
        owner: step.id,
        message: `"${step.name}" has ${step.roles.length} angles for only ${step.members} agents.`,
      });
    }

    if (step.kind === 'map') {
      if (step.inputs.length === 0 && !hasSharedInput) {
        issues.push({
          owner: step.id,
          message: `"${step.name}" needs an upstream list or workflow input to split one item per agent.`,
        });
      }
      if (step.listInput) {
        const active = effectiveStepInputs(system, step);
        const known = step.listInput.startsWith('$input:')
          ? inputIds.has(step.listInput.slice('$input:'.length))
          : stepIds.has(step.listInput);
        if (!known || !active.includes(step.listInput)) {
          issues.push({
            owner: step.id,
            message: `"${step.name}" selects "${step.listInput}" as its item list, which is not one of its active inputs.`,
          });
        }
      }
    }

    if (step.kind === 'team' && step.roles && step.roles.length > step.members) {
      issues.push({
        owner: step.id,
        message: `"${step.name}" has ${step.roles.length} roles for only ${step.members} agents.`,
      });
    }

    if (step.kind === 'check') {
      if (!step.criterion.trim()) {
        issues.push({
          owner: step.id,
          message: `"${step.name}" needs an acceptance criterion.`,
        });
      }
      if (step.retry) {
        if (!stepIds.has(step.retry.targetStepId)) {
          issues.push({
            owner: step.id,
            message: `Retry target "${step.retry.targetStepId}" does not exist.`,
          });
        } else if (step.retry.targetStepId === step.id) {
          issues.push({
            owner: step.id,
            message: `"${step.name}" cannot retry itself.`,
          });
        } else if (!reaches(system, step.retry.targetStepId, step.id)) {
          issues.push({
            owner: step.id,
            message: `Retry target "${step.retry.targetStepId}" must feed into "${step.name}".`,
          });
        }
      }
    }
  }

  if (system.outputStepId && !stepIds.has(system.outputStepId)) {
    issues.push({
      owner: system.id,
      message: `Selected output step "${system.outputStepId}" does not exist.`,
    });
  }

  const visiting = new Set<string>();
  const visited = new Set<string>();
  const stepMap = new Map(system.steps.map((s) => [s.id, s]));
  const dfs = (id: string) => {
    if (visited.has(id)) return;
    if (visiting.has(id)) {
      issues.push({ owner: id, message: `Cycle detected involving step "${id}".` });
      return;
    }
    visiting.add(id);
    const step = stepMap.get(id);
    if (step) {
      for (const ref of step.inputs) {
        if (!ref.startsWith('$input:') && stepMap.has(ref)) dfs(ref);
      }
    }
    visiting.delete(id);
    visited.add(id);
  };
  for (const step of system.steps) dfs(step.id);

  return issues;
}

export function orderedSteps(system: AgentSystem): WorkflowStep[] {
  const placed = new Set<string>();
  const remaining = [...system.steps];
  const result: WorkflowStep[] = [];
  while (remaining.length) {
    const ready = remaining.filter((step) =>
      step.inputs.filter((ref) => !ref.startsWith('$input:')).every((ref) => placed.has(ref)),
    );
    if (!ready.length) {
      result.push(...remaining);
      break;
    }
    for (const step of ready) {
      placed.add(step.id);
      result.push(step);
    }
    for (let i = remaining.length - 1; i >= 0; i--) {
      if (placed.has(remaining[i].id)) remaining.splice(i, 1);
    }
  }
  return result;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') {
    return (
      '{' +
      Object.entries(value)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => JSON.stringify(k) + ':' + canonical(v))
        .join(',') +
      '}'
    );
  }
  return JSON.stringify(value) ?? 'null';
}

export function cleanExampleRun(example?: ExampleRun): ExampleRun | undefined {
  if (!example) return undefined;
  const inputs = example.inputs
    ? Object.fromEntries(Object.entries(example.inputs).filter(([, v]) => v.length > 0))
    : undefined;
  const stepOutputs = example.stepOutputs
    ? Object.fromEntries(Object.entries(example.stepOutputs).filter(([, v]) => v.length > 0))
    : undefined;
  const hasInputs = Boolean(inputs && Object.keys(inputs).length > 0);
  const hasSteps = Boolean(stepOutputs && Object.keys(stepOutputs).length > 0);
  const hasOutput = Boolean(example.output && example.output.length > 0);
  const hasNote = Boolean(example.note && example.note.length > 0);
  if (!hasInputs && !hasSteps && !hasOutput && !hasNote) return undefined;
  const hasRevision = Boolean(example.revision && example.revision.length > 0);
  const hasModel = Boolean(example.model && example.model.length > 0);
  const hasMode = Boolean(example.mode && example.mode.length > 0);
  const hasStats = Boolean(example.stats && example.stats.length > 0);
  return {
    ...(hasInputs ? { inputs } : {}),
    ...(hasSteps ? { stepOutputs } : {}),
    ...(hasOutput ? { output: example.output } : {}),
    ...(hasNote ? { note: example.note } : {}),
    ...(hasRevision ? { revision: example.revision } : {}),
    ...(hasModel ? { model: example.model } : {}),
    ...(hasMode ? { mode: example.mode } : {}),
    ...(hasStats ? { stats: example.stats } : {}),
  };
}

export function hasExampleRun(system: AgentSystem): boolean {
  const ex = system.exampleRun;
  if (!ex) return false;
  if (ex.output?.trim()) return true;
  if (ex.stepOutputs && system.steps.some((s) => Boolean(ex.stepOutputs?.[s.id]?.trim()))) {
    return true;
  }
  if (ex.inputs && system.inputs.some((i) => Boolean(ex.inputs?.[i.id]?.trim()))) {
    return true;
  }
  return false;
}

export function sameExampleRun(a?: ExampleRun, b?: ExampleRun): boolean {
  return canonical(cleanExampleRun(a) ?? null) === canonical(cleanExampleRun(b) ?? null);
}

export function systemRevision(system: AgentSystem): string {
  const { layout: _layout, exampleRun: _exampleRun, steps, ...rest } = system;
  const semanticSteps = steps.map((step) => {
    const { component: _component, ...semanticStep } = step;
    return semanticStep;
  });
  return bytesToHex(sha256(new TextEncoder().encode(canonical({ ...rest, steps: semanticSteps }))));
}

/**
 * True when a step runs directly in the host's main session (e.g. image/media generation on a
 * single `Work alone` step) rather than inside a fresh subagent. Restricted to `single` steps
 * with `outputMode === 'single'` so stray flags can never hijack other component types.
 */
export function isMainSessionStep(step: WorkflowStep): boolean {
  if (step.kind !== 'single' || (step.outputMode ?? 'single') !== 'single') return false;
  if (step.executionContext) return step.executionContext === 'main-session';
  return Boolean(step.capabilities?.includes('image-generation'));
}

export function systemPrinciples(system: AgentSystem): string[] {
  const seen = new Set<string>();
  for (const step of system.steps) {
    switch (step.kind) {
      case 'single':
        if (step.outputMode === 'unusual') seen.add('Escape mode collapse');
        else if (step.outputMode === 'split') seen.add('Task decomposition');
        else if (step.outputMode === 'combine') seen.add('Synthesize & keep tensions');
        else seen.add('Focused stages');
        break;
      case 'parallel':
        seen.add('Prevent groupthink');
        break;
      case 'map':
        seen.add('Per-item isolation');
        break;
      case 'team':
        seen.add('Convergent team refinement');
        break;
      case 'choose':
        seen.add('Commit & prune context');
        break;
      case 'human':
        seen.add('Human checkpoint');
        break;
      case 'check':
        if (step.strategy === 'counterfactual') seen.add('Counterfactual verification');
        else seen.add(step.retry ? 'Outside check + bounded retry' : 'Independent oversight');
        break;
    }
  }
  return [...seen];
}

export function autoLayout(system: AgentSystem): AgentSystem {
  const steps = orderedSteps(system);
  const rank = new Map<string, number>();
  for (const step of steps) {
    const parents = step.inputs
      .filter((r) => !r.startsWith('$input:'))
      .map((id) => rank.get(id) ?? 0);
    rank.set(step.id, parents.length ? Math.max(...parents) + 1 : 0);
  }
  const rows = new Map<number, number>();
  const layout: Record<string, { x: number; y: number }> = {};
  for (const step of steps) {
    const col = rank.get(step.id) ?? 0;
    const row = rows.get(col) ?? 0;
    rows.set(col, row + 1);
    layout[step.id] = { x: col * 320, y: row * 150 + 40 };
  }
  return { ...system, layout };
}

/** The name a workflow has until the user gives it one. The schema does not allow an empty name. */
export const DEFAULT_WORKFLOW_NAME = 'Untitled workflow';
/** The folder name that goes with DEFAULT_WORKFLOW_NAME. */
export const DEFAULT_WORKFLOW_ID = 'untitled-workflow';
/** The final output name a blank workflow starts with. */
export const DEFAULT_OUTPUT_NAME = 'Final result';

/**
 * A blank workflow. Its first input is given to every step, so a step added later still sees
 * what the user supplied; an author who wants a step kept from it can turn that off.
 */
export function newBlankSystem(name = DEFAULT_WORKFLOW_NAME): AgentSystem {
  return {
    schemaVersion: 3,
    id: slugifyId(name, DEFAULT_WORKFLOW_ID),
    name,
    description: '',
    inputs: [{ id: 'topic', name: 'Topic', sample: '', shared: true, required: true }],
    outputName: DEFAULT_OUTPUT_NAME,
    steps: [],
    layout: {},
  };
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

export function nextWorkflowInput(system: AgentSystem): SystemInput {
  const existing = new Set(system.inputs.map((i) => i.id));
  let num = system.inputs.length + 1;
  while (existing.has(`input-${num}`)) num++;
  return {
    id: `input-${num}`,
    name: `Input ${num}`,
    sample: '',
    shared: false,
    required: true,
  };
}

export function uniqueStepId(system: AgentSystem, base: string): string {
  const existing = new Set(system.steps.map((s) => s.id));
  const clean = slugifyId(base, 'step');
  if (!existing.has(clean)) return clean;
  for (let i = 2; i < 1000; i++) {
    const candidate = `${clean}-${i}`;
    if (!existing.has(candidate)) return candidate;
  }
  return `${clean}-${Date.now()}`;
}

export function createStep(kind: StepKind, id: string, inputs: string[]): WorkflowStep {
  switch (kind) {
    case 'single':
      return {
        id,
        kind: 'single',
        name: 'Work alone',
        outputMode: 'single',
        task: 'Complete this stage using only the supplied inputs and produce a crisp result.',
        inputs,
        outputLabel: 'Draft',
      };
    case 'parallel':
      return {
        id,
        kind: 'parallel',
        name: 'Work apart',
        members: 3,
        task: 'Develop an independent take on the task without seeing other workers’ drafts.',
        inputs,
        outputLabel: 'Independent takes',
      };
    case 'map':
      return {
        id,
        kind: 'map',
        name: 'Work each apart',
        maxItems: 8,
        task: 'Work exclusively on your individually assigned item without seeing other items or peer drafts.',
        inputs,
        outputLabel: 'Item outputs',
      };
    case 'team':
      return {
        id,
        kind: 'team',
        name: 'Work together',
        members: 3,
        rounds: 2,
        task: 'Work together across rounds to refine and stress-test a shared solution, keeping unresolved objections visible.',
        inputs,
        outputLabel: 'Team result',
      };
    case 'choose':
      return {
        id,
        kind: 'choose',
        name: 'Choose',
        keepCount: 1,
        task: 'Select the strongest option against the goal, develop it into a concrete brief, and drop all unselected options.',
        inputs,
        outputLabel: 'Chosen brief',
      };
    case 'human':
      return {
        id,
        kind: 'human',
        name: 'Ask me',
        task: 'Present the upstream options or draft concisely and ask the user how to proceed.',
        inputs,
        outputLabel: 'Your decision',
      };
    case 'check':
      return {
        id,
        kind: 'check',
        name: 'Outside check',
        strategy: 'criteria',
        criterion:
          'Accept only if every claim is grounded, accurate, and satisfies the user’s goal.',
        evaluators: 1,
        inputs,
        outputLabel: 'Verified result',
      };
  }
}

/** The schema version this build reads and writes. It is the public contract for files on GitHub. */
export const SCHEMA_VERSION = 3;

/**
 * Says, in plain words, why a file from another schema version cannot be opened. Returns
 * nothing when the file's version is this build's, or when it states no usable version (the
 * schema's own message then names what is wrong).
 */
export function schemaVersionProblem(data: unknown, what = 'This workflow'): string | undefined {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return undefined;
  const version = (data as { schemaVersion?: unknown }).schemaVersion;
  if (typeof version !== 'number' || !Number.isFinite(version)) return undefined;
  if (version < SCHEMA_VERSION) {
    return `${what} was made with an earlier version of Agent Systems Studio and can’t be opened here.`;
  }
  if (version > SCHEMA_VERSION) {
    return `${what} was made with a newer version of Agent Systems Studio and can’t be opened here. Reload the page to get the latest version, then try again.`;
  }
  return undefined;
}

/** Reads a repository's `index.json`, with the same plain version message as a workflow. */
export function parseRepoIndexJson(raw: string, repo: string): RepoIndex {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error(`Invalid index.json in ${repo}.`);
  }
  const versionProblem = schemaVersionProblem(data, `The workflow list in ${repo}`);
  if (versionProblem) throw new Error(versionProblem);
  const parsed = repoIndexSchema.safeParse(data);
  if (!parsed.success) throw new Error(`Invalid index.json in ${repo}.`);
  return parsed.data;
}

export function parseSystemJson(raw: string): AgentSystem {
  if (raw.length > 2_000_000) throw new Error('Workflow JSON exceeds 2 MB.');
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error('This workflow file is not valid JSON.');
  }
  const versionProblem = schemaVersionProblem(data);
  if (versionProblem) throw new Error(versionProblem);
  const parsed = systemSchema.safeParse(data);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new Error(
      `Invalid workflow JSON (${first?.path.join('.') || 'root'}): ${first?.message ?? 'schema mismatch'}`,
    );
  }
  const issues = validateSystem(parsed.data);
  if (issues.length) throw new Error(issues[0].message);
  return parsed.data;
}

export function encodeShareFragment(system: AgentSystem, baseUrl: string): string {
  let bytes = new TextEncoder().encode(JSON.stringify(system));
  if (bytes.length > 36_000 && system.exampleRun) {
    const { exampleRun: _exampleRun, ...withoutExample } = system;
    bytes = new TextEncoder().encode(JSON.stringify(withoutExample));
  }
  if (bytes.length > 36_000) {
    throw new Error('This workflow is too large for a direct link. Share it via GitHub instead.');
  }
  const encoded = btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
  const url = new URL(baseUrl);
  url.search = '';
  url.hash = `s=${encoded}`;
  return url.href;
}

export function decodeShareFragment(fragment: string): AgentSystem {
  const encoded = fragment.replace(/^#?s=/, '');
  if (!encoded || encoded.length > 52_000) {
    throw new Error('The shared workflow link is empty or too large.');
  }
  const padded = encoded.replaceAll('-', '+').replaceAll('_', '/');
  let text: string;
  try {
    const bytes = Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    // A link cut short in a message, most often. The decoder's own words would not help.
    throw new Error('This link is incomplete or damaged. Ask for it to be copied again.');
  }
  return parseSystemJson(text);
}
