import storyExample from './examples/write-a-story.json' with { type: 'json' };
import minutesExample from './examples/prepare-meeting-minutes.json' with { type: 'json' };
import imageExample from './examples/create-an-image.json' with { type: 'json' };
import proverExample from './examples/prover.json' with { type: 'json' };
import reviewExample from './examples/review-a-draft.json' with { type: 'json' };
import { systemRevision, type AgentSystem, type RepoIndex } from './schema.ts';
import { autoLayout } from './graph.ts';

export const DEFAULT_STARTER_REPO = 'agent-sciences/systems';
export const DEFAULT_STARTER_REF = 'main';

const writeAStory: AgentSystem = autoLayout({
  schemaVersion: 3,
  id: 'write-a-story',
  name: 'Write a story',
  description:
    'Turns a topic into a short story: comes up with several unusual premises, picks the best one, then writes and edits the story.',
  inputs: [
    {
      id: 'topic',
      name: 'Topic',
      sample: 'A bear',
      shared: false,
      required: true,
    },
  ],
  outputName: 'Finished story',
  outputStepId: 'edit',
  steps: [
    {
      id: 'premises',
      kind: 'single',
      name: 'Generate premises',
      outputMode: 'unusual',
      itemCount: 5,
      task: 'Invent distinct story premises with varied conflicts and a consequential choice for a character. Write two sentences per premise explaining who wants what and what gets in the way.',
      inputs: ['$input:topic'],
      outputLabel: 'Premises',
    },
    {
      id: 'select',
      kind: 'choose',
      name: 'Choose a premise',
      keepCount: 1,
      task: 'Ignore probability estimates. Choose the single premise where the topic forces the most interesting choice on a character, and expand it into one concrete paragraph (the pressure, the choice, and what changes afterward). Discard all unselected premises.',
      inputs: ['premises'],
      outputLabel: 'Winning sketch',
    },
    {
      id: 'write',
      kind: 'single',
      name: 'Write the story',
      outputMode: 'single',
      task: 'Write an original 500–700 word short story from the winning sketch. Choose a point of view that lets the reader feel the choice and show its consequence.',
      inputs: ['$input:topic', 'select'],
      outputLabel: 'Draft',
    },
    {
      id: 'edit',
      kind: 'single',
      name: 'Edit the story',
      outputMode: 'single',
      task: 'Edit for clarity, continuity, and economy while preserving the central choice and its consequence. Return the finished story with a title (500–700 words).',
      inputs: ['select', 'write'],
      outputLabel: 'Finished story',
    },
  ],
  exampleRun: storyExample,
});

const prepareMeetingMinutes: AgentSystem = autoLayout({
  schemaVersion: 3,
  id: 'prepare-meeting-minutes',
  name: 'Prepare meeting minutes',
  description:
    'Turns a meeting transcript into minutes: pulls out decisions, action items and open questions separately, drafts the minutes, then checks every item against the transcript.',
  inputs: [
    {
      id: 'transcript',
      name: 'Meeting transcript',
      source: 'text-or-attachment',
      sample:
        'Maya (Clinic Lead): First item: Tuesday evening hours. Can we extend from 5 PM to 7 PM starting July 8?\nDevon (Operations): Front desk can cover Tuesdays until 7 PM starting July 8.\nPriya (Nursing): Works for nursing too. I will update online booking slots by July 2.\nMaya: Great. Someone also needs to draft a bilingual Spanish/English flyer for the waiting room.\nDevon: Second item—should we pilot Saturday mornings in August?\nPriya: I am worried about nursing overtime. Can we review the first two Tuesdays first?\nMaya: Fair point. Let us hold off on Saturdays and revisit after two weeks.',
      shared: true,
      required: true,
    },
  ],
  outputName: 'Verified meeting minutes',
  outputStepId: 'verify',
  steps: [
    {
      id: 'extract',
      kind: 'parallel',
      name: 'Extract separately',
      members: 3,
      task: 'Extract only items directly supported by what speakers said, quoting the supporting line for every item.',
      roles: [
        'Confirmed decisions only, with exact quotes. Exclude tentative proposals.',
        'Action items with owner and due date. Mark missing owners as Unassigned and missing dates as TBD — never guess.',
        'Open questions, risks, and unresolved disagreements so dissenting views are preserved.',
      ],
      inputs: ['$input:transcript'],
      outputLabel: 'Separate notes',
    },
    {
      id: 'draft',
      kind: 'single',
      name: 'Draft minutes',
      outputMode: 'combine',
      task: 'Combine the separate extractions into concise Markdown minutes with three sections: Decisions, Action items (table: Item, Owner, Due date, Quote), and Open questions. If revision objections are supplied, fix every cited issue.',
      inputs: ['$input:transcript', 'extract'],
      outputLabel: 'Draft minutes',
    },
    {
      id: 'verify',
      kind: 'check',
      name: 'Verify minutes',
      strategy: 'criteria',
      criterion:
        'Accept only if every decision, action item, owner, due date, and quote is supported by the transcript, missing owners/dates are marked Unassigned/TBD, and open disagreements are preserved.',
      evaluators: 1,
      retry: {
        targetStepId: 'draft',
        maxRetries: 1,
        onExhausted: 'Return the draft minutes with an explicit list of any unverified items.',
      },
      inputs: ['$input:transcript', 'draft'],
      outputLabel: 'Verified minutes',
    },
  ],
  exampleRun: minutesExample,
});

