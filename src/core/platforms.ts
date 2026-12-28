import {
  isMainSessionStep,
  type AgentSystem,
  type Capability,
  type WorkflowStep,
} from './schema.ts';
import { analyzeGraph, resolveMapListInput } from './graph.ts';
import { hasDefaultWording } from './components.ts';

export type PlatformId =
  | 'chatgpt-paid'
  | 'claude-paid'
  | 'free-single-chat'
  | 'claude-code'
  | 'codex'
  | 'm365-cowork'
  | 'm365-chat-tasks'
  | 'm365-chat';

export type SupportLevel = 'supported' | 'session-dependent' | 'unsupported';
export type PromptMode = 'subagent' | 'single-chat' | 'coding-agent';

export interface PlatformProfile {
  id: PlatformId;
  name: string;
  shortName: string;
  promptMode: PromptMode;
  supportsSubagents: SupportLevel;
  /** Use conditional delegation wording even when the host capability is supported. */
  conditionalSubagents?: boolean;
  batchCap?: number;
  quotaWarnCalls?: number;
  /** Target-specific instructions replacing the generic subagent orchestration notes. */
  orchestrationNotes?: (stepCount: number) => string[];
  /** Fallback instructions appended to the generic subagent orchestration notes. */
  fallbackNote?: string;
  /** Final-response style for targets without a staged shared-context fallback. */
  closingStyle?: 'complete-subagent' | 'complete-delegated';
  /** A tip listed with the platform's checks and, after copying, among the next steps. */
  setupNote?: string;
  /**
   * Something to do in the chat app before the prompt is sent. The Run dialog shows `before`
   * above its copy button and `step` in the list of next steps.
   */
  setupStep?: { before: string; step: string };
  capabilities: Record<Capability, SupportLevel>;
}

const CHATGPT_WORK_MODE = {
  before: 'In ChatGPT, Work mode gives best results',
  step: 'Switch from Chat to Work mode.',
};

/** The platform assumed until the user says where they will run a workflow. */
export const DEFAULT_PLATFORM: PlatformId = 'chatgpt-paid';

export const PLATFORM_ORDER: PlatformId[] = [
  'chatgpt-paid',
  'claude-paid',
  'free-single-chat',
  'claude-code',
  'codex',
  'm365-cowork',
  'm365-chat-tasks',
  'm365-chat',
];

