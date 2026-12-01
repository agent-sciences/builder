import {
  SHARE_DECOMPRESS_LIMIT_BYTES,
  SHARE_FRAGMENT_MAX_CHARS,
  base64UrlToBytes,
  schemaVersionProblem,
  systemSchema,
  type AgentSystem,
  type ValidationIssue,
  type WorkflowStep,
} from './schema.ts';
import { analyzeGraph, effectiveStepInputs, resolveMapListInput } from './graph.ts';
import { hasDefaultWording } from './components.ts';
import {
  PLACEHOLDER_WORDING,
  assessPlatform,
  estimateCalls,
  type CallEstimate,
  type PlatformFinding,
  type PlatformId,
} from './platforms.ts';

export type DiagnosticSeverity = 'error' | 'warning' | 'info';

export type DiagnosticScope =
  { kind: 'system' } | { kind: 'step'; stepId: string } | { kind: 'input'; inputId: string };

export interface Diagnostic {
  source: 'validation' | 'author' | 'platform';
  /** `'error'` blocks running and sharing. */
  severity: DiagnosticSeverity;
  scope: DiagnosticScope;
  /** Omitted for platform-independent diagnostics (validation & author rules). */
  platformId?: PlatformId;
  code: string;
  /** Plain-English message using human step/input names, never raw internal IDs when avoidable. */
  message: string;
  /** Concise badge fragment for step cards. */
  short: string;
}

export interface AlsoPlatformDiagnostics {
  platformId: PlatformId;
  diagnostics: Diagnostic[];
}

export interface DiagnosticsResult {
  /** Primary diagnostics (validation + author + chosen platform). */
  primary: Diagnostic[];
  /** Validation errors plus primary-platform hard errors. */
  errors: Diagnostic[];
  /** Validation errors only (platform-independent). */
  validationErrors: Diagnostic[];
  /** Primary warnings (author + chosen platform). */
  warnings: Diagnostic[];
  /** Primary informational notices (author + chosen platform). */
  infos: Diagnostic[];
  /** Primary diagnostics indexed by step ID. */
  byStep: Record<string, Diagnostic[]>;
  /** Primary diagnostics indexed by workflow input ID. */
  byInput: Record<string, Diagnostic[]>;
  /** Platform diagnostics for additional platforms the author asked to check. */
  also: AlsoPlatformDiagnostics[];
  /** Secondary platform problems (`error` / `warning`) indexed by step ID. */
  alsoByStep: Record<string, Diagnostic[]>;
  /** Call / retry estimate for the workflow. */
  calls: CallEstimate;
  primaryPlatform: PlatformId;
}

function stepDisplayName(step: WorkflowStep, numberOf?: Record<string, number>): string {
  const trimmed = step.name.trim();
  const num = numberOf?.[step.id];
  if (trimmed) return trimmed;
  return num ? `Step ${num}` : 'Untitled step';
}

function formatSchemaIssueScope(
  system: AgentSystem,
  path: readonly PropertyKey[],
): DiagnosticScope {
  if (path[0] === 'steps' && typeof path[1] === 'number') {
    const step = system.steps[path[1]];
    if (step?.id) return { kind: 'step', stepId: step.id };
  }
  if (path[0] === 'inputs' && typeof path[1] === 'number') {
    const inp = system.inputs[path[1]];
    if (inp?.id) return { kind: 'input', inputId: inp.id };
  }
  return { kind: 'system' };
}

function isEmptyNameIssue(err: { code: string; path: PropertyKey[] }): boolean {
  if (err.code !== 'too_small') return false;
  const p = err.path;
  if (p.length === 1 && (p[0] === 'name' || p[0] === 'outputName')) return true;
  if (
    p.length === 3 &&
    (p[0] === 'steps' || p[0] === 'inputs') &&
    typeof p[1] === 'number' &&
    p[2] === 'name'
  ) {
    return true;
  }
  return false;
}

/**
 * Produces structured, human-readable validation diagnostics (`source: 'validation'`,
 * `severity: 'error'`) with exact step/input scopes.
 */
