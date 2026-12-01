import {
  isMainSessionStep,
  orderedSteps,
  reaches,
  resolveMapListInput,
  resolveOutputStep,
  slugifyId,
  type AgentSystem,
  type WorkflowStep,
} from './schema.ts';
import { resolveComponent } from './components.ts';
import { CAPABILITY_LABELS, PLATFORMS, type PlatformId } from './platforms.ts';

export type InputValues = Record<string, string>;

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

function hasHaltingNonTerminalCheck(system: AgentSystem, outStep?: WorkflowStep): boolean {
  return system.steps.some(
    (step) =>
      step.kind === 'check' &&
      step.id !== outStep?.id &&
      (outStep ? reaches(system, step.id, outStep.id) : hasDownstreamDependents(system, step.id)) &&
      (!step.retry || !step.retry.onExhausted?.trim()),
  );
}

function checkedArtifactPhrase(
  system: AgentSystem,
  step: Extract<WorkflowStep, { kind: 'check' }>,
  stepById: Map<string, WorkflowStep>,
): string {
  let upstreamSteps = step.inputs
    .filter((ref) => !ref.startsWith('$input:'))
    .map((ref) => stepById.get(ref))
    .filter((s): s is WorkflowStep => Boolean(s));
  if (upstreamSteps.length > 1 && step.retry) {
    const revised = upstreamSteps.filter((u) => reaches(system, step.retry!.targetStepId, u.id));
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
  step: Extract<WorkflowStep, { kind: 'map' }>,
  stepById: Map<string, WorkflowStep>,
  stepIndex: Map<string, number>,
): string {
  const ref = resolveMapListInput(system, step);
  if (!ref) return 'the upstream list';
  if (ref.startsWith('$input:')) {
    const inpId = ref.slice('$input:'.length);
    const inp = system.inputs.find((i) => i.id === inpId);
    return `**${inp?.name ?? inpId}**`;
  }
  const upstream = stepById.get(ref);
  const num = stepIndex.get(ref);
  const outName = upstream ? stepOutputName(upstream) : ref;
  return `\`${outName}\` (Step ${num ?? '?'} · ${upstream?.name ?? ref})`;
}

function stepModeLine(
  step: WorkflowStep,
  mode: 'subagent' | 'single-chat' | 'adaptive',
  batchCap: number,
  listSourceLabel?: string,
): string {
  if (step.kind === 'human') {
    return 'Run in the **main session** and **pause for the user** — present the upstream options or artifact concisely, ask the user for their decision, and **STOP completely** (do not run later steps until the user replies). Once they reply, pass **only** the user’s chosen option or direction forward to downstream subagents (re-running upstream generation only if the user explicitly asks you to redo it).';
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
        const actor = mode === 'single-chat' ? '1 focused stage' : '1 fresh subagent';
        if (step.splitCap === false) {
          return `${actor} breaking the work into **${count} clean, non-overlapping indexed items** (\`I1\`–\`I${count}\`), each self-contained for an isolated downstream worker. Keep all ${count} items intact.`;
        }
        return `${actor} breaking the work into natural, non-overlapping indexed items (\`I1\`, \`I2\`, …; **at most ${count}**), each self-contained for an isolated downstream worker. Keep all items intact.`;
      }
      if (outputMode === 'unusual') {
        const actor = mode === 'single-chat' ? '1 focused stage' : '1 fresh subagent';
        return `${actor} generating **${count} distinct, non-cliché options** (\`O1\`–\`O${count}\`) via tail sampling—briefly verbalize a rough probability (aiming for uncommon options ≤ 0.10) so the model avoids default clichés, and keep all ${count} options intact.`;
      }
      if (outputMode === 'combine') {
        return mode === 'single-chat'
          ? '1 focused synthesis stage integrating all listed upstream outputs into one coherent result — deduplicate overlaps while preserving genuine disagreements and open tensions.'
          : '1 fresh subagent integrating all listed upstream outputs into one coherent result — deduplicate overlaps while preserving genuine disagreements and open tensions instead of averaging them away.';
      }
      return mode === 'single-chat'
        ? '1 focused stage (use only the listed inputs)'
        : '1 fresh subagent receiving only the listed inputs';
    }
    case 'parallel': {
      const members = step.members;
      if (mode === 'single-chat') {
        return `${members} distinct passes drafted independently before comparing (give each pass the listed inputs without letting passes influence each other)`;
      }
      const batchNote =
        members > batchCap ? ` Queue in batches of at most ${batchCap} at once.` : '';
      return `${members} isolated fresh subagents launched in parallel — give each worker the listed inputs independently without letting workers see each other’s drafts. Collect all ${members} outputs before continuing.${batchNote}`;
    }
    case 'map': {
      const maxItems = step.maxItems ?? 8;
      const source = listSourceLabel || 'the upstream list';
      if (mode === 'single-chat') {
        return `1 distinct pass per item from ${source} (up to ${maxItems} items) drafted independently before comparing — process item i using any other listed inputs and shared workflow inputs as shared context without letting items bleed across passes`;
      }
      const batchNote = maxItems > batchCap ? `, queueing in batches of at most ${batchCap}` : '';
      return `1 isolated fresh subagent per item from ${source} (up to ${maxItems} items, launched in parallel${batchNote}) — deliver item i exclusively to worker i, passing any other listed inputs and shared workflow inputs as shared context, so no worker sees other items or peer drafts. Collect all individual outputs in order before continuing.`;
    }
    case 'team': {
      if (mode === 'single-chat') {
        return `${step.members} roles across ${step.rounds} structured rounds (**Round 1 drafted independently** before cross-reading; in round 2+, each responds to the other roles’ previous-round notes), then synthesize into one result preserving unresolved disagreements`;
      }
      return `${step.members} subagents working across ${step.rounds} synchronized rounds (**Round 1 runs blind and in parallel** so every member surfaces its own analysis before seeing peers; from round 2 onward, each sees its own prior note and peers’ notes from the preceding round—hosts with persistent subagents may resume each member’s thread, otherwise launch fresh round-2+ subagents; finish each round before starting the next), followed by 1 fresh synthesis subagent preserving unresolved disagreements.`;
    }
    case 'choose': {
      const keepCount = step.keepCount ?? 1;
      const actor = mode === 'single-chat' ? '1 focused decision stage' : '1 fresh subagent';
      const pickPhrase =
        keepCount > 1 ? `the top **${keepCount}** options` : 'the single winning option';
      return `${actor} with sole authority over this choice — select ${pickPhrase} and **drop all unselected options** so downstream steps are not anchored on them.`;
    }
    case 'check': {
      const n = step.evaluators ?? 1;
      const evals = n === 1 ? '1 independent evaluator' : `${n} independent evaluators`;
      return mode === 'single-chat'
        ? `${evals} reviewing strictly against the acceptance criterion without defending the draft`
        : `${evals} in ${n === 1 ? 'a fresh subagent' : 'fresh subagents'} that did not participate in drafting`;
    }
  }
}

