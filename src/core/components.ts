import { isMainSessionStep, type AgentSystem, type StepKind, type WorkflowStep } from './schema.ts';

export const COMPONENT_ROLES = ['explore', 'develop', 'converge', 'verify'] as const;
export type ComponentRole = (typeof COMPONENT_ROLES)[number];

/**
 * The four groups, as headings in the rail and the step menus. Each says what it acts on, since
 * the bare verbs ("Explore", "Develop") did not tell a first-time reader what the group holds.
 */
export const COMPONENT_ROLE_LABELS: Record<ComponentRole, string> = {
  explore: 'Explore options',
  develop: 'Develop the work',
  converge: 'Converge on one',
  verify: 'Verify the result',
};

export interface RoleColorTokens {
  /** Accent stripe, topology icon, and active border ink. */
  ink: string;
  /** High-contrast label text on `bg` (>= 5.5:1 WCAG AA+). */
  text: string;
  /** Soft category surface wash (~6-7% tint). */
  bg: string;
  /** Subtle category hairline border. */
  border: string;
}

/**
 * Studio's editorial mineral/botanical palette for the 4 organizational categories, keeping
 * `--rust` (#A7452B) strictly reserved for errors/blockers and Verify amber aligned with
 * dashed retry connectors.
 */
export const COMPONENT_ROLE_COLORS: Record<ComponentRole, RoleColorTokens> = {
  explore: { ink: '#1E5378', text: '#1B496B', bg: '#EAF2F7', border: '#C3D6E4' },
  develop: { ink: '#004D2A', text: '#004D2A', bg: '#EBF3EE', border: '#BDD3C6' },
  converge: { ink: '#62427A', text: '#583B6E', bg: '#F2EDF7', border: '#D4C7DF' },
  verify: { ink: '#A65D00', text: '#8A4C00', bg: '#FBF0E2', border: '#E5C7A0' },
};

export type ComponentIconKind =
  | 'single'
  | 'unusual'
  | 'parallel'
  | 'angles'
  | 'split-map'
  | 'synthesize'
  | 'team'
  | 'debate'
  | 'choose'
  | 'human'
  | 'check'
  | 'counterfactual';

export type ComponentId =
  | 'unusual-options'
  | 'work-apart'
  | 'work-alone'
  | 'split-into-parts'
  | 'work-each-apart'
  | 'work-together'
  | 'choose'
  | 'combine'
  | 'ask-me'
  | 'outside-check'
  | 'counterexample-check';

export type RailItemId = ComponentId | 'split-and-map';

export type InspectorTrait =
  | 'task'
  | 'taskAdvanced'
  | 'itemCount'
  | 'splitCap'
  | 'members'
  | 'rounds'
  | 'roles'
  | 'listInput'
  | 'maxItems'
  | 'chooseHint'
  | 'combineHint'
  | 'keepCount'
  | 'criterion'
  | 'retry'
  | 'evaluators'
  | 'inputs'
  | 'capabilities';

export type ComponentEvidenceStatus = 'supported' | 'mixed' | 'adverse' | 'untested';

export interface ComponentEvidence {
  status: ComponentEvidenceStatus;
  summary?: string;
  guideSlug?: string;
}

export interface ComponentRecipe {
  id: string;
  label: string;
  apply: (step: WorkflowStep, system?: AgentSystem) => WorkflowStep;
}

export type MetaSurface = 'card' | 'svg';

export interface StepActorMeta {
  actorKind: 'agent' | 'human';
  actorCount: string;
  actorTitle: string;
}

export interface StepPatternMeta extends StepActorMeta {
  config: string;
}

export interface ComponentDef {
  id: ComponentId;
  role: ComponentRole;
  name: string;
  principle: string;
  /** Optional override when a `check` step has a configured retry loop. */
  principleWithRetry?: string;
  /** Whether a verifier looping back here requests new directions (`explore`) or revisions (`revise`). */
  retryBehavior?: 'explore' | 'revise';
  /** Compact operational second line for rail / menu rows (<= 27 chars). */
  railHelp: string;
  /** Plain-English Inspector description. */
  shortHelp: string;
  /** Tooltip guidance shown on hover or keyboard focus. */
  useWhen: string;
  kind: StepKind;
  icon: ComponentIconKind;
  taskLabel: string;
  criterionLabel?: string;
  traits: readonly InspectorTrait[];
  menuOnly?: boolean;
  /** Phase D hook for empirical transfer-ledger evidence (omitted in v3.0 UI until scholar review). */
  evidence?: ComponentEvidence;
  /** Canonical actor badge metadata (icon kind, count, accessible title) for split Pattern cards. */
  actorMeta: (step: WorkflowStep) => StepActorMeta;
  /** Canonical operational badge formatter for SVG exports (<= 31 chars) and compact card metadata. */
  formatMeta: (step: WorkflowStep, surface: MetaSurface) => string;
  create: (id: string, inputs: string[]) => WorkflowStep;
  recipes: ComponentRecipe[];
}

export interface RailItem {
  id: RailItemId;
  role: ComponentRole;
  name: string;
  railHelp: string;
  useWhen: string;
  kind: StepKind;
  icon: ComponentIconKind;
  /** Two-step macro inserted atomically by `insertComponent()`. */
  motif?: 'split-and-map';
  componentId?: ComponentId;
  menuOnly?: boolean;
}

const SINGLE_FRESH_AGENT: StepActorMeta = {
  actorKind: 'agent',
  actorCount: '1',
  actorTitle: '1 fresh agent',
};

const checkActorMeta = (step: WorkflowStep): StepActorMeta => {
  const n = step.kind === 'check' ? (step.evaluators ?? 1) : 1;
  return {
    actorKind: 'agent',
    actorCount: String(n),
    actorTitle: `${n} uninvolved ${n === 1 ? 'reviewer' : 'reviewers'}`,
  };
};