export function validationDiagnostics(system: AgentSystem): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const parsed = systemSchema.safeParse(system);
  if (!parsed.success) {
    const hasNonBlankNameErrors = parsed.error.issues.some((err) => !isEmptyNameIssue(err));
    if (hasNonBlankNameErrors) {
      const safeNumberOf =
        Array.isArray(system.steps) &&
        system.steps.every((s) => s && typeof s.id === 'string' && Array.isArray(s.inputs))
          ? analyzeGraph(system).numberOf
          : undefined;
      for (const err of parsed.error.issues) {
        const scope = formatSchemaIssueScope(system, err.path);
        let message = `${err.path.join('.') || 'system'}: ${err.message}`;
        let short = 'Fix this setting';
        let code = 'schema-invalid';
        if (err.path[0] === 'steps' && typeof err.path[1] === 'number') {
          const idx = err.path[1];
          const step = system.steps[idx];
          const num = step?.id ? (safeNumberOf?.[step.id] ?? idx + 1) : idx + 1;
          const label = step?.name?.trim() || `Step ${num}`;
          if (err.path[2] === 'name') {
            code = 'blank-step-name';
            message = `${label} needs a name.`;
            short = 'Needs a step name';
          } else {
            message = `${label}: ${err.message}`;
          }
        } else if (err.path[0] === 'inputs' && typeof err.path[1] === 'number') {
          const idx = err.path[1];
          const inp = system.inputs[idx];
          const label = inp?.name?.trim() || `Input ${idx + 1}`;
          if (err.path[2] === 'name') {
            code = 'blank-input-name';
            message = `${label} needs a name.`;
            short = 'Needs an input name';
          } else {
            message = `${label}: ${err.message}`;
          }
        } else if (err.path[0] === 'name') {
          code = 'blank-workflow-name';
          message = 'Workflow needs a name.';
          short = 'Needs a workflow name';
        } else if (err.path[0] === 'outputName') {
          code = 'blank-output-name';
          message = 'Workflow needs a final output name.';
          short = 'Needs an output name';
        }
        diagnostics.push({
          source: 'validation',
          severity: 'error',
          scope,
          code,
          message,
          short,
        });
      }
      return diagnostics;
    }
  }

  const graph = analyzeGraph(system);

  if (!system.name.trim()) {
    diagnostics.push({
      source: 'validation',
      severity: 'error',
      scope: { kind: 'system' },
      code: 'blank-workflow-name',
      message: 'Workflow needs a name.',
      short: 'Needs a workflow name',
    });
  }

  if (!system.outputName.trim()) {
    diagnostics.push({
      source: 'validation',
      severity: 'error',
      scope: { kind: 'system' },
      code: 'blank-output-name',
      message: 'Workflow needs a final output name.',
      short: 'Needs an output name',
    });
  }

  const inputIds = new Set<string>();
  const inputById = new Map(system.inputs.map((inp) => [inp.id, inp]));
  for (const inp of system.inputs) {
    if (!inp.name.trim()) {
      diagnostics.push({
        source: 'validation',
        severity: 'error',
        scope: { kind: 'input', inputId: inp.id },
        code: 'blank-input-name',
        message: 'Every workflow input needs a name.',
        short: 'Needs an input name',
      });
    }
    if (inputIds.has(inp.id)) {
      diagnostics.push({
        source: 'validation',
        severity: 'error',
        scope: { kind: 'input', inputId: inp.id },
        code: 'duplicate-input-id',
        message: `Duplicate input id "${inp.id}".`,
        short: 'Duplicate input ID',
      });
    }
    inputIds.add(inp.id);
  }

  const stepIds = new Set<string>();
  for (const step of system.steps) {
    if (stepIds.has(step.id)) {
      diagnostics.push({
        source: 'validation',
        severity: 'error',
        scope: { kind: 'step', stepId: step.id },
        code: 'duplicate-step-id',
        message: `Duplicate step id "${step.id}".`,
        short: 'Duplicate step ID',
      });
    }
    stepIds.add(step.id);
  }

  if (!system.steps.length) {
    diagnostics.push({
      source: 'validation',
      severity: 'error',
      scope: { kind: 'system' },
      code: 'empty-steps',
      message: 'Add at least one step to run or share this workflow.',
      short: 'Add at least one step',
    });
  }

  const hasSharedInput = system.inputs.some((inp) => Boolean(inp.shared));

  for (const step of system.steps) {
    const label = stepDisplayName(step, graph.numberOf);
    const scope: DiagnosticScope = { kind: 'step', stepId: step.id };

    if (!step.name.trim()) {
      diagnostics.push({
        source: 'validation',
        severity: 'error',
        scope,
        code: 'blank-step-name',
        message: `${label} needs a name.`,
        short: 'Needs a step name',
      });
    }

    if (step.kind !== 'check' && !step.task.trim() && !step.instructionsOverride?.trim()) {
      diagnostics.push({
        source: 'validation',
        severity: 'error',
        scope,
        code: 'missing-task',
        message: `"${label}" needs a short task description.`,
        short: 'Needs a task description',
      });
    }

    for (const ref of step.inputs) {
      if (ref.startsWith('$input:')) {
        const inputId = ref.slice('$input:'.length);
        if (!inputIds.has(inputId)) {
          diagnostics.push({
            source: 'validation',
            severity: 'error',
            scope,
            code: 'unknown-input',
            message: `"${label}" references unknown system input "${inputId}".`,
            short: 'References a missing input',
          });
        }
      } else if (!stepIds.has(ref)) {
        diagnostics.push({
          source: 'validation',
          severity: 'error',
          scope,
          code: 'unknown-step',
          message: `"${label}" references unknown upstream step "${ref}".`,
          short: 'References a missing step',
        });
      } else if (ref === step.id) {
        diagnostics.push({
          source: 'validation',
          severity: 'error',
          scope,
          code: 'self-input',
          message: `"${label}" cannot receive its own output.`,
          short: 'Cannot receive its own output',
        });
      }
    }

    if (step.kind === 'single') {
      const outputMode = step.outputMode ?? 'single';
      if ((outputMode === 'single' || outputMode === 'combine') && step.itemCount !== undefined) {
        diagnostics.push({
          source: 'validation',
          severity: 'error',
          scope,
          code: 'invalid-item-count',
          message: `"${label}" sets itemCount, which is only valid for split or unusual-options steps.`,
          short: 'Invalid item count setting',
        });
      }
      if (outputMode !== 'split' && step.splitCap !== undefined) {
        diagnostics.push({
          source: 'validation',
          severity: 'error',
          scope,
          code: 'invalid-split-cap',
          message: `"${label}" sets splitCap, which is only valid for Split into parts steps.`,
          short: 'Invalid split cap setting',
        });
      }
    }

    if (step.kind === 'parallel' && step.roles) {
      if (step.roles.some((role) => !role.trim())) {
        diagnostics.push({
          source: 'validation',
          severity: 'error',
          scope,
          code: 'blank-role',
          message: `"${label}" has an empty angle entry. Fill it in or remove it.`,
          short: 'Contains an empty angle',
        });
      }
      if (step.roles.length > step.members) {
        diagnostics.push({
          source: 'validation',
          severity: 'error',
          scope,
          code: 'too-many-roles',
          message: `"${label}" has ${step.roles.length} angles for only ${step.members} agents.`,
          short: `More angles (${step.roles.length}) than agents (${step.members})`,
        });
      }
    }

    if (step.kind === 'map') {
      if (step.inputs.length === 0 && !hasSharedInput) {
        diagnostics.push({
          source: 'validation',
          severity: 'error',
          scope,
          code: 'map-missing-input',
          message: `"${label}" needs an upstream list or workflow input to split one item per agent.`,
          short: 'Needs an input list to map over',
        });
      }
      if (step.listInput) {
        const active = effectiveStepInputs(system, step);
        const known = step.listInput.startsWith('$input:')
          ? inputIds.has(step.listInput.slice('$input:'.length))
          : stepIds.has(step.listInput);
        if (!known || !active.includes(step.listInput)) {
          const refLabel = step.listInput.startsWith('$input:')
            ? (inputById.get(step.listInput.slice('$input:'.length))?.name ?? step.listInput)
            : (graph.stepById.get(step.listInput)?.name ?? step.listInput);
          diagnostics.push({
            source: 'validation',
            severity: 'error',
            scope,
            code: 'invalid-list-input',
            message: `"${label}" selects "${refLabel}" as its item list, which is not one of its active inputs.`,
            short: 'Selected item list is not connected',
          });
        }
      }
    }

    if (step.kind === 'team' && step.roles) {
      if (step.roles.some((role) => !role.trim())) {
        diagnostics.push({
          source: 'validation',
          severity: 'error',
          scope,
          code: 'blank-role',
          message: `"${label}" has an empty role entry. Fill it in or remove it.`,
          short: 'Contains an empty role',
        });
      }
      if (step.roles.length > step.members) {
        diagnostics.push({
          source: 'validation',
          severity: 'error',
          scope,
          code: 'too-many-roles',
          message: `"${label}" has ${step.roles.length} roles for only ${step.members} agents.`,
          short: `More roles (${step.roles.length}) than teammates (${step.members})`,
        });
      }
    }

    if (step.kind === 'check') {
      if (!step.criterion.trim()) {
        diagnostics.push({
          source: 'validation',
          severity: 'error',
          scope,
          code: 'missing-criterion',
          message: `"${label}" needs an acceptance criterion.`,
          short: 'Needs an acceptance criterion',
        });
      }
      if (step.retry) {
        const targetId = step.retry.targetStepId;
        const targetStep = graph.stepById.get(targetId);
        const targetLabel = targetStep ? stepDisplayName(targetStep, graph.numberOf) : targetId;
        if (!stepIds.has(targetId)) {
          diagnostics.push({
            source: 'validation',
            severity: 'error',
            scope,
            code: 'unknown-retry-target',
            message: `Retry target "${targetLabel}" does not exist.`,
            short: 'Retry target is missing',
          });
        } else if (targetId === step.id) {
          diagnostics.push({
            source: 'validation',
            severity: 'error',
            scope,
            code: 'self-retry',
            message: `"${label}" cannot retry itself.`,
            short: 'Cannot retry itself',
          });
        } else if (!graph.reaches(targetId, step.id)) {
          diagnostics.push({
            source: 'validation',
            severity: 'error',
            scope,
            code: 'unreachable-retry-target',
            message: `Retry target "${targetLabel}" must feed into "${label}".`,
            short: `Retry target "${targetLabel}" no longer feeds here`,
          });
        }
      }
    }
  }

  if (system.outputStepId && !stepIds.has(system.outputStepId)) {
    diagnostics.push({
      source: 'validation',
      severity: 'error',
      scope: { kind: 'system' },
      code: 'unknown-output-step',
      message: `Selected output step "${system.outputStepId}" does not exist.`,
      short: 'Output step is missing',
    });
  }

  for (const cycleStepId of graph.cycles) {
    const cycleStep = graph.stepById.get(cycleStepId);
    const label = cycleStep ? stepDisplayName(cycleStep, graph.numberOf) : cycleStepId;
    diagnostics.push({
      source: 'validation',
      severity: 'error',
      scope: { kind: 'step', stepId: cycleStepId },
      code: 'cycle',
      message: `Cycle detected involving "${label}".`,
      short: 'Part of a circular connection',
    });
  }

  return diagnostics;
}

