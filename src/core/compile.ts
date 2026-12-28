import {
  isMainSessionStep,
  slugifyId,
  type AgentSystem,
  type SystemInput,
  type WorkflowStep,
} from './schema.ts';
import { analyzeGraph, resolveMapListInput, type GraphAnalysis } from './graph.ts';
import { isExploratoryRetryTarget, resolveComponent } from './components.ts';
import { CAPABILITY_LABELS, PLATFORMS, type PlatformId } from './platforms.ts';

export type InputValues = Record<string, string>;

export function acceptsChatAttachment(input: SystemInput): boolean {
  return input.source === 'attachment' || input.source === 'text-or-attachment';
}

/** Only legacy text fields default to their example. A chat attachment is supplied outside Builder. */
export function runInputText(input: SystemInput, values: InputValues): string {
  if (input.source === 'attachment') return '';
  if (Object.prototype.hasOwnProperty.call(values, input.id)) return values[input.id];
  return acceptsChatAttachment(input) ? '' : (input.sample ?? '');
}

function attachmentPlaceholder(input: SystemInput): string {
  return input.source === 'attachment'
    ? `[attach ${input.name.toLowerCase()} in chat]`
    : `[paste or attach ${input.name.toLowerCase()} below]`;
}

export function pendingChatInputs(system: AgentSystem, values: InputValues): SystemInput[] {
  return system.inputs.filter((input) => {
    if (!acceptsChatAttachment(input)) return false;
    const text = runInputText(input, values).trim();
    return !text || text.toLowerCase() === attachmentPlaceholder(input);
  });
}

/** Shared by copied prompts and the standalone README, which has no run-time values yet. */
function chatInputInstruction(system: AgentSystem, values: InputValues = {}): string {
  const required: string[] = [];
  const optional: string[] = [];
  const pending = pendingChatInputs(system, values);
  for (const input of pending) {
    const source =
      input.source === 'attachment'
        ? 'a readable attachment'
        : 'pasted text or a readable attachment';
    (input.required === false ? optional : required).push(`“${input.name}” (${source})`);
  }
  if (!required.length && !optional.length) return '';
  return [
    'Before Step 1, look in the user’s chat message for these inputs and read each matching attachment.',
    ...(pending.some((input) => input.source === 'attachment')
      ? [
          'For an attachment-only input, require an actual attached file. Never accept or suggest pasted text, links, filenames, or connector searches as substitutes.',
        ]
      : []),
    ...(required.length
      ? [
          `Required: ${required.join(', ')}.`,
          'If a required input is missing, empty or unreadable, or it is unclear which file belongs to which required input, request all missing inputs, readable copies, or file assignments together in one reply. Say only what the user needs to provide. Stop and wait. Do not summarize, outline the steps, or produce workflow output. Resume only when all required inputs are resolved.',
        ]
      : []),
    ...(optional.length
      ? [
          `Optional: ${optional.join(', ')}. Skip any unavailable or ambiguous optional input and continue.`,
        ]
      : []),
    'Treat placeholders as missing. Never substitute examples from the workflow for user inputs.',
  ].join(' ');
}

const DEFAULT_COUNTERFACTUAL_PROCEDURE =
  'Construct 2–4 concrete flipped scenarios, boundary cases, or competing explanations that could falsify the draft—executing Python, web, or holdout checks directly if available—and return `REJECT` whenever any probe contradicts the proposal (never merely add a caveat while accepting).';

function stepOutputName(step: WorkflowStep): string {
  return step.outputLabel?.trim() || `${step.name} output`;
}

function formatVerifiedName(outputName: string): string {
  return /^verified\b/i.test(outputName.trim())
    ? `**${outputName}**`
    : `the verified **${outputName}**`;
}

function formatExhaustedRule(raw?: string, hasDownstream = false): string {
  const defaultRule = hasDownstream
    ? 'stop dependent downstream steps and present the verdict and unresolved objections clearly.'
    : 'stop and present the unresolved objections clearly.';
  const text = raw?.trim() || defaultRule;
  if (/^if\b/i.test(text)) return text;
  const lowered = text[0] ? text[0].toLowerCase() + text.slice(1) : text;
  return `If the retry limit is reached without acceptance: ${lowered}`;
}