export const COMPONENT_REGISTRY: Record<ComponentId, ComponentDef> = {
  'unusual-options': {
    id: 'unusual-options',
    role: 'explore',
    name: 'Sample diverse ideas',
    principle: 'Escape mode collapse',
    retryBehavior: 'explore',
    railHelp: '1 agent · 5 uncommon ideas',
    shortHelp: 'One fresh agent generates uncommon options via tail sampling',
    useWhen:
      'Use to stretch past default clichés and generate varied candidates before committing.',
    kind: 'single',
    icon: 'unusual',
    taskLabel: 'What kinds of unusual options should this agent generate?',
    traits: ['task', 'itemCount', 'inputs', 'capabilities'],
    actorMeta: () => SINGLE_FRESH_AGENT,
    formatMeta: (step, surface) => {
      const count = step.kind === 'single' ? (step.itemCount ?? 5) : 5;
      return surface === 'svg' ? `${count} unusual options · 1 call` : `${count} options`;
    },
    create: (id, inputs) => ({
      id,
      kind: 'single',
      name: 'Sample diverse ideas',
      outputMode: 'unusual',
      itemCount: 5,
      task: 'Invent distinct, non-cliché options that differ in structure, mechanism, and core trade-off.',
      inputs,
      outputLabel: 'Options',
    }),
    recipes: [
      {
        id: 'story-premises',
        label: 'Story premises',
        apply: (s) =>
          s.kind === 'single'
            ? {
                ...s,
                name: 'Generate premises',
                outputMode: 'unusual',
                itemCount: 5,
                splitCap: undefined,
                task: 'Invent distinct story premises with varied conflicts and a consequential choice for a character. Write two sentences per premise.',
                outputLabel: 'Premises',
              }
            : s,
      },
      {
        id: 'alt-designs',
        label: 'Alternative designs',
        apply: (s) =>
          s.kind === 'single'
            ? {
                ...s,
                name: 'Explore design options',
                outputMode: 'unusual',
                itemCount: 5,
                splitCap: undefined,
                task: 'Propose genuinely different solution designs that make opposite trade-offs, avoiding the standard first-thought template.',
                outputLabel: 'Design options',
              }
            : s,
      },
    ],
  },

  'work-apart': {
    id: 'work-apart',
    role: 'explore',
    name: 'Work apart',
    principle: 'Prevent groupthink',
    retryBehavior: 'explore',
    railHelp: '3 isolated · optional roles',
    shortHelp: 'Several agents work independently without seeing peer drafts',
    useWhen:
      'Use to prevent groupthink or review from specialist angles without workers anchoring on each other.',
    kind: 'parallel',
    icon: 'parallel',
    taskLabel: 'What should each isolated agent do?',
    traits: ['task', 'members', 'roles', 'inputs', 'capabilities'],
    actorMeta: (step) => {
      const members = step.kind === 'parallel' ? step.members : 3;
      return {
        actorKind: 'agent',
        actorCount: String(members),
        actorTitle: `${members} isolated agents`,
      };
    },
    formatMeta: (step, surface) => {
      if (step.kind !== 'parallel') return 'isolated';
      if (surface === 'svg') {
        return step.roles?.length
          ? `${step.members} angles · isolated`
          : `${step.members} isolated · no peer drafts`;
      }
      return step.roles?.length ? `${step.roles.length} angles · isolated` : 'isolated';
    },
    create: (id, inputs) => ({
      id,
      kind: 'parallel',
      name: 'Work apart',
      members: 3,
      task: 'Develop an independent take on the task without seeing other workers’ drafts.',
      inputs,
      outputLabel: 'Independent takes',
    }),
    recipes: [
      {
        id: 'angles',
        label: 'Specialist angles',
        apply: (s) =>
          s.kind === 'parallel'
            ? {
                ...s,
                name: 'Review from angles',
                members: 3,
                task: 'Review the input strictly from your assigned angle, citing concrete details.',
                roles: [
                  'What already works, with specific examples.',
                  'Risks, gaps, and edge cases that could fail.',
                  'Open questions and disagreements worth preserving.',
                ],
                outputLabel: 'Angle reports',
              }
            : s,
      },
      {
        id: 'competing',
        label: 'Competing approaches',
        apply: (s) =>
          s.kind === 'parallel'
            ? {
                ...s,
                name: 'Explore approaches',
                members: 3,
                roles: undefined,
                task: 'Propose an independent approach, challenge one of your own assumptions, and note an alternative to test.',
                outputLabel: 'Approaches',
              }
            : s,
      },
    ],
  },

  'work-alone': {
    id: 'work-alone',
    role: 'develop',
    name: 'Work alone',
    principle: 'Clear scope',
    retryBehavior: 'revise',
    railHelp: '1 fresh agent · draft/edit',
    shortHelp: 'One fresh agent drafts, edits, polishes, or renders media',
    useWhen: 'Use for single-track drafting, editing, polishing, or generating an image.',
    kind: 'single',
    icon: 'single',
    taskLabel: 'What should this agent do?',
    traits: ['task', 'inputs', 'capabilities'],
    actorMeta: (step) =>
      isMainSessionStep(step)
        ? { actorKind: 'agent', actorCount: '1', actorTitle: '1 agent in main session' }
        : SINGLE_FRESH_AGENT,
    formatMeta: (step, surface) => {
      if (isMainSessionStep(step)) {
        if (surface === 'svg') {
          return step.kind === 'single' && step.capabilities?.includes('image-generation')
            ? '1 agent · main session · image'
            : '1 agent · main session';
        }
        return 'main session';
      }
      return surface === 'svg' ? '1 agent · fresh context' : 'fresh context';
    },
    create: (id, inputs) => ({
      id,
      kind: 'single',
      name: 'Work alone',
      outputMode: 'single',
      task: 'Complete this stage using only the supplied inputs and produce a crisp result.',
      inputs,
      outputLabel: 'Draft',
    }),
    recipes: [
      {
        id: 'draft',
        label: 'Draft from brief',
        apply: (s) =>
          s.kind === 'single'
            ? {
                ...s,
                name: 'Write draft',
                outputMode: 'single',
                itemCount: undefined,
                splitCap: undefined,
                task: 'Write a clear, complete draft directly from the supplied brief, preserving its core direction.',
                outputLabel: 'Draft',
              }
            : s,
      },
      {
        id: 'edit',
        label: 'Polish & tighten',
        apply: (s) =>
          s.kind === 'single'
            ? {
                ...s,
                name: 'Edit & polish',
                outputMode: 'single',
                itemCount: undefined,
                splitCap: undefined,
                task: 'Edit for clarity, continuity, and conciseness without losing key decisions or evidence.',
                outputLabel: 'Polished output',
              }
            : s,
      },
      {
        id: 'image',
        label: 'Generate image',
        apply: (s) =>
          s.kind === 'single'
            ? {
                ...s,
                name: 'Generate image',
                outputMode: 'single',
                itemCount: undefined,
                splitCap: undefined,
                task: 'Generate the final image directly from the checked brief using image generation, then summarize the direction in 2 sentences.',
                capabilities: ['image-generation'],
                executionContext: 'main-session',
                outputLabel: 'Final image',
              }
            : s,
      },
    ],
  },

  'split-into-parts': {
    id: 'split-into-parts',
    role: 'develop',
    name: 'Split into parts',
    principle: 'Task decomposition',
    retryBehavior: 'revise',
    railHelp: 'Break work into parts',
    shortHelp: 'One fresh agent divides the work into self-contained indexed parts',
    useWhen: 'Use before Work each apart to break an input into clean, non-overlapping pieces.',
    kind: 'single',
    icon: 'split-map',
    taskLabel: 'How should the work be divided into parts?',
    traits: ['task', 'itemCount', 'splitCap', 'inputs', 'capabilities'],
    menuOnly: true,
    actorMeta: () => SINGLE_FRESH_AGENT,
    formatMeta: (step, surface) => {
      const count = step.kind === 'single' ? (step.itemCount ?? 5) : 5;
      const exact = step.kind === 'single' && step.splitCap === false;
      if (surface === 'svg') {
        return exact ? `Splits into ${count} · 1 call` : `Splits into up to ${count} · 1 call`;
      }
      return exact ? `${count} parts` : `up to ${count} parts`;
    },
    create: (id, inputs) => ({
      id,
      kind: 'single',
      name: 'Split into parts',
      outputMode: 'split',
      itemCount: 4,
      task: 'Break the input into non-overlapping, self-contained parts that isolated downstream workers can handle independently.',
      inputs,
      outputLabel: 'Parts',
    }),
    recipes: [
      {
        id: 'subtasks',
        label: 'Split into subtasks',
        apply: (s) =>
          s.kind === 'single'
            ? {
                ...s,
                name: 'Split into subtasks',
                outputMode: 'split',
                itemCount: 4,
                splitCap: undefined,
                task: 'Decompose the request into self-contained subtasks with clear scope so each isolated worker can complete its piece without coordination.',
                outputLabel: 'Subtasks',
              }
            : s,
      },
      {
        id: 'sections',
        label: 'Split by section or item',
        apply: (s) =>
          s.kind === 'single'
            ? {
                ...s,
                name: 'Split into sections',
                outputMode: 'split',
                itemCount: 6,
                splitCap: undefined,
                task: 'Partition the source document into self-contained sections or claims so each item can be analyzed independently.',
                outputLabel: 'Sections',
              }
            : s,
      },
    ],
  },

  'work-each-apart': {
    id: 'work-each-apart',
    role: 'develop',
    name: 'Work each apart',
    principle: 'Per-item isolation',
    retryBehavior: 'revise',
    railHelp: '1 isolated agent per part',
    shortHelp: 'One isolated agent handles each upstream item without seeing other items',
    useWhen: 'Use after Split into parts or a list input to assign one isolated agent per item.',
    kind: 'map',
    icon: 'split-map',
    taskLabel: 'What should each agent do with its assigned item?',
    traits: ['task', 'listInput', 'maxItems', 'inputs', 'capabilities'],
    menuOnly: true,
    actorMeta: (step) => ({
      actorKind: 'agent',
      actorCount: '1/item',
      actorTitle: `1 isolated agent per item (up to ${step.kind === 'map' ? (step.maxItems ?? 8) : 8})`,
    }),
    formatMeta: (step, surface) => {
      if (surface === 'svg') return '1 per item · isolated';
      const cap = step.kind === 'map' ? (step.maxItems ?? 8) : 8;
      return `≤ ${cap} · isolated`;
    },
    create: (id, inputs) => ({
      id,
      kind: 'map',
      name: 'Work each apart',
      maxItems: 8,
      task: 'Work exclusively on your individually assigned item without seeing other items or peer drafts.',
      inputs,
      outputLabel: 'Item outputs',
    }),
    recipes: [
      {
        id: 'review-each',
        label: 'Review each item independently',
        apply: (s) =>
          s.kind === 'map'
            ? {
                ...s,
                name: 'Review each item',
                maxItems: 8,
                task: 'Inspect your assigned item thoroughly on its own merits, citing exact details and flagging any risks or open questions.',
                outputLabel: 'Item reviews',
              }
            : s,
      },
      {
        id: 'draft-each',
        label: 'Draft each section independently',
        apply: (s) =>
          s.kind === 'map'
            ? {
                ...s,
                name: 'Draft each section',
                maxItems: 8,
                task: 'Write a complete, self-contained draft for your assigned section using only your item and the shared workflow context.',
                outputLabel: 'Section drafts',
              }
            : s,
      },
    ],
  },

  'work-together': {
    id: 'work-together',
    role: 'develop',
    name: 'Work together',
    principle: 'Convergent team refinement',
    retryBehavior: 'revise',
    railHelp: 'Draft apart · peer rounds',
    shortHelp: 'A team drafts blind in Round 1, then critiques and refines across rounds',
    useWhen:
      'Use when agents should form independent Round 1 takes, then critique, debate, or prove one shared solution together.',
    kind: 'team',
    icon: 'team',
    taskLabel: 'What should the team develop together?',
    traits: ['task', 'members', 'rounds', 'roles', 'inputs', 'capabilities'],
    actorMeta: (step) => {
      const members = step.kind === 'team' ? step.members : 3;
      const rounds = step.kind === 'team' ? step.rounds : 2;
      return {
        actorKind: 'agent',
        actorCount: String(members),
        actorTitle: `${members} teammates across ${rounds} rounds`,
      };
    },
    formatMeta: (step, surface) => {
      if (step.kind !== 'team') return 'blind R1 → R2';
      if (surface === 'svg') {
        return step.roles?.length
          ? `${step.members} roles · blind R1 → R${step.rounds}`
          : `${step.members} agents · blind R1 → R${step.rounds}`;
      }
      return step.roles?.length
        ? `${step.roles.length} roles · blind R1 → R${step.rounds}`
        : `blind R1 → R${step.rounds}`;
    },
    create: (id, inputs) => ({
      id,
      kind: 'team',
      name: 'Work together',
      members: 3,
      rounds: 2,
      task: 'Work together across rounds to refine and stress-test a shared solution, keeping unresolved objections visible.',
      inputs,
      outputLabel: 'Team result',
    }),
    recipes: [
      {
        id: 'refine',
        label: 'Refine together',
        apply: (s) =>
          s.kind === 'team'
            ? {
                ...s,
                name: 'Refine together',
                members: 3,
                rounds: 2,
                roles: undefined,
                task: 'Build on and critique each other’s drafts across rounds, then synthesize a cohesive plan preserving real trade-offs.',
                outputLabel: 'Refined plan',
              }
            : s,
      },
      {
        id: 'advocate-critic',
        label: 'Advocate vs. critic',
        apply: (s) =>
          s.kind === 'team'
            ? {
                ...s,
                name: 'Advocate vs. critic',
                members: 2,
                rounds: 2,
                roles: [
                  'Advocate: build the strongest case for the proposed direction and address objections concretely.',
                  'Critic: stress-test assumptions, surface failure modes, and demand falsifiable evidence.',
                ],
                task: 'Debate the proposal across rounds and converge on a stress-tested recommendation with remaining risks made explicit.',
                outputLabel: 'Debate synthesis',
              }
            : s,
      },
      {
        id: 'prove',
        label: 'Proof / deep analysis',
        apply: (s) =>
          s.kind === 'team'
            ? {
                ...s,
                name: 'Develop proof',
                members: 4,
                rounds: 2,
                roles: [
                  'Construct the main argument clearly from start to finish.',
                  'Test edge cases, boundary conditions, and counterexamples.',
                  'Audit every logical or algebraic transition for hidden assumptions.',
                  'Explore an alternate route or independent verification check.',
                ],
                task: 'Work together across rounds to prove or disprove the candidate answer. Check each other’s decisive steps and record open objections.',
                outputLabel: 'Proof',
              }
            : s,
      },
    ],
  },

  choose: {
    id: 'choose',
    role: 'converge',
    name: 'Choose',
    principle: 'Commit & prune context',
    retryBehavior: 'revise',
    railHelp: 'Pick top 1–5 · drop rest',
    shortHelp:
      'One agent selects the winner (or top 2–5) and drops unselected options before later steps',
    useWhen:
      'Use to commit to winning option(s) and prune losers so later steps do not anchor on rejected ideas.',
    kind: 'choose',
    icon: 'choose',
    taskLabel: 'How should the choice be made?',
    traits: ['task', 'keepCount', 'chooseHint', 'inputs', 'capabilities'],
    actorMeta: () => ({
      actorKind: 'agent',
      actorCount: '1',
      actorTitle: '1 fresh selector agent',
    }),
    formatMeta: (step, surface) => {
      const keep = step.kind === 'choose' ? (step.keepCount ?? 1) : 1;
      if (surface === 'svg') {
        return keep > 1 ? `Passes top ${keep} only` : 'Passes winner only';
      }
      return keep > 1 ? `top ${keep} only` : 'winner only';
    },
    create: (id, inputs) => ({
      id,
      kind: 'choose',
      name: 'Choose',
      keepCount: 1,
      task: 'Select the strongest option against the goal, develop it into a concrete brief, and drop all unselected options.',
      inputs,
      outputLabel: 'Chosen brief',
    }),
    recipes: [
      {
        id: 'pick-one',
        label: 'Pick 1 & drop rest',
        apply: (s) =>
          s.kind === 'choose'
            ? {
                ...s,
                name: 'Choose best option',
                keepCount: 1,
                task: 'Select the single strongest option against the goal, expand it into a concrete brief, and drop all unselected options.',
                outputLabel: 'Chosen brief',
              }
            : s,
      },
      {
        id: 'shortlist',
        label: 'Shortlist top 2',
        apply: (s) =>
          s.kind === 'choose'
            ? {
                ...s,
                name: 'Shortlist top 2',
                keepCount: 2,
                task: 'Select the two strongest distinct options against the goal and discard the rest so downstream work stays focused.',
                outputLabel: 'Shortlist',
              }
            : s,
      },
    ],
  },

  combine: {
    id: 'combine',
    role: 'converge',
    name: 'Combine',
    principle: 'Preserve disagreements',
    retryBehavior: 'revise',
    railHelp: 'Merge all · keep tensions',
    shortHelp: 'One fresh agent merges all upstream outputs while keeping disagreements visible',
    useWhen:
      'Use after Work apart or Divide the work to integrate all reports into one coherent result without averaging away genuine tensions.',
    kind: 'single',
    icon: 'synthesize',
    taskLabel: 'How should this agent combine the upstream outputs?',
    traits: ['task', 'combineHint', 'inputs', 'capabilities'],
    actorMeta: () => SINGLE_FRESH_AGENT,
    formatMeta: (_step, surface) =>
      surface === 'svg' ? 'Merges all · keeps tensions' : 'keeps disagreements',
    create: (id, inputs) => ({
      id,
      kind: 'single',
      name: 'Combine',
      outputMode: 'combine',
      task: 'Integrate all upstream outputs into one coherent result, deduplicating overlaps while keeping genuine disagreements and open questions visible.',
      inputs,
      outputLabel: 'Synthesis',
    }),
    recipes: [
      {
        id: 'keep-disagreements',
        label: 'Keep disagreements',
        apply: (s) =>
          s.kind === 'single'
            ? {
                ...s,
                name: 'Synthesize findings',
                outputMode: 'combine',
                itemCount: undefined,
                splitCap: undefined,
                task: 'Combine the upstream reports into one clear summary, deduplicating overlaps while explicitly preserving disagreements and open questions.',
                outputLabel: 'Synthesis',
              }
            : s,
      },
      {
        id: 'assemble-notes',
        label: 'Assemble structured notes',
        apply: (s) =>
          s.kind === 'single'
            ? {
                ...s,
                name: 'Assemble notes',
                outputMode: 'combine',
                itemCount: undefined,
                splitCap: undefined,
                task: 'Merge the separate upstream extractions into clean structured sections with supporting quotes and an explicit list of open questions.',
                outputLabel: 'Assembled notes',
              }
            : s,
      },
    ],
  },

  'ask-me': {
    id: 'ask-me',
    role: 'converge',
    name: 'Ask me',
    principle: 'Human checkpoint',
    retryBehavior: 'revise',
    railHelp: 'Pauses chat · waits for you',
    shortHelp: 'Pauses the conversation in the main session and waits for your reply',
    useWhen: 'Use when you want the run to pause and let you choose or approve before continuing.',
    kind: 'human',
    icon: 'human',
    taskLabel: 'What should the user choose or approve?',
    traits: ['task', 'inputs'],
    actorMeta: () => ({
      actorKind: 'human',
      actorCount: 'You',
      actorTitle: 'Human checkpoint (0 agents)',
    }),
    formatMeta: (_step, surface) => (surface === 'svg' ? 'Pauses for your reply' : 'pauses chat'),
    create: (id, inputs) => ({
      id,
      kind: 'human',
      name: 'Ask me',
      task: 'Present the upstream options or draft concisely and ask the user how to proceed.',
      inputs,
      outputLabel: 'Your decision',
    }),
    recipes: [
      {
        id: 'ask-human',
        label: 'Ask me to choose',
        apply: (s) =>
          s.kind === 'human'
            ? {
                ...s,
                name: 'Ask me to choose',
                task: 'Present the options concisely with key trade-offs and ask me which one to carry forward.',
                outputLabel: 'Chosen option',
              }
            : s,
      },
      {
        id: 'ask-approve',
        label: 'Ask me to approve brief',
        apply: (s) =>
          s.kind === 'human'
            ? {
                ...s,
                name: 'Approve brief',
                task: 'Present the proposed brief clearly and ask me to approve it or specify changes before continuing.',
                outputLabel: 'Approved brief',
              }
            : s,
      },
    ],
  },

  'outside-check': {
    id: 'outside-check',
    role: 'verify',
    name: 'Outside check',
    principle: 'Independent oversight',
    principleWithRetry: 'Outside check + bounded retry',
    retryBehavior: 'revise',
    railHelp: 'Accept, reject, or retry',
    shortHelp: 'An uninvolved reviewer checks against criteria and accepts, stops, or loops back',
    useWhen:
      'Use before anything final so a fresh reviewer verifies claims against criteria or a source, with an optional retry loop.',
    kind: 'check',
    icon: 'check',
    taskLabel: 'Custom review procedure (optional)',
    criterionLabel: 'What must be true to accept?',
    traits: ['criterion', 'retry', 'taskAdvanced', 'evaluators', 'inputs', 'capabilities'],
    actorMeta: checkActorMeta,
    formatMeta: (step, surface) => {
      if (step.kind !== 'check') return 'Uninvolved reviewer';
      const n = step.evaluators ?? 1;
      const retries = step.retry?.maxRetries;
      const retryWord = retries === 1 ? 'retry' : 'retries';
      if (surface === 'svg') {
        if (n > 1) {
          return retries
            ? `${n} uninvolved · max ${retries} ${retryWord}`
            : `${n} uninvolved reviewers`;
        }
        return retries ? `Uninvolved · max ${retries} ${retryWord}` : 'Uninvolved reviewer';
      }
      const retryPhrase = retries ? `max ${retries} ${retryWord}` : '';
      return n > 1
        ? retryPhrase
          ? `${n} judges · ${retryPhrase}`
          : `${n} judges · uninvolved`
        : retryPhrase || 'uninvolved';
    },
    create: (id, inputs) => ({
      id,
      kind: 'check',
      name: 'Outside check',
      strategy: 'criteria',
      criterion: 'Accept only if every claim is grounded, accurate, and satisfies the user’s goal.',
      evaluators: 1,
      inputs,
      outputLabel: 'Verified result',
    }),
    recipes: [
      {
        id: 'ground-source',
        label: 'Verify against source',
        apply: (s, system) => {
          if (s.kind !== 'check') return s;
          let inputs = s.inputs;
          // Wire an unambiguous single non-shared source input without leaking private rubrics.
          if (system) {
            const nonShared = system.inputs.filter((inp) => !inp.shared);
            if (nonShared.length === 1) {
              const sourceRef = `$input:${nonShared[0].id}`;
              if (!inputs.includes(sourceRef)) inputs = [sourceRef, ...inputs];
            }
          }
          return {
            ...s,
            name: 'Verify source',
            strategy: 'criteria',
            task: undefined,
            criterion:
              'Accept only if every claim is directly supported by the source and missing facts are marked TBD rather than guessed.',
            inputs,
            outputLabel: 'Verified output',
          };
        },
      },
      {
        id: 'check-logic',
        label: 'Check logic / proof',
        apply: (s) =>
          s.kind === 'check'
            ? {
                ...s,
                name: 'Judge proof',
                strategy: 'criteria',
                task: undefined,
                criterion:
                  'Accept only a complete, sound argument with every decisive step independently re-verified; reject with the exact logical gap.',
                outputLabel: 'Verified proof',
              }
            : s,
      },
      {
        id: 'check-brief',
        label: 'Check brief & clarity',
        apply: (s) =>
          s.kind === 'check'
            ? {
                ...s,
                name: 'Check brief',
                strategy: 'criteria',
                task: undefined,
                criterion:
                  'Accept if faithful to the request, visually or structurally specific, and free of conflicting constraints.',
                outputLabel: 'Checked brief',
              }
            : s,
      },
    ],
  },

  'counterexample-check': {
    id: 'counterexample-check',
    role: 'verify',
    name: 'Test a counterexample',
    principle: 'Counterfactual verification',
    retryBehavior: 'revise',
    railHelp: 'Falsify · reject or retry',
    shortHelp: 'An uninvolved reviewer builds flipped probes and accepts, stops, or loops back',
    useWhen:
      'Use to stress-test claims against flipped scenarios, boundary cases, or competing explanations, with an optional retry loop.',
    kind: 'check',
    icon: 'counterfactual',
    taskLabel: 'Custom probe procedure (optional)',
    criterionLabel: 'What must survive the counterexamples?',
    traits: ['criterion', 'retry', 'taskAdvanced', 'evaluators', 'inputs', 'capabilities'],
    actorMeta: checkActorMeta,
    formatMeta: (step, surface) => {
      if (step.kind !== 'check') return 'Counterfactual check';
      const n = step.evaluators ?? 1;
      const retries = step.retry?.maxRetries;
      const retryWord = retries === 1 ? 'retry' : 'retries';
      if (surface === 'svg') {
        if (n > 1) {
          return retries
            ? `Counterfactual (${n}) · ${retries} ${retryWord}`
            : `Counterfactual · ${n} judges`;
        }
        return retries ? `Counterfactual · max ${retries} ${retryWord}` : 'Counterfactual check';
      }
      const retryPhrase = retries ? `max ${retries} ${retryWord}` : '';
      return n > 1
        ? retryPhrase
          ? `${n} judges · ${retryPhrase}`
          : `${n} judges · flipped probes`
        : retryPhrase || 'flipped probes';
    },
    create: (id, inputs) => ({
      id,
      kind: 'check',
      name: 'Test a counterexample',
      strategy: 'counterfactual',
      criterion:
        'Accept only if the proposal survives 2–4 concrete flipped scenarios, boundary cases, or competing explanations without contradiction.',
      evaluators: 1,
      inputs,
      outputLabel: 'Verified result',
    }),
    recipes: [
      {
        id: 'counterfactual',
        label: 'Counterfactual stress-test',
        apply: (s) =>
          s.kind === 'check'
            ? {
                ...s,
                name: 'Stress-test claims',
                strategy: 'counterfactual',
                task: undefined,
                criterion:
                  'Accept only if every recommendation survives concrete flipped inputs, alternative explanations, and out-of-sample checks without contradiction.',
                outputLabel: 'Verified result',
              }
            : s,
      },
      {
        id: 'edge-audit',
        label: 'Boundary & edge-case audit',
        apply: (s) =>
          s.kind === 'check'
            ? {
                ...s,
                name: 'Audit edge cases',
                strategy: 'counterfactual',
                task: undefined,
                criterion:
                  'Accept only if the design holds under extreme sizes, missing inputs, adversarial cases, and opposite user assumptions.',
                outputLabel: 'Audited result',
              }
            : s,
      },
    ],
  },
};