const createAnImage: AgentSystem = autoLayout({
  schemaVersion: 3,
  id: 'create-an-image',
  name: 'Create an image',
  description:
    'Turns a concept into an image: explores three visual directions, picks the strongest, checks the brief, then generates the image.',
  inputs: [
    {
      id: 'concept',
      name: 'Concept',
      sample: 'A cozy lighthouse kept by a bear at dusk',
      shared: false,
      required: true,
    },
  ],
  outputName: 'Final image and art direction notes',
  outputStepId: 'render',
  steps: [
    {
      id: 'directions',
      kind: 'parallel',
      name: 'Explore directions',
      members: 3,
      task: 'Pitch one distinct visual composition for the concept: specify camera framing, lighting, color palette, focal detail, and mood.',
      roles: [
        'Cinematic wide shot emphasizing atmosphere, scale, and dramatic light.',
        'Storybook illustration emphasizing warm handcrafted texture and character detail.',
        'Graphic editorial poster emphasizing bold silhouette, negative space, and color contrast.',
      ],
      inputs: ['$input:concept'],
      outputLabel: '3 visual pitches',
    },
    {
      id: 'brief',
      kind: 'choose',
      name: 'Write image brief',
      keepCount: 1,
      task: 'Select the strongest visual direction for the concept and expand it into a crisp, concrete image-generation prompt (subject, setting, lighting, composition, style, and details to avoid). Drop the unselected directions.',
      inputs: ['$input:concept', 'directions'],
      outputLabel: 'Image brief',
    },
    {
      id: 'brief-check',
      kind: 'check',
      name: 'Check image brief',
      strategy: 'criteria',
      criterion:
        'Accept only if the brief is faithful to the concept, free of conflicting style cues, and visually specific; reject with exact ambiguities if cluttered.',
      evaluators: 1,
      retry: {
        targetStepId: 'brief',
        maxRetries: 1,
        onExhausted: 'Proceed with the clearest brief and note any remaining trade-off.',
      },
      inputs: ['$input:concept', 'brief'],
      outputLabel: 'Checked brief',
    },
    {
      id: 'render',
      kind: 'single',
      name: 'Generate image',
      outputMode: 'single',
      task: 'Generate the final image directly from the checked image brief using your image generation tool. Present the rendered image along with a 2-sentence summary of the chosen visual direction.',
      capabilities: ['image-generation'],
      executionContext: 'main-session',
      inputs: ['brief-check'],
      outputLabel: 'Final image',
    },
  ],
  exampleRun: imageExample,
});

