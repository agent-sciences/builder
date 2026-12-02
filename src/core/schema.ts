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
    source: z.enum(['text', 'attachment', 'text-or-attachment']).optional(),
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

const exampleImageSchema = z
  .object({
    alt: z.string().min(1).max(400),
    webp: z
      .string()
      .min(16)
      .max(400_000)
      .refine((data) => {
        if (data.length % 4 !== 0 || !/^UklGR[A-Za-z0-9+/]+={0,2}$/.test(data)) return false;
        const header = atob(data.slice(0, 16));
        return header.startsWith('RIFF') && header.slice(8, 12) === 'WEBP';
      }, 'Expected a base64-encoded WebP image.'),
  })
  .strict();
export type ExampleImage = z.infer<typeof exampleImageSchema>;

const singlePromptSchema = z
  .object({
    output: textSchema,
    image: exampleImageSchema.optional(),
    prompt: textSchema.optional(),
    model: z.string().max(120).optional(),
    excerpt: z.boolean().optional(),
  })
  .strict();
export type SinglePromptExample = z.infer<typeof singlePromptSchema>;

export const exampleRunSchema = z
  .object({
    inputs: z.record(idSchema, textSchema).optional(),
    stepOutputs: z.record(idSchema, textSchema).optional(),
    output: textSchema.optional(),
    image: exampleImageSchema.optional(),
    singlePrompt: singlePromptSchema.optional(),
    note: z.string().max(400).optional(),
    revision: z.string().max(80).optional(),
    model: z.string().max(120).optional(),
    mode: z.string().max(120).optional(),
    stats: z.string().max(120).optional(),
  })
  .strict();
export type ExampleRun = z.infer<typeof exampleRunSchema>;

export function matchedComparison(example?: ExampleRun) {
  const direct = example?.singlePrompt;
  const model = example?.model?.trim();
  if (
    !example?.output?.trim() ||
    !direct?.output.trim() ||
    !model ||
    model !== direct.model?.trim()
  )
    return undefined;
  return {
    model,
    workflowOutput: example.output,
    workflowImage: example.image,
    direct,
  };
}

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
  const singlePrompt = example.singlePrompt?.output.trim() ? example.singlePrompt : undefined;
  if (!hasInputs && !hasSteps && !hasOutput && !hasNote && !singlePrompt) return undefined;
  const hasRevision = Boolean(example.revision && example.revision.length > 0);
  const hasModel = Boolean(example.model && example.model.length > 0);
  const hasMode = Boolean(example.mode && example.mode.length > 0);
  const hasStats = Boolean(example.stats && example.stats.length > 0);
  return {
    ...(hasInputs ? { inputs } : {}),
    ...(hasSteps ? { stepOutputs } : {}),
    ...(hasOutput ? { output: example.output } : {}),
    ...(hasOutput && example.image ? { image: example.image } : {}),
    ...(singlePrompt ? { singlePrompt } : {}),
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

/** Maximum decompressed byte length accepted from a `#z=` direct share link (DoS guard). */
export const SHARE_DECOMPRESS_LIMIT_BYTES = 256 * 1024;
/** Maximum encoded fragment length accepted by `encodeShareFragment` / `decodeShareFragment`. */
export const SHARE_FRAGMENT_MAX_CHARS = 52_000;

export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

export function base64UrlToBytes(encoded: string): Uint8Array {
  const padded = encoded.replaceAll('-', '+').replaceAll('_', '/');
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function isShareHash(hash: string): boolean {
  return hash.startsWith('#z=') || hash.startsWith('#s=');
}

/**
 * Encodes a workflow into a compact, chat-safe `#z=` Studio edit link using native
 * `CompressionStream('deflate-raw')`. Omits `exampleRun` and `layout` by default so links stay
 * ~1.1–1.8 KB for typical workflows with zero external dependencies.
 */
export async function encodeShareFragment(system: AgentSystem, baseUrl: string): Promise<string> {
  const { exampleRun: _exampleRun, layout: _layout, ...shareable } = system;
  const rawBytes = new TextEncoder().encode(JSON.stringify(shareable));
  if (rawBytes.length > SHARE_DECOMPRESS_LIMIT_BYTES) {
    throw new Error('This workflow is too large for a direct link. Share it via GitHub instead.');
  }

  let hash: string;
  if (typeof CompressionStream !== 'undefined') {
    const stream = new Blob([rawBytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
    const compressed = new Uint8Array(await new Response(stream).arrayBuffer());
    const encoded = bytesToBase64Url(compressed);
    if (encoded.length > SHARE_FRAGMENT_MAX_CHARS) {
      throw new Error('This workflow is too large for a direct link. Share it via GitHub instead.');
    }
    hash = `z=${encoded}`;
  } else {
    if (rawBytes.length > 36_000) {
      throw new Error('This workflow is too large for a direct link. Share it via GitHub instead.');
    }
    hash = `s=${bytesToBase64Url(rawBytes)}`;
  }

  const url = new URL(baseUrl);
  url.search = '';
  url.hash = hash;
  return url.href;
}