export const COMPONENT_ORDER: ComponentId[] = [
  'unusual-options',
  'work-apart',
  'work-alone',
  'split-into-parts',
  'work-each-apart',
  'work-together',
  'choose',
  'combine',
  'ask-me',
  'outside-check',
  'counterexample-check',
];

function componentToRailItem(id: ComponentId): RailItem {
  const def = COMPONENT_REGISTRY[id];
  return {
    id: def.id,
    role: def.role,
    name: def.name,
    railHelp: def.railHelp,
    useWhen: def.useWhen,
    kind: def.kind,
    icon: def.icon,
    componentId: def.id,
    ...(def.menuOnly ? { menuOnly: true } : {}),
  };
}

export const SPLIT_AND_MAP_ITEM: RailItem = {
  id: 'split-and-map',
  role: 'develop',
  name: 'Divide the work',
  railHelp: 'Split it · 1 agent per part',
  useWhen:
    'Adds two connected steps: the first splits the work into parts, the second gives each part its own agent.',
  kind: 'map',
  icon: 'split-map',
  motif: 'split-and-map',
};

/** The 10 non-overlapping organizational moves shown on the left rail and `+` insert menu. */
export const RAIL_ITEMS: RailItem[] = [
  componentToRailItem('unusual-options'),
  componentToRailItem('work-apart'),
  componentToRailItem('work-alone'),
  SPLIT_AND_MAP_ITEM,
  componentToRailItem('work-together'),
  componentToRailItem('choose'),
  componentToRailItem('combine'),
  componentToRailItem('ask-me'),
  componentToRailItem('outside-check'),
  componentToRailItem('counterexample-check'),
];