const essayProver: AgentSystem = autoLayout({
  schemaVersion: 3,
  id: 'prover',
  name: 'The prover',
  description:
    'A simplified teaching version of the Agent Management Science prover: agents explore a math problem separately, a team works out a proof together, and an outside judge accepts the proof or sends it back.',
  inputs: [
    {
      id: 'problem',
      name: 'Problem',
      sample:
        'Find all functions f: Z -> Z such that f(x + f(y)) = f(x) + y for all integers x, y.',
      shared: true,
      required: true,
    },
  ],
  outputName: 'Proof or gap report',
  outputStepId: 'judge',
  steps: [
    {
      id: 'explore',
      kind: 'parallel',
      name: 'Explore',
      members: 3,
      task: 'Work on the problem independently. Propose a candidate answer, challenge one of your own assumptions, and note an alternative angle worth testing.',
      inputs: ['$input:problem'],
      outputLabel: 'Candidates',
    },
    {
      id: 'prove',
      kind: 'team',
      name: 'Prove',
      members: 4,
      rounds: 2,
      roles: [
        'Construct the main proof clearly from start to finish.',
        'Test edge cases, domain bounds, and potential counterexamples.',
        'Audit every algebraic and logical step for hidden assumptions.',
        'Explore an alternate method or independent verification check.',
      ],
      task: 'Select the strongest candidate answer and work together across rounds to prove or disprove it rigorously. Record every decisive check and open objection.',
      inputs: ['$input:problem', 'explore'],
      outputLabel: 'Proof',
    },
    {
      id: 'judge',
      kind: 'check',
      name: 'Judge',
      strategy: 'criteria',
      criterion:
        'Accept only a complete, sound proof with every decisive algebraic and logical step independently re-verified; otherwise reject with the exact logical gap.',
      evaluators: 1,
      retry: {
        targetStepId: 'explore',
        maxRetries: 1,
        onExhausted: 'Report the unresolved gap and the checks attempted.',
      },
      inputs: ['$input:problem', 'prove'],
      outputLabel: 'Verified proof',
    },
  ],
  exampleRun: proverExample,
});

const reviewADraft: AgentSystem = autoLayout({
  schemaVersion: 3,
  id: 'review-a-draft',
  name: 'Review a draft',
  description:
    'Reviews a draft from three angles: three reviewers read it separately, their feedback is combined without hiding disagreements, and the review is checked against the draft.',
  inputs: [
    {
      id: 'draft',
      name: 'Draft text',
      sample:
        'RFC: To cut p99 checkout latency below 150ms without adding servers, our payment gateway will switch from synchronous fraud checks (currently 90ms p50, 220ms p99) to optimistic authorization: approve orders immediately, run fraud scoring asynchronously within 30 seconds, and auto-refund flagged orders before fulfillment. Because physical goods ship next-day, 30 seconds gives us ample margin, and we can reuse the same flow for instant digital gift cards by holding email delivery for 5 seconds while fraud runs. We will keep our existing 3x automatic retry loop (with 60ms timeout per attempt) on the synchronous payment processor call to maintain 99.99% availability.',
      shared: true,
      required: true,
    },
  ],
  outputName: 'Verified review',
  outputStepId: 'verify',
  steps: [
    {
      id: 'critics',
      kind: 'parallel',
      name: 'Review from 3 angles',
      members: 3,
      task: 'Critique the draft strictly from your assigned angle, quoting specific claims and explaining concrete consequences.',
      roles: [
        'Clarity & structure: identify vague terms, unstated assumptions, and where the argument leaps.',
        'Evidence & edge cases: check whether the cited evidence actually supports the claim, including sample-size, variance, or confound risks.',
        'Counterarguments & alternatives: propose the strongest opposing view or a simpler alternative design the author did not consider.',
      ],
      inputs: ['$input:draft'],
      outputLabel: 'Angle reviews',
    },
    {
      id: 'synthesize',
      kind: 'single',
      name: 'Synthesize review',
      outputMode: 'combine',
      task: 'Merge the three critiques into an actionable review with three sections: Blocking issues, Concrete recommendations, and Open tensions (preserve genuine disagreements between reviewers rather than averaging them away). If revision objections are supplied, fix every cited issue.',
      inputs: ['$input:draft', 'critics'],
      outputLabel: 'Draft review',
    },
    {
      id: 'verify',
      kind: 'check',
      name: 'Verify claims',
      strategy: 'counterfactual',
      criterion:
        'Accept only if every critique accurately quotes the draft (no strawmanning), survives counterfactual checks on the reviewer’s own recommendations, and preserves genuine disagreements.',
      evaluators: 1,
      retry: {
        targetStepId: 'synthesize',
        maxRetries: 1,
        onExhausted:
          'Return the review alongside any unresolved factual or counterfactual objections.',
      },
      inputs: ['$input:draft', 'synthesize'],
      outputLabel: 'Verified review',
    },
  ],
  exampleRun: reviewExample,
});