function renderStepBlock(
  system: AgentSystem,
  step: WorkflowStep,
  stepNum: number,
  stepIndex: Map<string, number>,
  stepById: Map<string, WorkflowStep>,
  incomingRetries: Array<{ fromStep: WorkflowStep; maxRetries: number }>,
  mode: 'subagent' | 'single-chat' | 'adaptive',
  batchCap: number,
  headingPrefix: string,
  scratchDir?: string,
): string {
  const listSourceLabel =
    step.kind === 'map' ? mapListLabel(system, step, stepById, stepIndex) : undefined;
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
      const upstream = stepById.get(ref);
      const num = stepIndex.get(ref);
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
    const fromNum = stepIndex.get(retry.fromStep.id);
    if (step.kind === 'parallel') {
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
    const verifiedArtifact = checkedArtifactPhrase(system, step, stepById);
    if (step.retry) {
      const targetNum = stepIndex.get(step.retry.targetStepId);
      const targetStep = stepById.get(step.retry.targetStepId);
      const retryWord = step.retry.maxRetries === 1 ? 'retry' : 'retries';
      const exhausted = formatExhaustedRule(step.retry.onExhausted, hasDownstream);
      const payloadPhrase =
        targetStep?.kind === 'parallel'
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

function stepRanks(steps: WorkflowStep[]): Map<string, number> {
  const rank = new Map<string, number>();
  for (const step of steps) {
    const parents = step.inputs
      .filter((r) => !r.startsWith('$input:'))
      .map((id) => rank.get(id) ?? 0);
    rank.set(step.id, parents.length ? Math.max(...parents) + 1 : 0);
  }
  return rank;
}

function buildStepsMarkdown(
  system: AgentSystem,
  mode: 'subagent' | 'single-chat' | 'adaptive',
  batchCap: number,
  headingPrefix: string,
  scratchDir?: string,
): string {
  const steps = orderedSteps(system);
  const stepIndex = new Map<string, number>();
  const stepById = new Map<string, WorkflowStep>();
  steps.forEach((s, idx) => {
    stepIndex.set(s.id, idx + 1);
    stepById.set(s.id, s);
  });

  const retryTargets = new Map<string, Array<{ fromStep: WorkflowStep; maxRetries: number }>>();
  for (const s of steps) {
    if (s.kind === 'check' && s.retry) {
      const list = retryTargets.get(s.retry.targetStepId) ?? [];
      list.push({ fromStep: s, maxRetries: s.retry.maxRetries });
      retryTargets.set(s.retry.targetStepId, list);
    }
  }

  const ranks = stepRanks(steps);
  const byRank = new Map<number, WorkflowStep[]>();
  for (const s of steps) {
    const r = ranks.get(s.id) ?? 0;
    const list = byRank.get(r) ?? [];
    list.push(s);
    byRank.set(r, list);
  }

  const blocks: string[] = [];
  const emittedWaves = new Set<number>();
  for (let idx = 0; idx < steps.length; idx++) {
    const s = steps[idx];
    const r = ranks.get(s.id) ?? 0;
    const siblings = byRank.get(r) ?? [];
    if (siblings.length > 1 && !emittedWaves.has(r)) {
      emittedWaves.add(r);
      const nums = siblings.map((sib) => `Step ${stepIndex.get(sib.id)}`).join(', ');
      if (mode === 'single-chat') {
        blocks.push(
          `> **Independent wave (${nums}):** These steps do not depend on each other — draft each stage independently without letting one influence the others before moving to downstream steps.`,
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
        s,
        idx + 1,
        stepIndex,
        stepById,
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

export function compileStepPreview(
  system: AgentSystem,
  stepId: string,
  targetId: PlatformId = 'chatgpt-paid',
): string {
  const profile = PLATFORMS[targetId];
  const steps = orderedSteps(system);
  const stepIndex = new Map<string, number>();
  const stepById = new Map<string, WorkflowStep>();
  steps.forEach((s, idx) => {
    stepIndex.set(s.id, idx + 1);
    stepById.set(s.id, s);
  });
  const step = stepById.get(stepId);
  if (!step) return '';
  const incomingRetries = steps
    .filter(
      (s): s is Extract<WorkflowStep, { kind: 'check' }> =>
        s.kind === 'check' && s.retry?.targetStepId === stepId,
    )
    .map((s) => ({ fromStep: s, maxRetries: s.retry!.maxRetries }));
  return renderStepBlock(
    system,
    step,
    stepIndex.get(stepId) ?? 1,
    stepIndex,
    stepById,
    incomingRetries,
    targetId === 'free-single-chat' ? 'single-chat' : 'subagent',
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
  const singleChat = targetId === 'free-single-chat';
  const isCodingAgent = targetId === 'claude-code' || targetId === 'codex';
  const scratchDir = isCodingAgent
    ? `/tmp/agent-system-${slugifyId(system.id, 'system')}-<run-id>/`
    : undefined;
  const steps = orderedSteps(system);

  const lines: string[] = [
    `# ${system.name}`,
    '',
    ...(system.description.trim() ? [system.description, ''] : []),
    '## How to run this workflow',
  ];

  if (singleChat) {
    lines.push(
      `- Single-chat staged walkthrough: work through these ${steps.length} stages sequentially in this conversation.`,
      '- Write each stage’s output under a clearly labeled `### Stage N · <Artifact Name>` heading, and keep every later stage focused strictly on its listed allowed inputs (do not let unselected options bleed forward).',
      '- **Mandatory honesty disclosure:** Begin your final reply with a one-line note stating that all stages ran sequentially in one shared chat context (no isolated subagents).',
    );
  } else if (isCodingAgent) {
    lines.push(
      `- Orchestrate this ${steps.length}-step workflow in **${profile.shortName}** using a fresh per-run scratch folder (\`${scratchDir}\`, substituting a unique run ID) so handoffs stay verbatim without dirtying the repository.`,
      '- Save each system input to its file below, then launch a **fresh subagent** per step reading **only** its listed input file(s) and writing its output file.',
      `- Keep at most **${profile.batchCap}** subagents active at once, queueing any remaining independent workers with the same frozen inputs.`,
      '- *Honesty note:* Subagent isolation is coordinator-followed rather than hard sandbox enforcement.',
    );
  } else {
    lines.push(
      `- Orchestrate this ${steps.length}-step workflow in **${profile.shortName}** using fresh subagents (or dynamic workflows) so each step sees **only** its listed allowed inputs verbatim.`,
      '- Never pass unselected options, raw brainstorming history, or coordinator commentary across step boundaries.',
      `- Launch independent parallel steps concurrently, queueing in batches of at most **${profile.batchCap}** if needed.`,
    );
    if (targetId === 'claude-paid') {
      lines.push(
        '- *Claude Pro note:* If Dynamic Workflows are not enabled in `/config` (or subagents are unavailable in this session), fall back to running stages sequentially under `### Stage N · <Artifact Name>` headings and state at the top of your reply that all stages ran in one shared chat context.',
      );
    } else {
      lines.push(
        '- *ChatGPT note:* Use **Work** mode to spawn real isolated subagents. In **Chat** mode (or whenever subagents are unavailable), fall back to running stages sequentially under `### Stage N · <Artifact Name>` headings and state in a one-line note at the top of your reply that all stages ran in one shared chat context.',
      );
    }
  }

  lines.push('', '## Inputs');
  for (const inp of system.inputs) {
    const val = (values[inp.id] ?? inp.sample ?? '').trim();
    const rendered = val || `[Paste or attach ${inp.name} here]`;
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
    buildStepsMarkdown(
      system,
      singleChat ? 'single-chat' : 'subagent',
      profile.batchCap,
      '##',
      scratchDir,
    ),
  );

  const outStep = resolveOutputStep(system);
  lines.push('', '## Final response');
  if (outStep?.kind === 'check') {
    lines.push(
      `If the final check accepts, present ${formatVerifiedName(system.outputName)} clearly to the user along with a concise verification summary. If rejected or retries are exhausted, present the verdict and unresolved objections clearly.`,
    );
  } else if (hasHaltingNonTerminalCheck(system, outStep)) {
    lines.push(
      `Unless halted by an earlier check, present the **${system.outputName}** clearly to the user.`,
    );
  } else {
    lines.push(`Present the **${system.outputName}** clearly to the user.`);
  }
  lines.push(
    singleChat
      ? 'Include the mandatory one-line shared-context disclosure at the very top of your reply.'
      : 'End with a 1–2 line execution note confirming whether each step ran in a fresh subagent (or main session where specified) or fell back to a single shared context.',
  );

  return lines.join('\n') + '\n';
}

export function compileShortPrompt(
  system: AgentSystem,
  repoUrl: string,
  values: InputValues = {},
): string {
  const lines = [
    'Please run the agent system defined at the URL below, using the inputs provided.',
    `URL: ${repoUrl}`,
  ];
  for (const inp of system.inputs) {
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
  const outStep = resolveOutputStep(system);
  const lines: string[] = [
    '### Execution rules',
    '- If your environment supports fresh subagents or dynamic workflows, run each step in a fresh subagent receiving **only** its listed allowed inputs verbatim (except steps explicitly marked to run in the main session). Never pass unselected options or coordinator commentary across step boundaries.',
    '- Launch independent parallel steps concurrently (queueing in batches of at most 4 if needed, preserving worker isolation).',
    '- If subagents are unavailable (for example, on a free tier or in ChatGPT Chat mode), run each step sequentially under clearly labeled `### Stage N · <Artifact Name>` headings, honoring each stage’s listed inputs, and include a **one-line disclosure at the very top of your final reply** stating that all stages ran in one shared chat context.',
    '',
    '### Inputs',
    ...system.inputs.map(
      (inp) =>
        `- **${inp.name}** *(${inp.required === false ? 'optional' : 'required'})* — supplied by the user prompt.${inp.shared ? ' Shared with every step.' : ''}`,
    ),
    '',
    buildStepsMarkdown(system, 'adaptive', 4, '###'),
    '',
    '### Final response',
    outStep?.kind === 'check'
      ? `If the final check accepts, present ${formatVerifiedName(system.outputName)} clearly to the user alongside a brief verification summary. If rejected or retries are exhausted, present the verdict and unresolved objections clearly.`
      : hasHaltingNonTerminalCheck(system, outStep)
        ? `Unless halted by an earlier check, present the **${system.outputName}** clearly to the user.`
        : `Present the **${system.outputName}** clearly to the user.`,
    'End with a brief 1–2 line execution note confirming whether each step ran in a fresh subagent or fell back to a single shared context.',
  ];
  return lines.join('\n');
}