export const WORK_EACH_APART_ITEM: RailItem = componentToRailItem('work-each-apart');
export const SPLIT_INTO_PARTS_ITEM: RailItem = componentToRailItem('split-into-parts');

const ALL_RAIL_ITEMS: RailItem[] = [...RAIL_ITEMS, WORK_EACH_APART_ITEM, SPLIT_INTO_PARTS_ITEM];
const RAIL_ITEM_BY_ID = new Map<string, RailItem>(ALL_RAIL_ITEMS.map((item) => [item.id, item]));

const LEGACY_RAIL_ALIASES: Record<string, RailItemId> = {
  single: 'work-alone',
  'single-agent': 'work-alone',
  synthesize: 'combine',
  'keep-disagreements': 'combine',
  parallel: 'work-apart',
  map: 'work-each-apart',
  team: 'work-together',
  'choose-one': 'choose',
  human: 'ask-me',
  'ask-me-to-choose': 'ask-me',
  check: 'outside-check',
  'counterfactual-check': 'counterexample-check',
};

export function isRailItemId(value: string): value is RailItemId {
  return RAIL_ITEM_BY_ID.has(value);
}

export function findRailItem(id: string): RailItem | undefined {
  return RAIL_ITEM_BY_ID.get(id);
}

/** Resolves a RailItemId or legacy StepKind/pattern ID safely for drag-and-drop. */
export function resolveRailItemId(raw: string): RailItemId | undefined {
  if (isRailItemId(raw)) return raw;
  return LEGACY_RAIL_ALIASES[raw];
}

