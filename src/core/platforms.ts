import {
  isMainSessionStep,
  orderedSteps,
  reaches,
  resolveMapListInput,
  type AgentSystem,
  type Capability,
  type WorkflowStep,
} from './schema.ts';
import { hasDefaultWording } from './components.ts';

export type PlatformId =
  'chatgpt-paid' | 'claude-paid' | 'free-single-chat' | 'claude-code' | 'codex';

export type SupportLevel = 'supported' | 'session-dependent' | 'unsupported';

export interface PlatformProfile {
  id: PlatformId;
  name: string;
  shortName: string;
  supportsSubagents: boolean;
  batchCap: number;
  quotaWarnCalls: number;
  setupNote?: string;
  capabilities: Record<Capability, SupportLevel>;
}

/** The platform assumed until the user says where they will run a workflow. */
export const DEFAULT_PLATFORM: PlatformId = 'chatgpt-paid';

export const PLATFORM_ORDER: PlatformId[] = [
  'chatgpt-paid',
  'claude-paid',
  'free-single-chat',
  'claude-code',
  'codex',
];

export const PLATFORMS: Record<PlatformId, PlatformProfile> = {
  'chatgpt-paid': {
    id: 'chatgpt-paid',
    name: 'ChatGPT (Paid · Subagents)',
    shortName: 'ChatGPT (Paid)',
    supportsSubagents: true,
    batchCap: 4,
    quotaWarnCalls: 12,
    setupNote:
      'Switch the composer from Chat to Work to spawn real isolated subagents (even Work’s default model runs them). Chat mode—even at Extra High—runs a single-chat staged fallback.',
    capabilities: {
      'web-search': 'supported',
      'code-execution': 'supported',
      'image-generation': 'supported',
      'read-files': 'unsupported',
      'run-tests': 'unsupported',
    },
  },
  'claude-paid': {
    id: 'claude-paid',
    name: 'Claude (Paid · Subagents & Workflows)',
    shortName: 'Claude (Paid)',
    supportsSubagents: true,
    batchCap: 6,
    quotaWarnCalls: 16,
    setupNote:
      'On Claude Pro, enable Dynamic Workflows in /config if subagents do not launch automatically.',
    capabilities: {
      'web-search': 'supported',
      'code-execution': 'supported',
      'image-generation': 'unsupported',
      'read-files': 'unsupported',
      'run-tests': 'unsupported',
    },
  },
  'free-single-chat': {
    id: 'free-single-chat',
    name: 'Free / Single chat (Staged fallback)',
    shortName: 'Free / Single chat',
    supportsSubagents: false,
    batchCap: 1,
    quotaWarnCalls: 12,
    capabilities: {
      'web-search': 'session-dependent',
      'code-execution': 'session-dependent',
      'image-generation': 'session-dependent',
      'read-files': 'unsupported',
      'run-tests': 'unsupported',
    },
  },
  'claude-code': {
    id: 'claude-code',
    name: 'Claude Code',
    shortName: 'Claude Code',
    supportsSubagents: true,
    batchCap: 16,
    quotaWarnCalls: 30,
    capabilities: {
      'web-search': 'session-dependent',
      'code-execution': 'supported',
      'image-generation': 'unsupported',
      'read-files': 'supported',
      'run-tests': 'supported',
    },
  },
  codex: {
    id: 'codex',
    name: 'Codex (OpenAI)',
    shortName: 'Codex',
    supportsSubagents: true,
    batchCap: 6,
    quotaWarnCalls: 20,
    capabilities: {
      'web-search': 'session-dependent',
      'code-execution': 'supported',
      'image-generation': 'unsupported',
      'read-files': 'supported',
      'run-tests': 'supported',
    },
  },
};

export const CAPABILITY_LABELS: Record<Capability, string> = {
  'web-search': 'web search',
  'code-execution': 'running Python / code sandbox',
  'image-generation': 'image generation',
  'read-files': 'reading repository files',
  'run-tests': 'running local repository tests',
};

export type FindingSeverity = 'hard' | 'warning' | 'info';

export interface PlatformFinding {
  platformId: PlatformId;
  stepId: string | 'system';
  severity: FindingSeverity;
  code: string;
  message: string;
  /** One plain sentence fragment for a step card, with no step or platform name repeated. */
  short: string;
}