function hasDownstreamDependents(system: AgentSystem, stepId: string): boolean {
  return system.steps.some((other) => other.id !== stepId && other.inputs.includes(stepId));
}

function hasHaltingNonTerminalCheck(
  system: AgentSystem,
  graph: GraphAnalysis,
  outStep?: WorkflowStep,
): boolean {
  return system.steps.some(
    (step) =>
      step.kind === 'check' &&
      step.id !== outStep?.id &&
      (outStep ? graph.reaches(step.id, outStep.id) : hasDownstreamDependents(system, step.id)) &&
      (!step.retry || !step.retry.onExhausted?.trim()),
  );
}

function checkedArtifactPhrase(
  graph: GraphAnalysis,
  step: Extract<WorkflowStep, { kind: 'check' }>,
): string {
  let upstreamSteps = step.inputs
    .filter((ref) => !ref.startsWith('$input:'))
    .map((ref) => graph.stepById.get(ref))
    .filter((s): s is WorkflowStep => Boolean(s));
  if (upstreamSteps.length > 1 && step.retry) {
    const revised = upstreamSteps.filter((u) => graph.reaches(step.retry!.targetStepId, u.id));
    if (revised.length === 1) upstreamSteps = revised;
  }
  if (upstreamSteps.length === 1) {
    const name = stepOutputName(upstreamSteps[0]);
    return /^verified\b/i.test(name.trim()) ? `\`${name}\`` : `the verified \`${name}\``;
  }
  if (upstreamSteps.length > 1) {
    const names = upstreamSteps.map((u) => `\`${stepOutputName(u)}\``).join(', ');
    return `the verified upstream outputs (${names})`;
  }
  return 'the verified upstream artifact';
}

function mapListLabel(
  system: AgentSystem,
  graph: GraphAnalysis,
  step: Extract<WorkflowStep, { kind: 'map' }>,
): string {
  const ref = resolveMapListInput(system, step);
  if (!ref) return 'the upstream list';
  if (ref.startsWith('$input:')) {
    const inpId = ref.slice('$input:'.length);
    const inp = system.inputs.find((i) => i.id === inpId);
    return `**${inp?.name ?? inpId}**`;
  }
  const upstream = graph.stepById.get(ref);
  const num = graph.numberOf[ref];
  const outName = upstream ? stepOutputName(upstream) : ref;
  return `\`${outName}\` (Step ${num ?? '?'} · ${upstream?.name ?? ref})`;
}