export function railItemsByRole(role: ComponentRole): RailItem[] {
  return RAIL_ITEMS.filter((item) => item.role === role);
}

/** Resolves any valid WorkflowStep unambiguously to its exact Layer-1 ComponentDef. */
export function resolveComponent(step: WorkflowStep): ComponentDef {
  switch (step.kind) {
    case 'single':
      if (step.outputMode === 'unusual') return COMPONENT_REGISTRY['unusual-options'];
      if (step.outputMode === 'split') return COMPONENT_REGISTRY['split-into-parts'];
      if (step.outputMode === 'combine') return COMPONENT_REGISTRY['combine'];
      return COMPONENT_REGISTRY['work-alone'];
    case 'parallel':
      return COMPONENT_REGISTRY['work-apart'];
    case 'map':
      return COMPONENT_REGISTRY['work-each-apart'];
    case 'team':
      return COMPONENT_REGISTRY['work-together'];
    case 'choose':
      return COMPONENT_REGISTRY['choose'];
    case 'human':
      return COMPONENT_REGISTRY['ask-me'];
    case 'check':
      return step.strategy === 'counterfactual'
        ? COMPONENT_REGISTRY['counterexample-check']
        : COMPONENT_REGISTRY['outside-check'];
  }
}

export function createComponentStep(
  componentId: ComponentId,
  id: string,
  inputs: string[],
): WorkflowStep {
  return COMPONENT_REGISTRY[componentId].create(id, inputs);
}