/** The workflow bare /studio/ opens, and the fallback for unknown IDs or deleted drafts. */
export const DEFAULT_STARTER: AgentSystem = writeAStory;

export const PRACTICAL_STARTERS: AgentSystem[] = [
  essayProver,
  writeAStory,
  prepareMeetingMinutes,
  createAnImage,
  reviewADraft,
];

/** Empty until the essay's comparison workflows move here (the cutover from /recipes/). */
export const ESSAY_STARTERS: AgentSystem[] = [];

export const ALL_STARTERS: AgentSystem[] = [...PRACTICAL_STARTERS, ...ESSAY_STARTERS];

export const ESSAY_GROUP = 'From the AMS essay';

/**
 * The built-in starters as a catalog, in the same shape as a GitHub repo's `index.json`, so the
 * app lists starters and loaded repos the same way. Bundled, so the first load needs no network.
 */
export const STARTER_CATALOG: RepoIndex = {
  schemaVersion: 3,
  name: 'Starter workflows',
  description: 'Workflows that ship with Agent Systems Studio.',
  workflows: ALL_STARTERS.map((starter) => ({
    id: starter.id,
    name: starter.name,
    description: starter.description,
    path: starter.id,
    revision: systemRevision(starter).slice(0, 12),
    ...(ESSAY_STARTERS.includes(starter) ? { group: ESSAY_GROUP } : {}),
  })),
};

const STARTER_REVISIONS = new Map<string, string>(
  ALL_STARTERS.map((s) => [s.id, systemRevision(s)]),
);

export function isUnmodifiedStarter(system: AgentSystem): boolean {
  const expected = STARTER_REVISIONS.get(system.id);
  return Boolean(expected && expected === systemRevision(system));
}

/**
 * Whether a starter is on GitHub exactly as it ships here, going by the revisions the starter
 * repository itself lists (see fetchListedRevisions). Only then does a link to it run this
 * workflow, so only then is the 3-line prompt offered.
 */
export function isPublishedStarter(
  system: AgentSystem,
  listed: Record<string, string> | undefined,
): boolean {
  const revision = listed?.[system.id];
  if (!revision || revision.length < 8) return false;
  return isUnmodifiedStarter(system) && systemRevision(system).startsWith(revision);
}

/** A built-in starter by its ID. A starter has one name; there are no aliases. */
export function findStarter(id: string): AgentSystem | undefined {
  const found = ALL_STARTERS.find((s) => s.id === id);
  return found ? structuredClone(found) : undefined;
}

/**
 * The built-in starter that a workflow loaded from GitHub is a copy of, if any.
 */
export function matchOfficialStarter(
  loaded: { repo: string; ref: string; system: AgentSystem; catalog?: RepoIndex },
  starterRepos: Array<string | undefined> = [DEFAULT_STARTER_REPO],
): AgentSystem | undefined {
  const repo = loaded.repo.trim().toLowerCase();
  const official = starterRepos.some((name) => name?.trim().toLowerCase() === repo);
  if (!official || loaded.ref !== DEFAULT_STARTER_REF) return undefined;
  if (!isUnmodifiedStarter(loaded.system)) return undefined;
  const sameAsBuiltIn = (entry: RepoIndex['workflows'][number]) => {
    const expected = STARTER_REVISIONS.get(entry.id);
    return Boolean(expected && entry.revision && expected.startsWith(entry.revision));
  };
  if (loaded.catalog && !loaded.catalog.workflows.every(sameAsBuiltIn)) return undefined;
  return findStarter(loaded.system.id);
}