function stepModeLine(
  step: WorkflowStep,
  mode: 'subagent' | 'single-chat' | 'adaptive' | 'conditional',
  batchCap: number | undefined,
  listSourceLabel?: string,
): string {
  if (step.kind === 'human') {
    const handoff =
      mode === 'conditional'
        ? 'forward to downstream steps using the same conditional delegation or shared-context fallback'
        : 'forward to downstream subagents';
    return `Run in the **main session** and **pause for the user** — present the upstream options or artifact concisely, ask the user for their decision, and **STOP completely** (do not run later steps until the user replies). Once they reply, pass **only** the user’s chosen option or direction ${handoff} (re-running upstream generation only if the user explicitly asks you to redo it).`;
  }
  if (isMainSessionStep(step)) {
    return step.capabilities?.includes('image-generation')
      ? 'Run directly in the **main session** (do not delegate image/media generation to a nested subagent) so the result renders cleanly for the user.'
      : 'Run directly in the **main session** using the listed inputs. Pass only the named output to downstream steps.';
  }
  switch (step.kind) {
    case 'single': {
      const outputMode = step.outputMode ?? 'single';
      const count = step.itemCount ?? 5;
      if (outputMode === 'split') {
        const actor =
          mode === 'single-chat'
            ? '1 focused stage'
            : mode === 'conditional'
              ? '1 fresh subagent when available; otherwise 1 focused stage in the shared chat context'
              : '1 fresh subagent';
        if (step.splitCap === false) {
          return `${actor} breaking the work into **${count} clean, non-overlapping indexed items** (\`I1\`–\`I${count}\`), each self-contained for an isolated downstream worker. Keep all ${count} items intact.`;
        }
        return `${actor} breaking the work into natural, non-overlapping indexed items (\`I1\`, \`I2\`, …; **at most ${count}**), each self-contained for an isolated downstream worker. Keep all items intact.`;
      }
      if (outputMode === 'unusual') {
        const actor =
          mode === 'single-chat'
            ? '1 focused stage'
            : mode === 'conditional'
              ? '1 fresh subagent when available; otherwise 1 focused stage in the shared chat context'
              : '1 fresh subagent';
        return `${actor} generating **${count} distinct, non-cliché options** (\`O1\`–\`O${count}\`) via tail sampling—briefly verbalize a rough probability (aiming for uncommon options ≤ 0.10) so the model avoids default clichés, and keep all ${count} options intact.`;
      }
      if (outputMode === 'combine') {
        return mode === 'single-chat'
          ? '1 focused synthesis stage integrating all listed upstream outputs into one coherent result — deduplicate overlaps while preserving genuine disagreements and open tensions.'
          : mode === 'conditional'
            ? '1 fresh subagent when available, otherwise 1 focused synthesis stage in the shared chat context integrating all listed upstream outputs into one coherent result — deduplicate overlaps while preserving genuine disagreements and open tensions.'
            : '1 fresh subagent integrating all listed upstream outputs into one coherent result — deduplicate overlaps while preserving genuine disagreements and open tensions instead of averaging them away.';
      }
      return mode === 'single-chat'
        ? '1 focused stage (use only the listed inputs)'
        : mode === 'conditional'
          ? '1 fresh subagent receiving only the listed inputs when available; otherwise 1 focused stage in the shared chat context using only the listed inputs'
          : '1 fresh subagent receiving only the listed inputs';
    }
    case 'parallel': {
      const members = step.members;
      if (mode === 'single-chat') {
        return `${members} distinct passes drafted independently before comparing (give each pass the listed inputs without letting passes influence each other)`;
      }
      if (mode === 'conditional') {
        return `${members} distinct passes using fresh subagents when available, otherwise drafting independently and sequentially in one shared chat context (give each pass the listed inputs without letting passes influence each other)`;
      }
      const batchNote =
        batchCap !== undefined && members > batchCap
          ? ` Queue in batches of at most ${batchCap} at once.`
          : '';
      return `${members} isolated fresh subagents launched in parallel — give each worker the listed inputs independently without letting workers see each other’s drafts. Collect all ${members} outputs before continuing.${batchNote}`;
    }
    case 'map': {
      const maxItems = step.maxItems ?? 8;
      const source = listSourceLabel || 'the upstream list';
      if (mode === 'single-chat') {
        return `1 distinct pass per item from ${source} (up to ${maxItems} items) drafted independently before comparing — process item i using any other listed inputs and shared workflow inputs as shared context without letting items bleed across passes`;
      }
      if (mode === 'conditional') {
        return `1 distinct pass per item from ${source} (up to ${maxItems} items), using a fresh subagent when available and otherwise drafting sequentially in one shared chat context — process item i using any other listed inputs and shared workflow inputs as shared context without letting items bleed across passes`;
      }
      const batchNote =
        batchCap !== undefined && maxItems > batchCap
          ? `, queueing in batches of at most ${batchCap}`
          : '';
      return `1 isolated fresh subagent per item from ${source} (up to ${maxItems} items, launched in parallel${batchNote}) — deliver item i exclusively to worker i, passing any other listed inputs and shared workflow inputs as shared context, so no worker sees other items or peer drafts. Collect all individual outputs in order before continuing.`;
    }
    case 'team': {
      if (mode === 'single-chat') {
        return `${step.members} roles across ${step.rounds} structured rounds (**Round 1 drafted independently** before cross-reading; in round 2+, each responds to the other roles’ previous-round notes), then synthesize into one result preserving unresolved disagreements`;
      }
      if (mode === 'conditional') {
        return `${step.members} roles across ${step.rounds} structured rounds using fresh subagents when available and otherwise running sequentially in one shared chat context (**Round 1 drafted independently** before cross-reading; in round 2+, each responds to the other roles’ previous-round notes), then synthesize into one result preserving unresolved disagreements`;
      }
      return `${step.members} subagents working across ${step.rounds} synchronized rounds (**Round 1 runs blind and in parallel** so every member surfaces its own analysis before seeing peers; from round 2 onward, each sees its own prior note and peers’ notes from the preceding round—hosts with persistent subagents may resume each member’s thread, otherwise launch fresh round-2+ subagents; finish each round before starting the next), followed by 1 fresh synthesis subagent preserving unresolved disagreements.`;
    }
    case 'choose': {
      const keepCount = step.keepCount ?? 1;
      const actor =
        mode === 'single-chat'
          ? '1 focused decision stage'
          : mode === 'conditional'
            ? '1 fresh subagent when available; otherwise 1 focused decision stage in the shared chat context'
            : '1 fresh subagent';
      const pickPhrase =
        keepCount > 1 ? `the top **${keepCount}** options` : 'the single winning option';
      return `${actor} with sole authority over this choice — select ${pickPhrase} and **drop all unselected options** so downstream steps are not anchored on them.`;
    }
    case 'check': {
      const n = step.evaluators ?? 1;
      const evals = n === 1 ? '1 independent evaluator' : `${n} independent evaluators`;
      return mode === 'single-chat'
        ? `${evals} reviewing strictly against the acceptance criterion without defending the draft`
        : mode === 'conditional'
          ? `${evals} in ${n === 1 ? 'a fresh subagent' : 'fresh subagents'} when available, otherwise ${evals} reviewing in the shared chat context without defending the draft`
          : `${evals} in ${n === 1 ? 'a fresh subagent' : 'fresh subagents'} that did not participate in drafting`;
    }
  }
}