/** Derives the workflow's AMS principle list directly from `COMPONENT_REGISTRY` (zero drift). */
export function systemPrinciples(system: AgentSystem): string[] {
  const seen = new Set<string>();
  for (const step of system.steps) {
    const comp = resolveComponent(step);
    const principle =
      step.kind === 'check' && step.retry && comp.principleWithRetry
        ? comp.principleWithRetry
        : comp.principle;
    seen.add(principle);
  }
  return [...seen];
}

/**
 * True when a retry targeting `step` should explore genuinely new directions ("Explore again" /
 * "Ruled-out approaches") rather than revising a fixed output ("Send back" / "Revision
 * objections"). Excludes role-assigned `Work apart` steps so specialist reviewers are never
 * told to abandon their fixed roles.
 */
export function isExploratoryRetryTarget(step: WorkflowStep): boolean {
  const comp = resolveComponent(step);
  if (comp.retryBehavior !== 'explore') return false;
  if (step.kind === 'parallel' && (step.roles?.length ?? 0) > 0) return false;
  return true;
}

/** Canonical single-source badge formatter for exported SVGs and compact cards. */
export function formatMeta(step: WorkflowStep, surface: MetaSurface = 'svg'): string {
  return resolveComponent(step).formatMeta(step, surface);
}

/** Structured organizational mechanism metadata for the left Pattern pane of a step card. */
export function stepPatternSummary(step: WorkflowStep): StepPatternMeta {
  const comp = resolveComponent(step);
  return {
    ...comp.actorMeta(step),
    config: comp.formatMeta(step, 'card'),
  };
}

