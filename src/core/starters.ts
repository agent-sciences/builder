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
    'Turns a concept into an image by building a list of novel ideas. One agent writes 5 options. For 3 iterations, 3 options are sampled at random with code: from those 5 at first, then from the new options of the iteration before. One agent for each sampled option writes 5 counterfactual options, and a novelty agent adds to the list only the ideas that are very new. Then 3 ideas are sampled from the list and rendered. An independent verifier receives the 5 original options and the 3 rendered images, scores each image by what it adds beyond those options (new relationships, actions or interpretations), and picks the one with the most meaningful novelty as the final image.',
  inputs: [
    {
      id: 'concept',
      name: 'Concept',
      sample: 'A bear taking care of a lighthouse',
      shared: false,
      required: true,
    },
  ],
  outputName: 'Final image, its idea, the verifier’s scores and the novelty list',
  outputStepId: 'verify',
  steps: [
    {
      id: 'seed',
      name: 'Write 5 options',
      inputs: ['$input:concept'],
      outputLabel: '5 options',
      kind: 'single',
      task: 'Write 5 options for a picture of the concept: 5 different ideas, not 5 versions of one. Give each as two to four sentences that someone who has read only the concept would understand, saying what the picture shows, the moment, the viewpoint and the look, concrete enough to render as written and to check an image against. Label them `S1`–`S5`.',
      outputMode: 'single',
    },
    {
      id: 'expand-1',
      name: 'Counterfactuals, iteration 1',
      inputs: ['$input:concept', 'seed'],
      outputLabel: 'New options 1',
      capabilities: ['code-execution'],
      kind: 'map',
      task: '**Coordinator:** sample 3 options from the 5 options uniformly at random with code (for example Python’s `random.sample`), not by choosing and not by asking an agent. If you cannot run code, say so in the execution note. The 3 items are the 3 sampled options, one worker each. Give each worker the concept and its one option, and nothing else. When the workers have returned, label the 15 new options `1.1`–`1.15`, each with the label of the option it came from. **Worker:** write 5 counterfactual options from the option you were given. For each, name one thing that option takes for granted about the concept or the picture, suppose the opposite is true, and write the picture that follows. Overturn a different assumption each time. Put the overturned assumption on one line, then the new option as two to four sentences that someone who has read only the concept would understand, saying what the picture shows, the moment, the viewpoint and the look, concrete enough to render as written and to check an image against.',
      maxItems: 3,
      listInput: 'seed',
    },
    {
      id: 'novelty-1',
      name: 'Novelty list, iteration 1',
      inputs: ['$input:concept', 'seed', 'expand-1'],
      outputLabel: 'Novelty list 1',
      kind: 'single',
      task: '**Coordinator:** give the novelty agent the concept, the list so far (in this iteration, the 5 options from Step 1) and the 15 new options of this iteration with their labels. **Novelty agent:** you keep the novelty list for a search for pictures of the concept. Go through the 15 new options in order and add an option only if it is very new: its central idea, meaning what the picture is of and what makes it different, is one that nothing on the list has, including the options you have just added. A change of style, palette, framing, setting or detail to an idea already on the list is not very new, and neither is the same idea in other words. When in doubt, leave it out. Judge only whether an idea is new, not whether it is good. Return the whole updated list, each entry with its label and its full text unchanged, then one line for each option you left out, naming the entry it was too close to.',
      outputMode: 'single',
    },
    {
      id: 'expand-2',
      name: 'Counterfactuals, iteration 2',
      inputs: ['$input:concept', 'expand-1'],
      outputLabel: 'New options 2',
      capabilities: ['code-execution'],
      kind: 'map',
      task: '**Coordinator:** sample 3 options from the 15 new options of iteration 1 uniformly at random with code (for example Python’s `random.sample`), not by choosing and not by asking an agent. If you cannot run code, say so in the execution note. The 3 items are the 3 sampled options, one worker each. Give each worker the concept and its one option, and nothing else. When the workers have returned, label the 15 new options `2.1`–`2.15`, each with the label of the option it came from. **Worker:** write 5 counterfactual options from the option you were given. For each, name one thing that option takes for granted about the concept or the picture, suppose the opposite is true, and write the picture that follows. Overturn a different assumption each time. Put the overturned assumption on one line, then the new option as two to four sentences that someone who has read only the concept would understand, saying what the picture shows, the moment, the viewpoint and the look, concrete enough to render as written and to check an image against.',
      maxItems: 3,
      listInput: 'expand-1',
    },
    {
      id: 'novelty-2',
      name: 'Novelty list, iteration 2',
      inputs: ['$input:concept', 'novelty-1', 'expand-2'],
      outputLabel: 'Novelty list 2',
      kind: 'single',
      task: '**Coordinator:** give the novelty agent the concept, the list so far (the novelty list from iteration 1) and the 15 new options of this iteration with their labels. **Novelty agent:** you keep the novelty list for a search for pictures of the concept. Go through the 15 new options in order and add an option only if it is very new: its central idea, meaning what the picture is of and what makes it different, is one that nothing on the list has, including the options you have just added. A change of style, palette, framing, setting or detail to an idea already on the list is not very new, and neither is the same idea in other words. When in doubt, leave it out. Judge only whether an idea is new, not whether it is good. Return the whole updated list, each entry with its label and its full text unchanged, then one line for each option you left out, naming the entry it was too close to.',
      outputMode: 'single',
    },
    {
      id: 'expand-3',
      name: 'Counterfactuals, iteration 3',
      inputs: ['$input:concept', 'expand-2'],
      outputLabel: 'New options 3',
      capabilities: ['code-execution'],
      kind: 'map',
      task: '**Coordinator:** sample 3 options from the 15 new options of iteration 2 uniformly at random with code (for example Python’s `random.sample`), not by choosing and not by asking an agent. If you cannot run code, say so in the execution note. The 3 items are the 3 sampled options, one worker each. Give each worker the concept and its one option, and nothing else. When the workers have returned, label the 15 new options `3.1`–`3.15`, each with the label of the option it came from. **Worker:** write 5 counterfactual options from the option you were given. For each, name one thing that option takes for granted about the concept or the picture, suppose the opposite is true, and write the picture that follows. Overturn a different assumption each time. Put the overturned assumption on one line, then the new option as two to four sentences that someone who has read only the concept would understand, saying what the picture shows, the moment, the viewpoint and the look, concrete enough to render as written and to check an image against.',
      maxItems: 3,
      listInput: 'expand-2',
    },
    {
      id: 'novelty-3',
      name: 'Novelty list, iteration 3',
      inputs: ['$input:concept', 'novelty-2', 'expand-3'],
      outputLabel: 'Final novelty list',
      kind: 'single',
      task: '**Coordinator:** give the novelty agent the concept, the list so far (the novelty list from iteration 2) and the 15 new options of this iteration with their labels. **Novelty agent:** you keep the novelty list for a search for pictures of the concept. Go through the 15 new options in order and add an option only if it is very new: its central idea, meaning what the picture is of and what makes it different, is one that nothing on the list has, including the options you have just added. A change of style, palette, framing, setting or detail to an idea already on the list is not very new, and neither is the same idea in other words. When in doubt, leave it out. Judge only whether an idea is new, not whether it is good. Return the whole updated list, each entry with its label and its full text unchanged, then one line for each option you left out, naming the entry it was too close to.',
      outputMode: 'single',
    },
    {
      id: 'render',
      name: 'Sample 3 and render',
      inputs: ['novelty-3'],
      outputLabel: '3 rendered images',
      capabilities: ['image-generation', 'code-execution'],
      executionContext: 'main-session',
      kind: 'single',
      task: 'Sample 3 ideas from the final novelty list uniformly at random with code (for example Python’s `random.sample`), not by choosing and not by asking an agent. If you cannot run code, say so in the execution note. Generate one image for each sampled idea with your image generation tool, using the idea’s own words as the prompt and adding nothing. Show each image with its idea’s label and text. Generate each once: do not regenerate, retouch or re-prompt. Then show the final novelty list with the 3 sampled ideas marked.',
      outputMode: 'single',
    },
    {
      id: 'verify',
      name: 'Verifier picks the final image',
      inputs: ['seed', 'render'],
      outputLabel: 'Final image',
      kind: 'choose',
      task: '**Coordinator:** give the verifier the 5 options from Step 1 and the 3 rendered images, each image with its label only, and nothing else: not the novelty list, not the ideas the images were rendered from, and no opinion of your own. If an image cannot be handed to a subagent, do this step in the main session from those two things alone, and say so in the execution note. **Verifier:** you are an independent verifier: you took no part in writing the ideas or rendering the images. You have the five seed ideas a search for pictures began with, and three images it produced. Look at each image itself and score it from 0 to 10 by what it adds beyond the seeds: a relationship, an action or an interpretation that none of the five seed ideas has. A change of style, palette, framing or detail to a seed idea adds nothing, and neither does how well an image is made. Give each image its score with one or two sentences naming what it adds. Then pick the image with the most meaningful novelty: it is the final image. Return its label, then the three scores with their reasons.',
      keepCount: 1,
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