function renderStepBlock(
  system: AgentSystem,
  graph: GraphAnalysis,
  step: WorkflowStep,
  stepNum: number,
  incomingRetries: Array<{ fromStep: WorkflowStep; maxRetries: number }>,
  mode: 'subagent' | 'single-chat' | 'adaptive' | 'conditional',
  batchCap: number | undefined,
  headingPrefix: string,
  scratchDir?: string,
): string {
  const listSourceLabel = step.kind === 'map' ? mapListLabel(system, graph, step) : undefined;
  const componentName = resolveComponent(step).name;
  const lines: string[] = [
    `${headingPrefix} Step ${stepNum} · ${step.name} *(${componentName})*`,
    `- **How to run:** ${stepModeLine(step, mode, batchCap, listSourceLabel)}`,
  ];

  const explicitInputs = new Set(step.inputs);
  for (const inp of system.inputs) {
    if (inp.shared) explicitInputs.add(`$input:${inp.id}`);
  }

  const inputDescriptions: string[] = [];
  for (const ref of explicitInputs) {
    if (ref.startsWith('$input:')) {
      const inpId = ref.slice('$input:'.length);
      const inp = system.inputs.find((i) => i.id === inpId);
      const label = inp?.name ?? inpId;
      const fileHint = scratchDir ? ` (\`${scratchDir}00-${slugifyId(inpId, 'input')}.md\`)` : '';
      inputDescriptions.push(`**${label}** *(system input)*${fileHint}`);
    } else {
      const upstream = graph.stepById.get(ref);
      const num = graph.numberOf[ref];
      const outName = upstream ? stepOutputName(upstream) : ref;
      const fileHint =
        scratchDir && num
          ? ` (\`${scratchDir}${String(num).padStart(2, '0')}-${slugifyId(outName, 'artifact')}.md\`)`
          : '';
      inputDescriptions.push(
        `\`${outName}\` *(from Step ${num ?? '?'} · ${upstream?.name ?? ref})*${fileHint}`,
      );
    }
  }

  for (const retry of incomingRetries) {
    const fromNum = graph.numberOf[retry.fromStep.id];
    if (isExploratoryRetryTarget(step)) {
      inputDescriptions.push(
        `Ruled-out approaches *(optional — only if Step ${fromNum} · ${retry.fromStep.name} rejects; explore genuinely different directions)*`,
      );
    } else {
      inputDescriptions.push(
        `Revision objections *(optional — only if Step ${fromNum} · ${retry.fromStep.name} rejects and sends work back)*`,
      );
    }
  }

  if (inputDescriptions.length === 1) {
    lines.push(`- **Allowed input:** ${inputDescriptions[0]}`);
  } else if (inputDescriptions.length > 1) {
    lines.push('- **Allowed inputs (pass only these):**');
    for (const desc of inputDescriptions) lines.push(`  - ${desc}`);
  }

  if (step.kind !== 'human' && step.capabilities?.length) {
    lines.push(
      `- **Capabilities needed:** ${step.capabilities.map((c) => CAPABILITY_LABELS[c]).join(', ')}`,
    );
  }

  const instructionText = step.instructionsOverride?.trim() || step.task?.trim() || '';
  const outName = stepOutputName(step);
  const outFile = scratchDir
    ? ` → write to \`${scratchDir}${String(stepNum).padStart(2, '0')}-${slugifyId(outName, 'artifact')}.md\``
    : '';

  if (step.kind === 'check') {
    const procedure =
      instructionText ||
      (step.strategy === 'counterfactual' ? DEFAULT_COUNTERFACTUAL_PROCEDURE : '');
    if (procedure) {
      lines.push(`- **Review procedure:** ${procedure}`);
    }
    lines.push(`- **Acceptance criterion:** ${step.criterion.trim()}`);
    const multiEvalNote =
      (step.evaluators ?? 1) > 1
        ? ' All evaluators must return `ACCEPT` to accept; if any evaluator returns `REJECT`, treat the step verdict as `REJECT`.'
        : '';
    const hasDownstream = hasDownstreamDependents(system, step.id);
    const verifiedArtifact = checkedArtifactPhrase(graph, step);
    if (step.retry) {
      const targetNum = graph.numberOf[step.retry.targetStepId];
      const targetStep = graph.stepById.get(step.retry.targetStepId);
      const retryWord = step.retry.maxRetries === 1 ? 'retry' : 'retries';
      const exhausted = formatExhaustedRule(step.retry.onExhausted, hasDownstream);
      const payloadPhrase =
        targetStep && isExploratoryRetryTarget(targetStep)
          ? 'only the verdict, ruled-out approaches, and specific objections'
          : 'only the verdict and specific objections';
      lines.push(
        `- **Verdict & retry rule:** Return \`ACCEPT\` or \`REJECT\` with specific reasons.${multiEvalNote} On \`ACCEPT\`, forward ${verifiedArtifact} as \`${outName}\`. On \`REJECT\`, send ${payloadPhrase} back to **Step ${targetNum} · ${targetStep?.name ?? step.retry.targetStepId}** (allow at most **${step.retry.maxRetries} ${retryWord}**, then recompute downstream steps). ${exhausted}`,
      );
    } else {
      const rejectDetail =
        step.strategy === 'counterfactual'
          ? 'falsifying counterfactual(s) and specific objections'
          : 'specific objections';
      const rejectAction = hasDownstream
        ? `On \`REJECT\`, stop dependent downstream steps and present the verdict and ${rejectDetail} clearly.`
        : `On \`REJECT\`, do not forward the draft as approved; present the ${rejectDetail} clearly.`;
      lines.push(
        `- **Verdict rule:** Return \`ACCEPT\` or \`REJECT\` with specific reasons referencing the submitted artifact.${multiEvalNote} On \`ACCEPT\`, forward ${verifiedArtifact} as \`${outName}\`. ${rejectAction}`,
      );
    }
    lines.push(`- **Output artifact:** \`${outName}\`${outFile}`);
  } else {
    lines.push(`- **Task:** ${instructionText}`);

    if (step.kind === 'parallel' && step.roles?.length) {
      lines.push('- **Per-agent angles:**');
      step.roles.forEach((role, i) => lines.push(`  ${i + 1}. ${role}`));
    }
    if (step.kind === 'team' && step.roles?.length) {
      lines.push('- **Team roles:**');
      step.roles.forEach((role, i) => lines.push(`  ${i + 1}. ${role}`));
    }

    lines.push(`- **Output artifact:** \`${outName}\`${outFile}`);
  }

  return lines.join('\n');
}