export const PLATFORMS: Record<PlatformId, PlatformProfile> = {
  'chatgpt-paid': {
    id: 'chatgpt-paid',
    name: 'ChatGPT (Paid · Subagents)',
    shortName: 'ChatGPT (Paid)',
    promptMode: 'subagent',
    supportsSubagents: 'supported',
    batchCap: 4,
    quotaWarnCalls: 12,
    fallbackNote:
      '- *ChatGPT note:* Use **Work** mode to spawn real isolated subagents. In **Chat** mode (or whenever subagents are unavailable), fall back to running stages sequentially under `### Stage N · <Artifact Name>` headings and state in a one-line note at the top of your reply that all stages ran in one shared chat context.',
    setupNote: `${CHATGPT_WORK_MODE.before}. Chat mode runs every step in one chat, with no separate agents.`,
    setupStep: CHATGPT_WORK_MODE,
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
    promptMode: 'subagent',
    supportsSubagents: 'supported',
    batchCap: 6,
    quotaWarnCalls: 16,
    fallbackNote:
      '- *Claude Pro note:* If Dynamic Workflows are not enabled in `/config` (or subagents are unavailable in this session), fall back to running stages sequentially under `### Stage N · <Artifact Name>` headings and state at the top of your reply that all stages ran in one shared chat context.',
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
    promptMode: 'single-chat',
    supportsSubagents: 'unsupported',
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
    promptMode: 'coding-agent',
    supportsSubagents: 'supported',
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
    promptMode: 'coding-agent',
    supportsSubagents: 'supported',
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
  'm365-cowork': {
    id: 'm365-cowork',
    name: 'Microsoft Copilot Cowork',
    shortName: 'Microsoft Copilot Cowork',
    promptMode: 'subagent',
    supportsSubagents: 'supported',
    conditionalSubagents: true,
    closingStyle: 'complete-delegated',
    orchestrationNotes: (stepCount) => [
      `- Orchestrate this ${stepCount}-step workflow in **Microsoft Copilot Cowork** as a delegated task plan.`,
      '- Use subagents when available in this session. Create plan checkpoints before delegated work and after each step. Pause for user approval at each checkpoint and before sensitive actions, and resume only after approval. Map every human step to a plan checkpoint that pauses for user approval.',
      '- When delegating to a subagent, give it only its listed allowed inputs verbatim. Never pass unselected options, raw brainstorming history, or coordinator commentary across step boundaries.',
      '- If subagents are unavailable, run the stages sequentially under `### Stage N · <Artifact Name>` headings in one shared chat context, honoring each stage’s listed inputs.',
      '- **Mandatory honesty disclosure:** If the staged fallback is used, begin your final reply with a one-line disclosure that all stages ran sequentially in one shared chat context (no isolated subagents).',
    ],
    setupNote:
      'Requires Microsoft 365 Copilot Premium and usage-based billing with a spending policy that includes Cowork. Select Cowork in Microsoft Copilot; Auto subagents are a Frontier capability.',
    setupStep: {
      before:
        'Microsoft Copilot Cowork requires Microsoft 365 Copilot Premium and usage-based billing',
      step: 'Select Cowork in Microsoft Copilot. Confirm your spending policy includes Cowork and Frontier access where required.',
    },
    capabilities: {
      'web-search': 'supported',
      'code-execution': 'session-dependent',
      'image-generation': 'session-dependent',
      'read-files': 'unsupported',
      'run-tests': 'unsupported',
    },
  },
  'm365-chat-tasks': {
    id: 'm365-chat-tasks',
    name: 'Microsoft Copilot Chat (Tasks)',
    shortName: 'Microsoft Copilot Chat (Tasks)',
    promptMode: 'subagent',
    supportsSubagents: 'session-dependent',
    conditionalSubagents: true,
    orchestrationNotes: (stepCount) => [
      `- Orchestrate this ${stepCount}-step workflow in **Microsoft Copilot Chat (Tasks)** using **Auto task coordination**.`,
      '- Use subagents when available in this session: delegate each step to a fresh subagent receiving only its listed allowed inputs verbatim.',
      '- Never pass unselected options, raw brainstorming history, or coordinator commentary across step boundaries.',
      '- If subagents are unavailable, use the staged fallback: run stages sequentially under `### Stage N · <Artifact Name>` headings in one shared chat context, honoring each stage’s listed inputs.',
      '- **Mandatory honesty disclosure:** If the staged fallback is used, begin your final reply with a one-line disclosure that all stages ran sequentially in one shared chat context (no isolated subagents).',
    ],
    setupNote:
      'Requires a Microsoft Copilot license and Frontier enrollment for Auto task coordination. In Microsoft Copilot, select Chat and Auto.',
    setupStep: {
      before:
        'Microsoft Copilot Chat (Tasks) requires a Microsoft Copilot license and Frontier enrollment',
      step: 'In Microsoft Copilot, select Chat and Auto.',
    },
    capabilities: {
      'web-search': 'supported',
      'code-execution': 'session-dependent',
      'image-generation': 'session-dependent',
      'read-files': 'unsupported',
      'run-tests': 'unsupported',
    },
  },
  'm365-chat': {
    id: 'm365-chat',
    name: 'Paid Microsoft Copilot Chat',
    shortName: 'Paid Microsoft Copilot Chat',
    promptMode: 'subagent',
    supportsSubagents: 'session-dependent',
    conditionalSubagents: true,
    orchestrationNotes: (stepCount) => [
      `- Orchestrate this ${stepCount}-step workflow in **Paid Microsoft Copilot Chat** using fresh subagents when available, so each step sees only its listed allowed inputs verbatim.`,
      '- Never pass unselected options, raw brainstorming history, or coordinator commentary across step boundaries.',
      '- If subagents are unavailable, use the staged fallback: run stages sequentially under `### Stage N · <Artifact Name>` headings in one shared chat context, honoring each stage’s listed inputs.',
      '- **Mandatory honesty disclosure:** If the staged fallback is used, begin your final reply with a one-line disclosure that all stages ran sequentially in one shared chat context (no isolated subagents).',
    ],
    setupNote:
      'Paid Microsoft Copilot Chat. Subagent availability depends on the session; the prompt includes a staged shared-context fallback.',
    capabilities: {
      'web-search': 'supported',
      'code-execution': 'session-dependent',
      'image-generation': 'session-dependent',
      'read-files': 'unsupported',
      'run-tests': 'unsupported',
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
  const graph = analyzeGraph(system);
  const baseCalls = graph.ordered.reduce((sum, step) => sum + stepCalls(step, system), 0);
  const maxBaseCalls = graph.ordered.reduce((sum, step) => sum + stepMaxCalls(step, system), 0);
  let extra = 0;
  for (const step of graph.ordered) {
    if (step.kind === 'check' && step.retry) {
      const subgraph = graph.retrySubgraph(step.id);
      if (subgraph.length > 0) {
        const loopCost = subgraph.reduce((sum, s) => sum + stepMaxCalls(s, system), 0);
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
  const graph = analyzeGraph(system);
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

    if (profile.supportsSubagents === 'session-dependent') {
      if (
        step.kind === 'parallel' ||
        step.kind === 'map' ||
        step.kind === 'team' ||
        step.kind === 'check' ||
        step.kind === 'choose'
      ) {
        findings.push({
          platformId,
          stepId: step.id,
          severity: 'warning',
          code: 'session-dependent-subagents',
          message: `"${step.name}" uses subagents only when they are available in your active ${profile.shortName} session; otherwise follow the prompt’s staged shared-context fallback.`,
          short: 'Subagents depend on your session; staged fallback may be needed',
        });
      }
    }

    if (profile.supportsSubagents === 'unsupported') {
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
      if (
        profile.batchCap !== undefined &&
        step.kind === 'parallel' &&
        step.members > profile.batchCap
      ) {
        findings.push({
          platformId,
          stepId: step.id,
          severity: 'info',
          code: 'batched-parallelism',
          message: `"${step.name}" uses ${step.members} isolated workers; ${profile.shortName} queues them in batches of ${profile.batchCap} with isolation preserved.`,
          short: `Runs in batches of ${profile.batchCap}`,
        });
      }
      if (
        profile.batchCap !== undefined &&
        step.kind === 'map' &&
        stepMaxCalls(step, system) > profile.batchCap
      ) {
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
      if (
        profile.batchCap !== undefined &&
        step.kind === 'team' &&
        step.members > profile.batchCap
      ) {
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

  if (profile.supportsSubagents !== 'unsupported' && profile.batchCap !== undefined) {
    for (const wave of graph.waves) {
      const concurrent = wave.filter((s) => stepPeakConcurrency(s, system) > 0);
      if (concurrent.length <= 1) continue;
      const waveConcurrent = concurrent.reduce((sum, s) => sum + stepPeakConcurrency(s, system), 0);
      if (waveConcurrent > profile.batchCap) {
        const nums = concurrent.map((s) => `Step ${graph.numberOf[s.id]}`).join(', ');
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

  if (
    profile.supportsSubagents !== 'unsupported' &&
    profile.quotaWarnCalls !== undefined &&
    calls.maxCallsWithRetries > profile.quotaWarnCalls
  ) {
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
 * One warning for each step whose instruction body is still what its component starts with:
 * nobody has said what the step should do, and no recipe was chosen for it.
 */
export function placeholderFindings(
  system: AgentSystem,
  platformId: PlatformId,
): PlatformFinding[] {
  return analyzeGraph(system)
    .ordered.filter((step) => hasDefaultWording(step))
    .map((step) => ({
      platformId,
      stepId: step.id,
      severity: 'warning' as const,
      code: PLACEHOLDER_WORDING,
      message: `"${step.name}" still has its default instructions. Replace them with what this step should do, or start from an example.`,
      short: 'Needs configuration',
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
  const paidOrder: PlatformId[] = [
    'm365-cowork',
    'm365-chat-tasks',
    'chatgpt-paid',
    'claude-paid',
    'claude-code',
    'codex',
  ];
  const best = paidOrder.filter(
    (id) => !assessPlatform(system, id).some((f) => f.severity === 'hard'),
  );
  const supportsFreeFallback = !assessPlatform(system, 'free-single-chat').some(
    (f) => f.severity === 'hard',
  );
  return { best, supportsFreeFallback };
}