/** Backwards-compatible validator for CLI and library consumers. */
export function validateSystem(system: AgentSystem): ValidationIssue[] {
  return validationDiagnostics(system).map((d) => ({
    owner:
      d.scope.kind === 'step'
        ? d.scope.stepId
        : d.scope.kind === 'input'
          ? d.scope.inputId
          : system.id || 'system',
    message: d.message,
  }));
}

/**
 * Parses and strictly validates a workflow JSON string. Never runs `normalizeSystem()`, so
 * broken imported files fail with clear validation errors rather than being silently repaired.
 */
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

/**
 * Decompresses `deflate-raw` bytes with an explicit streaming byte cap so crafted `#z=` URLs
 * cannot exhaust memory before `parseSystemJson` runs.
 */
async function inflateWithLimit(bytes: Uint8Array, limitBytes: number): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('This browser cannot open compressed share links. Ask for a GitHub link.');
  }
  const stream = new Blob([new Uint8Array(bytes)])
    .stream()
    .pipeThrough(new DecompressionStream('deflate-raw'));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > limitBytes) {
        await reader.cancel();
        throw new Error('The shared workflow link exceeds the maximum size.');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

/**
 * Decodes either a compressed `#z=` Studio direct share fragment or a legacy `#s=` fragment,
 * enforcing a 256 KB decompressed byte ceiling before parsing and strict validation.
 */
export async function decodeShareFragment(fragment: string): Promise<AgentSystem> {
  const trimmed = fragment.trim();
  const isCompressed = trimmed.startsWith('#z=') || trimmed.startsWith('z=');
  const isLegacy = trimmed.startsWith('#s=') || trimmed.startsWith('s=');
  const encoded = isCompressed
    ? trimmed.replace(/^#?z=/, '')
    : isLegacy
      ? trimmed.replace(/^#?s=/, '')
      : '';

  if (!encoded || encoded.length > SHARE_FRAGMENT_MAX_CHARS) {
    throw new Error('The shared workflow link is empty or too large.');
  }

  let text: string;
  try {
    const rawBytes = base64UrlToBytes(encoded);
    const jsonBytes = isCompressed
      ? await inflateWithLimit(rawBytes, SHARE_DECOMPRESS_LIMIT_BYTES)
      : rawBytes;
    text = new TextDecoder('utf-8', { fatal: true }).decode(jsonBytes);
  } catch (err) {
    if (
      err instanceof Error &&
      /exceeds the maximum size|cannot open compressed/i.test(err.message)
    ) {
      throw err;
    }
    // A link cut short in a message, most often. The decoder's own words would not help.
    throw new Error('This link is incomplete or damaged. Ask for it to be copied again.', {
      cause: err,
    });
  }
  return parseSystemJson(text);
}

/** Author-readiness diagnostics (platform-independent). */
export function authorDiagnostics(system: AgentSystem): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const graph = analyzeGraph(system);
  const hasSharedInput = system.inputs.some((inp) => Boolean(inp.shared));

  for (const step of graph.ordered) {
    const label = step.name.trim() || stepDisplayName(step, graph.numberOf);
    const scope: DiagnosticScope = { kind: 'step', stepId: step.id };

    if (hasDefaultWording(step)) {
      diagnostics.push({
        source: 'author',
        severity: 'warning',
        scope,
        code: PLACEHOLDER_WORDING,
        message: `"${label}" still has the placeholder wording it was added with. Say what it should do, or start from an example.`,
        short: 'Still has placeholder wording',
      });
    }

    if (step.kind !== 'map' && step.inputs.length === 0 && !hasSharedInput) {
      diagnostics.push({
        source: 'author',
        severity: 'warning',
        scope,
        code: 'no-inputs',
        message: `"${label}" receives no inputs — select what this step should see.`,
        short: 'Receives no inputs',
      });
    }

    if (graph.outputStep && step.id !== graph.outputStep.id && !graph.readIds.has(step.id)) {
      diagnostics.push({
        source: 'author',
        severity: 'warning',
        scope,
        code: 'unconsumed-output',
        message: `"${label}" is not read by any later step and does not produce the final output.`,
        short: 'Nothing reads this step’s output yet',
      });
    }

    if (step.kind === 'map') {
      const listRef = resolveMapListInput(system, step);
      const upstream =
        listRef && !listRef.startsWith('$input:') ? graph.stepById.get(listRef) : undefined;
      const fedByListProducer =
        Boolean(listRef?.startsWith('$input:')) ||
        (upstream?.kind === 'single' &&
          (upstream.outputMode === 'split' || upstream.outputMode === 'unusual'));
      if (listRef && !fedByListProducer) {
        diagnostics.push({
          source: 'author',
          severity: 'info',
          scope,
          code: 'unfed-map',
          message: `"${label}" works best after Split into parts, Unusual options, or a list input.`,
          short: 'No upstream list producer',
        });
      }
    }
  }

  return diagnostics;
}

function platformFindingToDiagnostic(finding: PlatformFinding): Diagnostic {
  return {
    source: 'platform',
    severity: finding.severity === 'hard' ? 'error' : finding.severity,
    scope:
      finding.stepId === 'system' ? { kind: 'system' } : { kind: 'step', stepId: finding.stepId },
    platformId: finding.platformId,
    code: finding.code,
    message: finding.message,
    short: finding.short,
  };
}

/**
 * Single unified diagnostics pipeline consumed by `ChecksChip`, `Flow`, `StepInspector`,
 * `RunDialog`, and `ShareModal`.
 */
export function diagnoseSystem(
  system: AgentSystem,
  primaryPlatform: PlatformId,
  alsoPlatforms: PlatformId[] = [],
): DiagnosticsResult {
  const validationErrors = validationDiagnostics(system);
  const author = authorDiagnostics(system);
  const primaryPlatformDiags = assessPlatform(system, primaryPlatform).map(
    platformFindingToDiagnostic,
  );
  const primary = [...validationErrors, ...author, ...primaryPlatformDiags];

  const errors = primary.filter((d) => d.severity === 'error');
  const warnings = primary.filter((d) => d.severity === 'warning');
  const infos = primary.filter((d) => d.severity === 'info');

  const byStep: Record<string, Diagnostic[]> = {};
  const byInput: Record<string, Diagnostic[]> = {};
  for (const d of primary) {
    if (d.scope.kind === 'step') {
      (byStep[d.scope.stepId] ??= []).push(d);
    } else if (d.scope.kind === 'input') {
      (byInput[d.scope.inputId] ??= []).push(d);
    }
  }

  const also: AlsoPlatformDiagnostics[] = alsoPlatforms
    .filter((id) => id !== primaryPlatform)
    .map((platformId) => ({
      platformId,
      diagnostics: assessPlatform(system, platformId).map(platformFindingToDiagnostic),
    }));

  const alsoByStep: Record<string, Diagnostic[]> = {};
  for (const entry of also) {
    for (const d of entry.diagnostics) {
      if (d.severity === 'info' || d.scope.kind !== 'step') continue;
      (alsoByStep[d.scope.stepId] ??= []).push(d);
    }
  }

  return {
    primary,
    errors,
    validationErrors,
    warnings,
    infos,
    byStep,
    byInput,
    also,
    alsoByStep,
    calls: estimateCalls(system),
    primaryPlatform,
  };
}