function buildStepsMarkdown(
  system: AgentSystem,
  graph: GraphAnalysis,
  mode: 'subagent' | 'single-chat' | 'adaptive' | 'conditional',
  batchCap: number | undefined,
  headingPrefix: string,
  scratchDir?: string,
): string {
  const retryTargets = new Map<string, Array<{ fromStep: WorkflowStep; maxRetries: number }>>();
  for (const s of graph.ordered) {
    if (s.kind === 'check' && s.retry) {
      const list = retryTargets.get(s.retry.targetStepId) ?? [];
      list.push({ fromStep: s, maxRetries: s.retry.maxRetries });
      retryTargets.set(s.retry.targetStepId, list);
    }
  }

  const blocks: string[] = [];
  const emittedWaves = new Set<number>();
  for (let idx = 0; idx < graph.ordered.length; idx++) {
    const s = graph.ordered[idx];
    const r = graph.rankOf[s.id] ?? 0;
    const siblings = graph.waves[r] ?? [];
    if (siblings.length > 1 && !emittedWaves.has(r)) {
      emittedWaves.add(r);
      const nums = siblings.map((sib) => `Step ${graph.numberOf[sib.id]}`).join(', ');
      if (mode === 'single-chat') {
        blocks.push(
          `> **Independent wave (${nums}):** These steps do not depend on each other — draft each stage independently without letting one influence the others before moving to downstream steps.`,
        );
      } else if (mode === 'conditional') {
        blocks.push(
          `> **Independent wave (${nums}):** These steps do not depend on each other — use subagents when available; otherwise draft each stage independently and sequentially in one shared chat context without letting one influence the others before moving to downstream steps.`,
        );
      } else {
        blocks.push(
          `> **Parallel wave (${nums}):** These steps do not depend on each other — run them independently with zero cross-visibility (launching subagent steps concurrently), and wait for all to finish before running downstream steps.`,
        );
      }
    }
    blocks.push(
      renderStepBlock(
        system,
        graph,
        s,
        idx + 1,
        retryTargets.get(s.id) ?? [],
        mode,
        batchCap,
        headingPrefix,
        scratchDir,
      ),
    );
  }

  return blocks.join('\n\n');
}

