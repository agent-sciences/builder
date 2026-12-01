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
  exampleRun: {
    revision: 'af5a18020fd2',
    model: 'Claude Fable 5.2 High',
    mode: '4 fresh subagents (claude.ai Auto)',
    stats: '~4m 09s · 4 subagents',
    output:
      'Every Two Hours\n\n' +
      'By Wednesday night I knew the file by heart. G-417’s collar logs a position every two hours. From the third of September until the afternoon of the eleventh, every fix sat in the huckleberry basins on the far side of the pass, forty kilometres from the cutbank where Dale Pruett was found. Then the points came over the divide in a line, down the Kispiox drainage, and stopped at him.\n\n' +
      'The pathologist’s first estimate was the ninth. It was set aside because my brother told the RCMP he had seen Dale at the landing on the morning of the tenth, strapping a jerry can to the quad. Cal’s morning pushed the death late enough to meet the bear’s arrival. A sow who kills a surveyor gets a helicopter at first light Thursday. A sow who crosses a pass to a two-day-old carcass is doing what I have watched her do for three seasons with moose.\n\n' +
      'So the file cleared her, provided Dale was already dead on the ninth. Provided Cal had seen nobody.\n\n' +
      'I drove out to his trailer with the laptop on the passenger seat. He had the porch light off and the television on with no sound. I told him where she’d been and on which days. “Tell me about the tenth,” I said.\n\n' +
      'He looked at the laptop instead of me. He never asked what a collar could prove. That was when I knew, before he said anything.\n\n' +
      '“They’ve already got their answer,” he said. “Everybody’s settled. It’s a bear, Tess. There’s more of them.”\n\n' +
      '“There’s one of her.”\n\n' +
      '“You lose a file. Batteries die. You told me yourself half those collars quit.”\n\n' +
      'I waited for him to give me a reason I could carry instead, a mix-up of days, a different man at the landing. He picked at the tape on his thumb. He had packed gear for Dale all summer, and I knew he was owed for most of it, because Mom had been covering his pad rent.\n\n' +
      '“You could just not,” he said. “That’s all I’m asking. You don’t have to do anything.”\n\n' +
      'I said I’d see him, which was what we always said.\n\n' +
      'I didn’t go home. I parked behind the conservation office, where the wifi reaches the lot, and sat with the heater ticking. At four I attached the file and wrote three sentences to the conservation officer and the constable: the dates, the distance, and that the first estimate should be looked at again alongside the statement that replaced it. I did not write my brother’s name. I didn’t need to. I pressed send and watched the bar fill.\n\n' +
      'I kept the laptop open on my knees and waited. At 5:40 the sky over the ridge was the grey of a dishrag and the reply came in, one line. Flight stood down pending review. I shut the lid and found I’d had one hand on the wheel the whole time, parked.\n\n' +
      'It took six days. Cal told them he and Dale had argued over wages on the ninth, at the top of the cutbank, that Dale stepped back and went over, that he looked down for a while and then drove to town and made up a morning. They charged him. I heard it from the constable. My mother has not picked up since. I call each Sunday and let the phone ring its full count before the machine takes it.\n\n' +
      'G-417 denned in November on a north slope above the basins. Not one fix that autumn, or after she came out in spring, fell within ten kilometres of a road.\n\n' +
      'The collar is built to drop off on a date. In July it did, and sent its mortality tone, which means only that it has stopped moving. I hiked in alone, nine hours, and found it in the fireweed with the bolt blown clean and a few guard hairs still caught under the housing. I picked the hairs out and put them in my shirt pocket. The collar I carried down in both hands, every two hours of it.',
    note: 'Genuine recorded run (n = 1, 2026-12-01) on Topic: "A bear". All 4 steps ran in separate fresh subagents; the web UI does not export intermediate subagent transcripts.',
  },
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
  exampleRun: {
    revision: '6ba14d41e7a5',
    model: 'Claude Fable 5.2 High',
    mode: '5 fresh subagents (claude.ai Auto)',
    stats: '~1m 55s · 5 subagents · ACCEPT pass 1',
    output:
      'The independent check returned ACCEPT on the first pass, so no retry was needed.\n\n' +
      '### Decisions\n' +
      '- Tuesday hours extend from 5 PM to 7 PM, starting July 8. This was agreed by assent, not stated as a formal decision: Maya asked it as a question, Devon and Priya confirmed, and Maya closed with “Great.”\n' +
      '  - Maya: “First item: Tuesday evening hours. Can we extend from 5 PM to 7 PM starting July 8?”\n' +
      '  - Devon: “Front desk can cover Tuesdays until 7 PM starting July 8.”\n' +
      '  - Priya: “Works for nursing too.”\n' +
      '- Saturday mornings are on hold, to be revisited after two weeks. The pilot was neither approved nor rejected.\n' +
      '  - Maya: “Fair point. Let us hold off on Saturdays and revisit after two weeks.”\n\n' +
      '### Action items\n' +
      '| Item | Owner | Due date | Quote |\n' +
      '| --- | --- | --- | --- |\n' +
      '| Update online booking slots (Priya’s own commitment, not a group decision) | Priya | July 2 | Priya: “I will update online booking slots by July 2.” |\n' +
      '| Cover the front desk on Tuesdays until 7 PM | Front desk (stated by Devon; no individual named) | TBD (coverage starts July 8, which is a start date, not a deadline) | Devon: “Front desk can cover Tuesdays until 7 PM starting July 8.” |\n' +
      '| Draft a bilingual Spanish/English flyer for the waiting room (need stated, nobody took it on) | Unassigned | TBD | Maya: “Someone also needs to draft a bilingual Spanish/English flyer for the waiting room.” |\n' +
      '| Revisit the Saturday question | Unassigned | TBD (“after two weeks”; no calendar date or start point given) | Maya: “Let us hold off on Saturdays and revisit after two weeks.” |\n\n' +
      '### Open questions\n' +
      '- Whether to pilot Saturday mornings in August. Deferred, not decided. The August timing appears only in Devon’s question, and he says nothing in the transcript after Priya’s objection.\n' +
      '  - Devon: “Second item—should we pilot Saturday mornings in August?”\n' +
      '- Nursing overtime if Saturdays are added. Priya raised this risk and it is the reason for the hold; it is not resolved.\n' +
      '  - Priya: “I am worried about nursing overtime.”\n' +
      '- Whether a review of the first two Tuesdays was actually adopted, and who would run it. Priya asked for it. Maya’s reply accepts the concern but explicitly confirms only the hold and a revisit “after two weeks”, so the review can be read as implied or as not agreed.\n' +
      '  - Priya: “Can we review the first two Tuesdays first?”\n' +
      '  - Maya: “Fair point. Let us hold off on Saturdays and revisit after two weeks.”\n' +
      '- When “after two weeks” falls. The transcript does not say when the two weeks start, and nobody was named to bring the topic back.\n' +
      '- Who drafts the bilingual flyer, and by when. Maya said “Someone”; nobody volunteered and no date was mentioned.\n\n' +
      '### Verification summary\n' +
      '- Quotes: all are verbatim from the transcript; two are exact substrings of a longer line.\n' +
      '- Owners and dates: none were invented. The flyer and the Saturday revisit are marked Unassigned/TBD.\n' +
      '- Disagreement preserved: Priya’s overtime concern and the unsettled status of the “first two Tuesdays” review are kept as open, not folded into the decision.\n' +
      '- Weakest item: the front-desk row. Devon’s “can cover” confirms capacity more than it assigns a task, and the owner is a function, not a person. The evaluator passed it because the row says so and adds nothing beyond the transcript.',
    note: 'Genuine recorded run (n = 1, 2026-12-01) on the sample clinic transcript. Step 1 ran 3 isolated subagents in parallel; Steps 2 and 3 ran in fresh subagents.',
  },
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
  exampleRun: {
    revision: '94a7ff74f4d3',
    model: 'ChatGPT GPT-6.2 Astra Extra High',
    mode: '5 fresh subagents + main session (ChatGPT Work)',
    stats: '~2m 42s · 5 subagents + image · ACCEPT pass 1',
    output:
      '[Generated image "The Evening Watch" rendered inline in ChatGPT Work]\n\n' +
      'The Evening Watch\n\n' +
      'An open lighthouse window frames the bear keeper just as the wick catches, close enough to see the crooked stitches in its moss-green cuff. Watercolor washes carry the slate-blue sea into lilac dusk, while touches of amber gouache catch on the worn brass wheel and the keeper’s nose.',
    note: 'Genuine recorded run (n = 1, 2026-12-01) in ChatGPT Work. 3 parallel pitch subagents, 1 selector subagent, and 1 outside check subagent (ACCEPT on pass 1), then main-session image render.',
  },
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
  exampleRun: {
    revision: 'b0cfd6663661',
    model: 'Claude Fable 5.2 High',
    mode: '13 fresh subagents (claude.ai Auto)',
    stats: '~13m 20s · 13 subagents · ACCEPT pass 1',
    output:
      'Verdict: ACCEPT on the first pass, so no retry was needed. The only solutions are f(x) = x and f(x) = −x.\n\n' +
      '### Verified proof\n\n' +
      'Write P(x, y) for the statement f(x + f(y)) = f(x) + y, and let b = f(0), k = f(1).\n\n' +
      'Necessity. Assume P(x, y) holds for all integers x, y.\n' +
      '1. Identity for f∘f. P(0, y) gives f(f(y)) = b + y for all y.\n' +
      '2. Injectivity. If f(u) = f(v), then f(f(u)) = f(f(v)), so b + u = b + v and u = v. This does not use b = 0, so the next step is not circular.\n' +
      '3. f(0) = 0. P(0, 0) gives f(f(0)) = f(0). By injectivity, f(0) = 0, so b = 0.\n' +
      '4. Involution. Step 1 becomes f(f(y)) = y for all y.\n' +
      '5. Additivity. P(x, f(y)) gives f(x + f(f(y))) = f(x) + f(y), which is f(x + y) = f(x) + f(y) for all integers x, y. No surjectivity is needed, because y itself ranges over all of Z.\n' +
      '6. Linearity, f(n) = kn for every integer n:\n' +
      '   - n = 0: f(0) = 0.\n' +
      '   - n > 0: by induction, f(n + 1) = f(n) + f(1) = kn + k.\n' +
      '   - n < 0: f(n) + f(−n) = f(0) = 0, so f(n) = −f(−n) = kn.\n' +
      '7. k = ±1. Step 4 at y = 1 gives f(k) = 1, and step 6 at n = k gives f(k) = k². So k² = 1, and since Z has no zero divisors, k = 1 or k = −1.\n\n' +
      'Sufficiency.\n' +
      '- f(x) = x: both sides equal x + y.\n' +
      '- f(x) = −x: the left side is f(x − y) = −x + y, and the right side is −x + y.\n\n' +
      'The two functions differ at x = 1, so there are exactly two solutions. ∎\n\n' +
      '### Verification summary\n' +
      '- Explore: all three explorers independently proposed the same two functions and tested f(0) = 0 and additivity.\n' +
      '- Prove: all four members ended both rounds with no objection to the answer or any step.\n' +
      '- Judge: re-derived every step by hand (including induction in both directions and the converse check) and found no gaps, while noting minor commentary errata (the Z vs. Z/nZ separation is step 7, not step 6).',
    note: 'Genuine recorded run (n = 1, 2026-12-01) of this simplified teaching starter (3 explorers + 4×2 team rounds + synthesizer + judge). Published ArXivMath results (35% → 78%) used the full archive + per-candidate team research system.',
  },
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
  exampleRun: {
    revision: 'bddb7579452c',
    model: 'Claude Fable 5.2 High',
    mode: 'Subagents + counterfactual retry (claude.ai Auto)',
    stats: '~14m · REJECT pass 1 → ACCEPT pass 2',
    output:
      'Verdict: ACCEPT on the second pass. The first verification rejected the review with six objections; the review below is the revised version, which a fresh second verifier accepted.\n\n' +
      '### Blocking issues\n' +
      '1. **Gift-card hold is shorter than the draft’s own scoring bound, with no revocation path stated (R1, R2, R3):** Promises “run fraud scoring asynchronously within 30 seconds” while “holding email delivery for 5 seconds while fraud runs”. Does not specify whether the hold releases on a timer or verdict, whether codes can be deactivated after delivery, or whether codes appear on the confirmation page/account.\n' +
      '2. **150ms p99 target is unsupported, and the retained retry loop exceeds it alone (R1, R2, R3):** No baseline end-to-end p99 or component breakdown; percentiles do not subtract; “3x automatic retry loop (with 60ms timeout per attempt)” hits 180ms (or 240ms if 3 retries after first attempt) before backoff or processor latency.\n' +
      '3. **Physical-goods safety relies on an undefined deadline, cutoff, and failure path (R1, R2, R3):** “within 30 seconds” has no SLA/percentile definition; no scorer-down or backlog behavior (hold vs. release vs. cancel); “before fulfillment” omits the first irreversible step (warehouse release, label purchase, same-day/pickup orders).\n' +
      '4. **Retry safety and 99.99% availability claim are unsupported (R1, R2, R3):** No idempotency specification for timed-out charges; 99.99% under 3 independent attempts requires ≤4.64% per-attempt failure, which collapses under correlated slowdowns while ~3× multiplying processor load; draft omits whether fraud currently runs before or after the processor call.\n' +
      '5. **Cost side of the trade is missing (R2, R3, R1):** No fraud/flag/false-positive rates, refund-failure or chargeback handling, authorize-vs-capture distinction, or card-testing exposure.\n\n' +
      '### Concrete recommendations\n' +
      '1. Add an end-to-end p50/p99/p99.9 latency budget by component and state the exact order of fraud check vs. processor call.\n' +
      '2. Reconcile 150ms, 60ms × attempts, 5s, and 30s in one table; specify retry count, backoff, and idempotency keys.\n' +
      '3. Gate digital gift-card release on the fraud verdict (not a 5s timer) across all delivery channels, and document whether issued codes can be revoked.\n' +
      '4. Define an explicit pending-fraud order state checked before the first irreversible fulfillment step, plus late-scoring/outage behavior.\n' +
      '5. Evaluate authorize-now / capture-after-verdict (void vs. refund) and compare simpler alternatives (hard deadline fallback, parallel check, pre-submit scoring, fast sync rules + async heavy model, or fixing fraud tail latency).\n\n' +
      '### Open tensions\n' +
      '- **Is removing sync fraud necessary?** R1 argues 220ms > 150ms shows necessity; R3 argues 90ms median means a tail deadline suffices; R2 notes post-change p99 cannot be computed without the full latency distribution.\n' +
      '- **Repair this design or switch approach?** R1/R2 ask for definitions, data, and failure paths; R3 argues optimistic approval exposes 100% of orders to post-approval reversal.\n' +
      '- **Retry loop vs. hedged request:** R3 favors an overall deadline + hedged request, but synthesis flags that concurrent payment calls recreate the duplicate-authorization risk (or collapse under shared idempotency keys) and still amplify load during slowdowns.\n' +
      '- **Fail closed vs. fail open on scorer outage:** R2/R3 lean fail-closed against attacker-induced backlogs, but no reviewer quantified the customer delay cost.\n\n' +
      '### Verification summary\n' +
      '- Exact substring check matched all 33 quoted passages (25 distinct) against the draft; arithmetic and 400k-request Monte Carlo simulations reproduced every quantitative claim.\n' +
      '- Pass 1 (`REJECT`) caught 6 flaws in the first synthesis (unconditional assumptions about fraud-check ordering and gift-card irrecoverability, unsupported tail-cause inference, a false “only alternative” claim, and unflagged weaknesses in parallel execution and hedging); all 6 were fixed and verified by a fresh Pass 2 evaluator (`ACCEPT`).',
    note: 'Genuine recorded run (n = 1, 2026-12-01, condensed for readability). Counterfactual check triggered a live retry (REJECT pass 1 → ACCEPT pass 2).',
  },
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