export interface CallEstimate {
  baseCalls: number;
  maxCallsWithRetries: number;
  /** True when a map step maps a list whose item count is unknown before the run. */
  hasVariableItems?: boolean;
  /** True when at least one check step has a retry loop that can add runs. */
  hasRetries?: boolean;
}

function mapKnownCount(
  step: Extract<WorkflowStep, { kind: 'map' }>,
  system?: AgentSystem,
): number | undefined {
  if (!system) return undefined;
  const listRef = resolveMapListInput(system, step);
  if (!listRef || listRef.startsWith('$input:')) return undefined;
  const upstream = system.steps.find((s) => s.id === listRef);
  if (
    upstream?.kind === 'single' &&
    (upstream.outputMode === 'split' || upstream.outputMode === 'unusual')
  ) {
    return upstream.itemCount ?? 5;
  }
  return undefined;
}

export function stepCalls(step: WorkflowStep, system?: AgentSystem): number {
  switch (step.kind) {
    case 'single':
      return 1;
    case 'parallel':
      return step.members;
    case 'map': {
      const cap = step.maxItems ?? 8;
      const known = mapKnownCount(step, system);
      return known !== undefined ? Math.min(cap, known) : Math.min(cap, 3);
    }
    case 'team':
      return step.members * step.rounds + 1;
    case 'choose':
      return 1;
    case 'human':
      return 0;
    case 'check':
      return step.evaluators ?? 1;
  }
}

export function stepMaxCalls(step: WorkflowStep, system?: AgentSystem): number {
  if (step.kind === 'map') {
    const cap = step.maxItems ?? 8;
    const known = mapKnownCount(step, system);
    return known !== undefined ? Math.min(cap, known) : cap;
  }
  return stepCalls(step, system);
}

function stepPeakConcurrency(step: WorkflowStep, system?: AgentSystem): number {
  switch (step.kind) {
    case 'single':
      return isMainSessionStep(step) ? 0 : 1;
    case 'parallel':
      return step.members;
    case 'map':
      return stepMaxCalls(step, system);
    case 'team':
      return step.members;
    case 'choose':
      return 1;
    case 'human':
      return 0;
    case 'check':
      return step.evaluators ?? 1;
  }
}

export function estimateCalls(system: AgentSystem): CallEstimate {
  const ordered = orderedSteps(system);
  const baseCalls = ordered.reduce((sum, step) => sum + stepCalls(step, system), 0);
  const maxBaseCalls = ordered.reduce((sum, step) => sum + stepMaxCalls(step, system), 0);
  let extra = 0;
  for (const step of ordered) {
    if (step.kind === 'check' && step.retry) {
      const targetId = step.retry.targetStepId;
      if (reaches(system, targetId, step.id)) {
        const loopCost = ordered
          .filter((s) => reaches(system, targetId, s.id) && reaches(system, s.id, step.id))
          .reduce((sum, s) => sum + stepMaxCalls(s, system), 0);
        extra += loopCost * step.retry.maxRetries;
      }
    }
  }
  return {
    baseCalls,
    maxCallsWithRetries: maxBaseCalls + extra,
    hasVariableItems: maxBaseCalls > baseCalls,
    hasRetries: extra > 0,
  };
}