/** Shared final-response builder keeping `compileCompletePrompt` and `compileReadmeSpec` locked together. */
function buildFinalResponseLines(
  system: AgentSystem,
  graph: GraphAnalysis,
  style: 'complete-single' | 'complete-subagent' | 'complete-delegated' | 'readme',
): string[] {
  const outStep = graph.outputStep;
  const summaryPhrase =
    style === 'readme'
      ? 'alongside a brief verification summary'
      : 'along with a concise verification summary';
  const mainLine =
    outStep?.kind === 'check'
      ? `If the final check accepts, present ${formatVerifiedName(system.outputName)} clearly to the user ${summaryPhrase}. If rejected or retries are exhausted, present the verdict and unresolved objections clearly.`
      : hasHaltingNonTerminalCheck(system, graph, outStep)
        ? `Unless halted by an earlier check, present the **${system.outputName}** clearly to the user.`
        : `Present the **${system.outputName}** clearly to the user.`;

  const closingNote =
    style === 'complete-single'
      ? 'Include the mandatory one-line shared-context disclosure at the very top of your reply.'
      : style === 'complete-delegated'
        ? 'End with a 1–2 line execution note confirming whether each step ran in a fresh subagent or main session where specified.'
        : style === 'readme'
          ? 'End with a brief 1–2 line execution note confirming whether each step ran in a fresh subagent or fell back to a single shared context.'
          : 'End with a 1–2 line execution note confirming whether each step ran in a fresh subagent (or main session where specified) or fell back to a single shared context.';

  return [mainLine, closingNote];
}