/**
 * Artifact-driven next-step suggestions for the canvas `+` insert menu, drawn strictly from
 * Registry components based on what the preceding step actually produces (or multiple open sinks
 * when appending after parallel branches).
 */
export function suggestedRailItemsFor(afterStep?: WorkflowStep, openSinkCount = 1): RailItem[] {
  const pick = (...ids: RailItemId[]) =>
    ids.map((id) => RAIL_ITEM_BY_ID.get(id)).filter((item): item is RailItem => Boolean(item));

  if (openSinkCount >= 2) {
    return pick('combine', 'choose', 'ask-me');
  }
  if (!afterStep) return [];

  switch (afterStep.kind) {
    case 'single':
      if (afterStep.outputMode === 'split') {
        return pick('work-each-apart', 'choose');
      }
      if (afterStep.outputMode === 'unusual') {
        return pick('choose', 'ask-me', 'work-together');
      }
      return pick('outside-check', 'counterexample-check');
    case 'parallel':
      if ((afterStep.roles?.length ?? 0) > 0) {
        return pick('combine', 'choose', 'ask-me');
      }
      return pick('choose', 'combine', 'ask-me');
    case 'map':
      return pick('combine', 'choose', 'ask-me');
    case 'team':
      return pick('outside-check', 'counterexample-check');
    case 'choose':
    case 'human':
      return pick('work-alone', 'work-together', 'outside-check');
    case 'check':
      return pick('work-alone');
  }
}

/**
 * Maps any WorkflowStep deterministically to its DESIGN.md mini-topology SVG icon from the
 * step's own fields (strict 1-to-1 identity, zero graph-topology guessing).
 */
export function stepIconKind(step: WorkflowStep): ComponentIconKind {
  switch (step.kind) {
    case 'single': {
      if (step.outputMode === 'unusual') return 'unusual';
      if (step.outputMode === 'split') return 'split-map';
      if (step.outputMode === 'combine') return 'synthesize';
      return 'single';
    }
    case 'parallel':
      return step.roles?.length ? 'angles' : 'parallel';
    case 'map':
      return 'split-map';
    case 'team':
      return step.members === 2 && (step.roles?.length ?? 0) === 2 ? 'debate' : 'team';
    case 'choose':
      return 'choose';
    case 'human':
      return 'human';
    case 'check':
      return step.strategy === 'counterfactual' ? 'counterfactual' : 'check';
  }
}

/**
 * Instruction-body fields only (intentionally excluding `step.name`) so renaming a fresh step
 * or swapping a custom-named non-`check` step into `Outside check` can never bypass placeholder
 * detection (`B6`).
 */
function stepBodyWording(step: WorkflowStep): string {
  return JSON.stringify([
    step.task ?? '',
    step.instructionsOverride ?? '',
    step.kind === 'parallel' || step.kind === 'team' ? (step.roles ?? []) : [],
    step.kind === 'check' ? step.criterion : '',
  ]);
}

/** Full recipe signature including name, body, numeric counts, split cap, list input, and capabilities. */
function stepExactSignature(step: WorkflowStep): string {
  const modeAndCounts =
    step.kind === 'single'
      ? [
          step.outputMode ?? 'single',
          step.outputMode === 'split' || step.outputMode === 'unusual'
            ? (step.itemCount ?? 5)
            : null,
          step.outputMode === 'split' ? step.splitCap !== false : null,
        ]
      : step.kind === 'parallel'
        ? [step.members, step.roles ?? []]
        : step.kind === 'map'
          ? [step.maxItems ?? 8, step.listInput ?? '']
          : step.kind === 'team'
            ? [step.members, step.rounds, step.roles ?? []]
            : step.kind === 'choose'
              ? [step.keepCount ?? 1]
              : step.kind === 'human'
                ? []
                : [step.strategy ?? 'criteria', step.criterion, step.evaluators ?? 1];

  return JSON.stringify([
    step.name,
    step.task ?? '',
    step.instructionsOverride ?? '',
    step.outputLabel ?? '',
    step.kind !== 'human' ? (step.capabilities ?? []) : [],
    step.kind !== 'human' ? (step.executionContext ?? '') : '',
    modeAndCounts,
  ]);
}

/** A fresh default instance of the step's resolved component that keeps its place in the flow. */
function freshComponentStep(step: WorkflowStep): WorkflowStep {
  const comp = resolveComponent(step);
  const fresh = comp.create(step.id, step.inputs);
  return fresh.kind === 'check' && step.kind === 'check' ? { ...fresh, retry: step.retry } : fresh;
}

/**
 * True when a step's instruction body (`task`, `criterion`, `roles`, `instructionsOverride`)
 * still carries the generic placeholder wording its component was created with—even if the
 * step was renamed or numeric counts were changed (`B6`). Drives `placeholderFindings`.
 */
export function hasDefaultWording(step: WorkflowStep): boolean {
  return stepBodyWording(step) === stepBodyWording(freshComponentStep(step));
}

/**
 * Returns the recipe ID if and only if both wording and numeric/structural settings match that
 * recipe verbatim. Editing numeric counts (`members`, `rounds`, `itemCount`, `keepCount`,
 * `evaluators`, `maxItems`) returns `undefined`.
 */
export function matchesRecipeExactly(step: WorkflowStep): string | undefined {
  const comp = resolveComponent(step);
  const sig = stepExactSignature(step);
  const fresh = freshComponentStep(step);
  return comp.recipes.find((candidate) => stepExactSignature(candidate.apply(fresh)) === sig)?.id;
}

function stepWordingWithName(step: WorkflowStep): string {
  return JSON.stringify([step.name, stepBodyWording(step)]);
}