export function assessPlatform(system: AgentSystem, platformId: PlatformId): PlatformFinding[] {
  const profile = PLATFORMS[platformId];
  const findings: PlatformFinding[] = [];
  const calls = estimateCalls(system);

  for (const step of system.steps) {
    if (step.kind !== 'human') {
      for (const cap of step.capabilities ?? []) {
        const support = profile.capabilities[cap];
        if (support === 'unsupported') {
          findings.push({
            platformId,
            stepId: step.id,
            severity: 'hard',
            code: `unsupported-${cap}`,
            message: `${profile.shortName} does not support ${CAPABILITY_LABELS[cap]} required by "${step.name}".`,
            short: `Needs ${CAPABILITY_LABELS[cap]}, which ${profile.shortName} can’t do`,
          });
        } else if (support === 'session-dependent') {
          findings.push({
            platformId,
            stepId: step.id,
            severity: 'warning',
            code: `session-dependent-${cap}`,
            message: `"${step.name}" needs ${CAPABILITY_LABELS[cap]}, which depends on your active ${profile.shortName} session.`,
            short: `Needs ${CAPABILITY_LABELS[cap]} turned on in your session`,
          });
        }
      }

      if (
        step.capabilities?.includes('image-generation') &&
        (step.kind === 'parallel' || step.kind === 'map' || step.kind === 'team')
      ) {
        findings.push({
          platformId,
          stepId: step.id,
          severity: 'warning',
          code: 'parallel-image-generation',
          message: `Generating images in parallel inside "${step.name}" can hit throttling or tool-routing bugs. Use a single main-session step instead.`,
          short: 'Parallel image generation may be throttled',
        });
      }
    }

    if (step.kind === 'human') {
      findings.push({
        platformId,
        stepId: step.id,
        severity: 'info',
        code: 'human-checkpoint',
        message: `"${step.name}" pauses the conversation to wait for your reply before continuing.`,
        short: 'Pauses for your reply',
      });
    }

    if (!profile.supportsSubagents) {
      if (step.kind === 'parallel' || step.kind === 'map') {
        findings.push({
          platformId,
          stepId: step.id,
          severity: 'warning',
          code: 'single-chat-degraded',
          message: `On ${profile.shortName}, "${step.name}" runs every pass in one conversation, so workers are not isolated from each other—drafting separate passes before comparing still helps.`,
          short: 'Runs in one chat, so workers are not isolated',
        });
      } else if (step.kind === 'team') {
        findings.push({
          platformId,
          stepId: step.id,
          severity: 'warning',
          code: 'single-chat-degraded',
          message: `On ${profile.shortName}, "${step.name}" simulates team rounds in one conversation without separate threads—structured rounds still surface trade-offs.`,
          short: 'Simulated in one chat without separate threads',
        });
      } else if (step.kind === 'check') {
        findings.push({
          platformId,
          stepId: step.id,
          severity: 'warning',
          code: 'single-chat-degraded',
          message: `On ${profile.shortName}, "${step.name}" runs in the same conversation as the drafter, so the review is not independent—staged checking still catches many errors.`,
          short: 'Runs in the same chat as the drafter (not independent)',
        });
      } else if (step.kind === 'choose') {
        findings.push({
          platformId,
          stepId: step.id,
          severity: 'warning',
          code: 'single-chat-degraded',
          message: `On ${profile.shortName}, the options "${step.name}" drops stay visible to later steps, because everything runs in one chat.`,
          short: 'Dropped options stay visible in one chat',
        });
      }
    } else {
      if (step.kind === 'parallel' && step.members > profile.batchCap) {
        findings.push({
          platformId,
          stepId: step.id,
          severity: 'info',
          code: 'batched-parallelism',
          message: `"${step.name}" uses ${step.members} isolated workers; ${profile.shortName} queues them in batches of ${profile.batchCap} with isolation preserved.`,
          short: `Runs in batches of ${profile.batchCap}`,
        });
      }
      if (step.kind === 'map' && stepMaxCalls(step, system) > profile.batchCap) {
        const maxWorkers = stepMaxCalls(step, system);
        findings.push({
          platformId,
          stepId: step.id,
          severity: 'info',
          code: 'batched-parallelism',
          message: `"${step.name}" can run up to ${maxWorkers} isolated workers; ${profile.shortName} queues them in batches of ${profile.batchCap} with isolation preserved.`,
          short: `Runs in batches of ${profile.batchCap}`,
        });
      }
      if (step.kind === 'team' && step.members > profile.batchCap) {
        findings.push({
          platformId,
          stepId: step.id,
          severity: 'warning',
          code: 'team-exceeds-concurrency',
          message: `"${step.name}" has ${step.members} agents working together over ${step.rounds} rounds (about ${stepCalls(step, system)} agent runs), more than ${profile.shortName} usually runs at once (${profile.batchCap}).`,
          short: `Team of ${step.members} is more than ${profile.shortName} runs at once (${profile.batchCap})`,
        });
      }
    }
  }

  if (profile.supportsSubagents) {
    const ordered = orderedSteps(system);
    const rankOf = new Map<string, number>();
    const byRank = new Map<number, WorkflowStep[]>();
    for (const step of ordered) {
      const parents = step.inputs
        .filter((ref) => !ref.startsWith('$input:'))
        .map((id) => rankOf.get(id) ?? 0);
      const rank = parents.length ? Math.max(...parents) + 1 : 0;
      rankOf.set(step.id, rank);
      const group = byRank.get(rank) ?? [];
      group.push(step);
      byRank.set(rank, group);
    }
    for (const group of byRank.values()) {
      const concurrent = group.filter((s) => stepPeakConcurrency(s, system) > 0);
      if (concurrent.length <= 1) continue;
      const waveConcurrent = concurrent.reduce((sum, s) => sum + stepPeakConcurrency(s, system), 0);
      if (waveConcurrent > profile.batchCap) {
        const nums = concurrent.map((s) => `Step ${ordered.indexOf(s) + 1}`).join(', ');
        findings.push({
          platformId,
          stepId: 'system',
          severity: 'info',
          code: 'batched-parallel-wave',
          message: `Parallel wave (${nums}) can run up to ${waveConcurrent} subagents at once; ${profile.shortName} queues them in batches of ${profile.batchCap} with isolation preserved.`,
          short: `Wave runs in batches of ${profile.batchCap}`,
        });
      }
    }
  }

  if (profile.supportsSubagents && calls.maxCallsWithRetries > profile.quotaWarnCalls) {
    findings.push({
      platformId,
      stepId: 'system',
      severity: 'warning',
      code: 'quota-pressure',
      message: `About ${calls.baseCalls}${calls.maxCallsWithRetries > calls.baseCalls ? `–${calls.maxCallsWithRetries}` : ''} agent runs may hit rate limits on ${profile.shortName}.`,
      short: 'May hit rate limits',
    });
  }

  if (profile.setupNote) {
    findings.push({
      platformId,
      stepId: 'system',
      severity: 'info',
      code: 'setup-note',
      message: profile.setupNote,
      short: 'Setup tip',
    });
  }

  return findings;
}