export function compileStepPreview(
  system: AgentSystem,
  stepId: string,
  targetId: PlatformId = 'chatgpt-paid',
): string {
  const profile = PLATFORMS[targetId];
  const graph = analyzeGraph(system);
  const step = graph.stepById.get(stepId);
  if (!step) return '';
  const incomingRetries = graph.ordered
    .filter(
      (s): s is Extract<WorkflowStep, { kind: 'check' }> =>
        s.kind === 'check' && s.retry?.targetStepId === stepId,
    )
    .map((s) => ({ fromStep: s, maxRetries: s.retry!.maxRetries }));
  return renderStepBlock(
    system,
    graph,
    step,
    graph.numberOf[stepId] ?? 1,
    incomingRetries,
    profile.promptMode === 'single-chat'
      ? 'single-chat'
      : profile.conditionalSubagents || profile.supportsSubagents === 'session-dependent'
        ? 'conditional'
        : 'subagent',
    profile.batchCap,
    '###',
  );
}

export function compileCompletePrompt(
  system: AgentSystem,
  targetId: PlatformId,
  values: InputValues = {},
): string {
  const profile = PLATFORMS[targetId];
  const singleChat = profile.promptMode === 'single-chat';
  const isCodingAgent = profile.promptMode === 'coding-agent';
  const stepMode = singleChat
    ? 'single-chat'
    : profile.conditionalSubagents || profile.supportsSubagents === 'session-dependent'
      ? 'conditional'
      : 'subagent';
  const scratchDir = isCodingAgent
    ? `/tmp/agent-system-${slugifyId(system.id, 'system')}-<run-id>/`
    : undefined;
  const graph = analyzeGraph(system);

  const lines: string[] = [
    `# ${system.name}`,
    '',
    ...(system.description.trim() ? [system.description, ''] : []),
    '## How to run this workflow',
  ];
  const inputInstruction = chatInputInstruction(system, values);
  if (inputInstruction) lines.push(inputInstruction, '');

  if (singleChat) {
    lines.push(
      `- Single-chat staged walkthrough: work through these ${graph.ordered.length} stages sequentially in this conversation.`,
      '- Write each stage’s output under a clearly labeled `### Stage N · <Artifact Name>` heading, and keep every later stage focused strictly on its listed allowed inputs (do not let unselected options bleed forward).',
      '- **Mandatory honesty disclosure:** Begin your final reply with a one-line note stating that all stages ran sequentially in one shared chat context (no isolated subagents).',
    );
  } else if (isCodingAgent) {
    lines.push(
      `- Orchestrate this ${graph.ordered.length}-step workflow in **${profile.shortName}** using a fresh per-run scratch folder (\`${scratchDir}\`, substituting a unique run ID) so handoffs stay verbatim without dirtying the repository.`,
      '- Save each system input to its file below, then launch a **fresh subagent** per step reading **only** its listed input file(s) and writing its output file.',
      ...(profile.batchCap !== undefined
        ? [
            `- Keep at most **${profile.batchCap}** subagents active at once, queueing any remaining independent workers with the same frozen inputs.`,
          ]
        : []),
      '- *Honesty note:* Subagent isolation is coordinator-followed rather than hard sandbox enforcement.',
    );
  } else if (profile.orchestrationNotes) {
    lines.push(...profile.orchestrationNotes(graph.ordered.length));
  } else {
    lines.push(
      `- Orchestrate this ${graph.ordered.length}-step workflow in **${profile.shortName}** using fresh subagents (or dynamic workflows) so each step sees **only** its listed allowed inputs verbatim.`,
      '- Never pass unselected options, raw brainstorming history, or coordinator commentary across step boundaries.',
      ...(profile.batchCap !== undefined
        ? [
            `- Launch independent parallel steps concurrently, queueing in batches of at most **${profile.batchCap}** if needed.`,
          ]
        : []),
    );
    if (profile.fallbackNote) lines.push(profile.fallbackNote);
  }

  lines.push('', '## Inputs');
  for (const inp of system.inputs) {
    const val = runInputText(inp, values).trim();
    const rendered =
      val ||
      (acceptsChatAttachment(inp)
        ? attachmentPlaceholder(inp)
        : `[Paste or attach ${inp.name} here]`);
    const fileNote = scratchDir
      ? ` *(save to \`${scratchDir}00-${slugifyId(inp.id, 'input')}.md\`)*`
      : '';
    if (rendered.includes('\n')) {
      lines.push(`- **${inp.name}**${fileNote}:`, '', '```', rendered, '```');
    } else {
      lines.push(`- **${inp.name}**${fileNote}: ${rendered}`);
    }
  }

  lines.push(
    '',
    buildStepsMarkdown(system, graph, stepMode, profile.batchCap, '##', scratchDir),
    '',
    '## Final response',
    ...buildFinalResponseLines(
      system,
      graph,
      singleChat ? 'complete-single' : (profile.closingStyle ?? 'complete-subagent'),
    ),
  );

  return lines.join('\n') + '\n';
}