function hasUntouchedBodyWording(step: WorkflowStep): boolean {
  if (hasDefaultWording(step)) return true;
  const comp = resolveComponent(step);
  const wording = stepBodyWording(step);
  const fresh = freshComponentStep(step);
  return comp.recipes.some((candidate) => stepBodyWording(candidate.apply(fresh)) === wording);
}

/**
 * Whether a step's wording and name are still its component's default or one of its recipes
 * (`untouched`), and whether it still matches a recipe verbatim (`recipeId`).
 */
export function stepExampleState(step: WorkflowStep): { untouched: boolean; recipeId?: string } {
  const exact = matchesRecipeExactly(step);
  if (exact) return { untouched: true, recipeId: exact };
  const comp = resolveComponent(step);
  const wording = stepWordingWithName(step);
  const fresh = freshComponentStep(step);
  if (wording === stepWordingWithName(fresh)) return { untouched: true };
  const sameWordingAsRecipe = comp.recipes.some(
    (candidate) => stepWordingWithName(candidate.apply(fresh)) === wording,
  );
  return { untouched: sameWordingAsRecipe };
}

/**
 * Starts a step over from one of its component's recipes. Keeps ID, inputs (plus unambiguous
 * non-shared source for `ground-source`), and valid retry target; replaces everything the
 * recipe defines so switching recipes leaves nothing behind.
 */
export function applyStepExample(
  step: WorkflowStep,
  recipeId: string,
  system?: AgentSystem,
): WorkflowStep {
  const comp = resolveComponent(step);
  const recipe = comp.recipes.find((r) => r.id === recipeId);
  return recipe ? recipe.apply(freshComponentStep(step), system) : step;
}

/**
 * Intentional conversion from one component to another (`Advanced → Change step type`, the
 * Figma Swap Instance pattern). Keeps ID, inputs, custom step name (checked independently of
 * body wording), custom body/outputLabel, valid retry on check-to-check swaps, and compatible
 * roles/capabilities; resets untouched default/recipe copy and strips invalid fields so
 * converted steps never enter zombie states or fail validation.
 */
export function convertStepToComponent(step: WorkflowStep, targetId: ComponentId): WorkflowStep {
  const current = resolveComponent(step);
  if (current.id === targetId) return step;

  const bodyUntouched = hasUntouchedBodyWording(step);
  const fresh = createComponentStep(targetId, step.id, step.inputs);
  const currentDefault = freshComponentStep(step);

  const knownDefaultNames = new Set<string>([
    currentDefault.name,
    ...(bodyUntouched ? current.recipes.map((r) => r.apply(currentDefault).name) : []),
  ]);
  const customName = step.name.trim() && !knownDefaultNames.has(step.name) ? step.name : fresh.name;

  const knownDefaultOutputs = new Set<string>([
    currentDefault.outputLabel ?? '',
    ...(bodyUntouched ? current.recipes.map((r) => r.apply(currentDefault).outputLabel ?? '') : []),
  ]);
  const customOutputLabel =
    step.outputLabel?.trim() && !knownDefaultOutputs.has(step.outputLabel)
      ? step.outputLabel
      : fresh.outputLabel;

  const carriedCapabilities =
    !bodyUntouched && step.kind !== 'human' && fresh.kind !== 'human' && step.capabilities?.length
      ? targetId === 'work-alone'
        ? step.capabilities
        : step.capabilities.filter((cap) => cap !== 'image-generation')
      : [];

  const preservedAgentFields =
    !bodyUntouched && step.kind !== 'human' && fresh.kind !== 'human'
      ? {
          ...(carriedCapabilities.length ? { capabilities: carriedCapabilities } : {}),
          ...(targetId === 'work-alone' && step.executionContext
            ? { executionContext: step.executionContext }
            : {}),
        }
      : {};

  const preservedOverride = step.instructionsOverride?.trim()
    ? { instructionsOverride: step.instructionsOverride }
    : {};

  if (fresh.kind === 'check') {
    const isCheckSwap = step.kind === 'check';
    return {
      ...fresh,
      ...preservedAgentFields,
      ...preservedOverride,
      name: customName,
      outputLabel: customOutputLabel,
      ...(isCheckSwap && !bodyUntouched && step.criterion.trim()
        ? { criterion: step.criterion }
        : {}),
      ...(isCheckSwap && step.task?.trim() ? { task: step.task } : {}),
      ...(isCheckSwap && step.evaluators !== undefined ? { evaluators: step.evaluators } : {}),
      ...(isCheckSwap && step.retry ? { retry: step.retry } : {}),
    };
  }

  const preservedTask =
    !bodyUntouched && step.kind !== 'check' && step.task.trim() ? step.task : fresh.task;

  if (fresh.kind === 'parallel') {
    const carriedRoles =
      (step.kind === 'parallel' || step.kind === 'team') && step.roles?.length
        ? step.roles
        : undefined;
    const members = carriedRoles
      ? Math.min(32, Math.max(fresh.members, carriedRoles.length))
      : step.kind === 'team'
        ? Math.min(32, Math.max(2, step.members))
        : fresh.members;
    return {
      ...fresh,
      ...preservedAgentFields,
      ...preservedOverride,
      name: customName,
      task: preservedTask,
      outputLabel: customOutputLabel,
      members,
      ...(carriedRoles ? { roles: carriedRoles } : {}),
    };
  }

  if (fresh.kind === 'team') {
    const carriedRoles =
      (step.kind === 'parallel' || step.kind === 'team') && step.roles?.length
        ? step.roles.slice(0, 16)
        : undefined;
    const members = carriedRoles
      ? Math.min(16, Math.max(fresh.members, carriedRoles.length))
      : step.kind === 'parallel'
        ? Math.min(16, Math.max(2, step.members))
        : fresh.members;
    return {
      ...fresh,
      ...preservedAgentFields,
      ...preservedOverride,
      name: customName,
      task: preservedTask,
      outputLabel: customOutputLabel,
      members,
      ...(carriedRoles ? { roles: carriedRoles } : {}),
    };
  }

  if (fresh.kind === 'human') {
    return {
      ...fresh,
      ...preservedOverride,
      name: customName,
      task: preservedTask,
      outputLabel: customOutputLabel,
    };
  }

  return {
    ...fresh,
    ...preservedAgentFields,
    ...preservedOverride,
    name: customName,
    task: preservedTask,
    outputLabel: customOutputLabel,
  };
}