/** The `code` of the finding for a step that still has the wording it was added with. */
export const PLACEHOLDER_WORDING = 'placeholder-wording';

/**
 * One warning for each step whose wording is still what its component starts with: nobody has
 * said what the step should do, and no recipe was chosen for it.
 */
export function placeholderFindings(
  system: AgentSystem,
  platformId: PlatformId,
): PlatformFinding[] {
  return orderedSteps(system)
    .filter((step) => hasDefaultWording(step))
    .map((step) => ({
      platformId,
      stepId: step.id,
      severity: 'warning' as const,
      code: PLACEHOLDER_WORDING,
      message: `"${step.name}" still has the placeholder wording it was added with. Say what it should do, or start from an example.`,
      short: 'Still has placeholder wording',
    }));
}

/**
 * Everything to tell an author before they run a workflow on one platform: any step still to
 * be written, then what the platform makes of the rest.
 */
export function assessForAuthor(system: AgentSystem, platformId: PlatformId): PlatformFinding[] {
  return [...placeholderFindings(system, platformId), ...assessPlatform(system, platformId)];
}

type GroupedFindings = {
  all: PlatformFinding[];
  byStep: Record<string, PlatformFinding[]>;
  hardCount: number;
  warningCount: number;
};

export function assessPlatforms(system: AgentSystem, platformIds: PlatformId[]): GroupedFindings {
  return groupFindings(platformIds.flatMap((id) => assessPlatform(system, id)));
}

/** Findings with the ones about a step listed under that step, and counts by severity. */
export function groupFindings(all: PlatformFinding[]): GroupedFindings {
  const byStep: Record<string, PlatformFinding[]> = {};
  for (const f of all) {
    if (f.stepId === 'system') continue;
    (byStep[f.stepId] ??= []).push(f);
  }
  return {
    all,
    byStep,
    hardCount: all.filter((f) => f.severity === 'hard').length,
    warningCount: all.filter((f) => f.severity === 'warning').length,
  };
}

export function recommendPlatforms(system: AgentSystem): {
  best: PlatformId[];
  supportsFreeFallback: boolean;
} {
  const paidOrder: PlatformId[] = ['chatgpt-paid', 'claude-paid', 'claude-code', 'codex'];
  const best = paidOrder.filter(
    (id) => !assessPlatform(system, id).some((f) => f.severity === 'hard'),
  );
  const supportsFreeFallback = !assessPlatform(system, 'free-single-chat').some(
    (f) => f.severity === 'hard',
  );
  return { best, supportsFreeFallback };
}