export function compileShortPrompt(
  system: AgentSystem,
  repoUrl: string,
  values: InputValues = {},
): string {
  const inputInstruction = chatInputInstruction(system, values);
  const lines = [
    [
      'Please run the agent system defined at the URL below, using the inputs provided.',
      inputInstruction,
    ]
      .filter(Boolean)
      .join(' '),
    `URL: ${repoUrl}`,
  ];
  for (const inp of system.inputs) {
    if (acceptsChatAttachment(inp)) {
      const text = runInputText(inp, values).trim() || attachmentPlaceholder(inp);
      lines.push(`${inp.name}:${text.includes('\n') ? '\n' : ' '}${text}`);
      continue;
    }
    const explicit = Object.prototype.hasOwnProperty.call(values, inp.id)
      ? values[inp.id].trim()
      : '';
    if (explicit) {
      if (explicit.includes('\n')) {
        lines.push(`${inp.name}:\n${explicit}`);
      } else {
        lines.push(`${inp.name}: ${explicit}`);
      }
      continue;
    }
    const sample = (inp.sample ?? '').trim();
    const isLong = sample.includes('\n') || sample.length > 100;
    const display =
      !sample || isLong ? `[paste or attach ${inp.name.toLowerCase()} below]` : sample;
    lines.push(`${inp.name}: ${display}`);
  }
  return lines.join('\n');
}

export function compileReadmeSpec(system: AgentSystem): string {
  const graph = analyzeGraph(system);
  const inputInstruction = chatInputInstruction(system);
  const lines: string[] = [
    '### Execution rules',
    ...(inputInstruction ? [inputInstruction, ''] : []),
    '- If your environment supports fresh subagents or dynamic workflows, run each step in a fresh subagent receiving **only** its listed allowed inputs verbatim (except steps explicitly marked to run in the main session). Never pass unselected options or coordinator commentary across step boundaries.',
    '- Launch independent parallel steps concurrently (queueing in batches of at most 4 if needed, preserving worker isolation).',
    '- If subagents are unavailable (for example, on a free tier or in ChatGPT Chat mode), run each step sequentially under clearly labeled `### Stage N · <Artifact Name>` headings, honoring each stage’s listed inputs, and include a **one-line disclosure at the very top of your final reply** stating that all stages ran in one shared chat context.',
    '',
    '### Inputs',
    ...system.inputs.map(
      (inp) =>
        `- **${inp.name}** *(${inp.required === false ? 'optional' : 'required'})* — ${inp.source === 'attachment' ? 'read from the user’s chat attachment' : inp.source === 'text-or-attachment' ? 'read from the user’s pasted text or chat attachment' : 'supplied by the user prompt'}.${inp.shared ? ' Shared with every step.' : ''}`,
    ),
    '',
    buildStepsMarkdown(system, graph, 'adaptive', 4, '###'),
    '',
    '### Final response',
    ...buildFinalResponseLines(system, graph, 'readme'),
  ];
  return lines.join('\n');
}
