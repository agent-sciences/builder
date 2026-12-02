import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import {
  hasExampleRun,
  matchedComparison,
  parseRepoIndexJson,
  repoIndexSchema,
  systemRevision,
  type AgentSystem,
  type RepoIndex,
  type RepoIndexEntry,
} from './schema.ts';
import { orderedSteps } from './graph.ts';
import { systemPrinciples } from './components.ts';
import { parseSystemJson, validateSystem } from './diagnostics.ts';
import { estimateCalls, PLATFORMS, recommendPlatforms } from './platforms.ts';
import { acceptsChatAttachment, compileReadmeSpec, compileShortPrompt } from './compile.ts';
import { renderDarkModeSafeSvg } from './diagram.ts';
import { DEFAULT_STARTER, DEFAULT_STARTER_REF, DEFAULT_STARTER_REPO } from './starters.ts';

export type PromptUrlStyle = 'tree' | 'raw';

export interface GitHubBundleOptions {
  repo?: string;
  ref?: string;
  subdir?: string;
  studioBaseUrl?: string;
  promptUrlStyle?: PromptUrlStyle;
}

export interface GitHubBundle {
  readme: string;
  svg: string;
  json: string;
  /** Separate example run document (kept outside README.md to avoid few-shot anchoring). */
  exampleRunMd?: string;
  exampleImages: Record<string, Uint8Array>;
  revision: string;
  subdir: string;
  repoPlaceholderUsed: boolean;
  createRepoUrl: string;
  editUrl: string;
  /** Human-readable GitHub page URL (`github.com/<owner>/<repo>/tree/<ref>/<subdir>`). */
  pageUrl: string;
  /** URL embedded inside the copy-paste 3-line prompt (`raw.githubusercontent.com` by default). */
  promptUrl: string;
  rawReadmeUrl: string;
  shortPrompt: string;
  indexEntry: RepoIndexEntry;
}

export interface ParsedGitHubLocation {
  repo: string;
  ref?: string;
  path?: string;
}

export interface MultiWorkflowRepoOptions {
  repo?: string;
  ref?: string;
  name?: string;
  description?: string;
  studioBaseUrl?: string;
  promptUrlStyle?: PromptUrlStyle;
  /** Optional map of workflow id -> group heading for index.json & root README. */
  groups?: Record<string, string>;
}

export interface MultiWorkflowRepoBundle {
  rootReadme: string;
  indexJson: string;
  index: RepoIndex;
  workflows: Record<string, GitHubBundle>;
}

const VALID_REPO = /^[\w.-]+\/[\w.-]+$/;
const MAX_BYTES = 2_000_000;

export function parseGitHubLocation(rawInput: string): ParsedGitHubLocation | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  if (VALID_REPO.test(trimmed)) {
    return { repo: trimmed };
  }

  const candidate = trimmed.startsWith('github.com/') ? `https://${trimmed}` : trimmed;
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return null;
  }

  const host = url.hostname.toLowerCase();
  const segments = url.pathname
    .split('/')
    .map((s) => decodeURIComponent(s))
    .filter(Boolean);

  if (host === 'github.com' || host === 'www.github.com') {
    if (segments.length < 2) return null;
    const owner = segments[0];
    const repoName = segments[1].replace(/\.git$/i, '');
    const repo = `${owner}/${repoName}`;
    if (!VALID_REPO.test(repo)) return null;

    if ((segments[2] === 'tree' || segments[2] === 'blob') && segments[3]) {
      const ref = segments[3];
      const rest = segments.slice(4);
      if (segments[2] === 'blob' && rest.length) {
        const last = rest.at(-1)!.toLowerCase();
        if (last === 'readme.md' || last === 'diagram.svg' || last === 'example-run.md') {
          rest.pop();
        }
      }
      const path = rest.join('/');
      return { repo, ref, ...(path ? { path } : {}) };
    }
    return { repo };
  }

  if (host === 'raw.githubusercontent.com') {
    if (segments.length < 3) return null;
    const repo = `${segments[0]}/${segments[1]}`;
    if (!VALID_REPO.test(repo)) return null;
    const ref = segments[2];
    const rest = segments.slice(3);
    if (rest.length) {
      const last = rest.at(-1)!.toLowerCase();
      if (last === 'readme.md' || last === 'diagram.svg' || last === 'example-run.md') {
        rest.pop();
      }
    }
    const path = rest.join('/');
    return { repo, ref, ...(path ? { path } : {}) };
  }

  return null;
}

export function buildWorkflowPromptUrl(
  repo: string,
  ref = 'main',
  subdir = '',
  style: PromptUrlStyle = 'raw',
): { pageUrl: string; promptUrl: string; rawReadmeUrl: string } {
  const cleanSubdir = normalizeSubdir(subdir);
  const encodedSubdir = cleanSubdir ? encodePathSegments(cleanSubdir) : '';
  const pageUrl = cleanSubdir
    ? `https://github.com/${repo}/tree/${encodeURIComponent(ref)}/${encodedSubdir}`
    : `https://github.com/${repo}`;
  const rawReadmeUrl = cleanSubdir
    ? `https://raw.githubusercontent.com/${repo}/${encodeURIComponent(ref)}/${encodedSubdir}/README.md`
    : `https://raw.githubusercontent.com/${repo}/${encodeURIComponent(ref)}/README.md`;
  const promptUrl = style === 'raw' ? rawReadmeUrl : pageUrl;
  return { pageUrl, promptUrl, rawReadmeUrl };
}

/**
 * Validates an optional repository subfolder path. Returns a plain-English error message if
 * invalid, or `undefined` when valid (including empty string for repo root).
 */
export function validateSubdir(subdir?: string): string | undefined {
  const raw = (subdir ?? '').trim();
  if (!raw) return undefined;
  if (raw.includes('\\')) {
    return 'Use forward slashes ("/") in the folder path, not backslashes.';
  }
  if (raw.includes('//')) {
    return 'Folder path cannot contain empty segments ("//").';
  }
  const clean = raw.replace(/^\/+|\/+$/g, '');
  if (!clean) return undefined;
  if (clean.split('/').some((seg) => seg === '..' || seg === '.')) {
    return 'Subfolder path must stay inside the repository.';
  }
  return undefined;
}

function normalizeSubdir(subdir?: string): string {
  const error = validateSubdir(subdir);
  if (error) {
    throw new Error(error);
  }
  return (subdir ?? '').trim().replace(/^\/+|\/+$/g, '');
}

function escapeMarkdownCell(text: string): string {
  return text
    .replace(/\r?\n+/g, ' ')
    .replace(/\|/g, '\\|')
    .trim();
}

function encodePathSegments(path: string): string {
  return path.split('/').map(encodeURIComponent).join('/');
}

/**
 * Formats a workflow's example run as a standalone sibling document (`example-run.md`), kept
 * outside `README.md` so chat hosts executing the README never anchor on prior sample answers.
 */
export function formatExampleRunDocument(system: AgentSystem): string | undefined {
  const ex = system.exampleRun;
  if (!ex || !hasExampleRun(system)) return undefined;

  const currentRev = systemRevision(system);
  const recordedRev = ex.revision?.trim();
  const metaParts = [
    ex.model?.trim(),
    ex.mode?.trim(),
    ex.stats?.trim(),
    recordedRev ? `rev \`${recordedRev.slice(0, 12)}\`` : '',
  ].filter(Boolean);
  const isStale = Boolean(
    recordedRev && (recordedRev.length < 8 || !currentRev.startsWith(recordedRev)),
  );

  const lines: string[] = [
    `# Example run: ${system.name}`,
    '',
    `> *${ex.note?.trim() || 'Sample run packaged with this workflow.'}*\\`,
    ...(metaParts.length ? [`> **Recorded run:** ${metaParts.join(' · ')}\\`] : []),
    ...(isStale
      ? [
          `> *Note: Recorded from an earlier version of this workflow (\`${recordedRev!.slice(0, 12)}\`; current rev \`${currentRev.slice(0, 12)}\`).*\\`,
        ]
      : []),
    '> [← Back to workflow README](./README.md)',
    '',
  ];

  const filledInputs = system.inputs
    .map((inp) => ({
      name: inp.name,
      value: (ex.inputs?.[inp.id] ?? inp.sample ?? '').trim(),
    }))
    .filter((entry) => entry.value.length > 0);

  if (filledInputs.length > 0) {
    lines.push(filledInputs.length === 1 ? '## Example input' : '## Example inputs', '');
    for (const entry of filledInputs) {
      lines.push(`**${entry.name}**`, '');
      for (const line of entry.value.split('\n')) {
        lines.push(line ? `> ${line}` : '>');
      }
      lines.push('');
    }
  }

  const steps = orderedSteps(system);
  const stepEntries = steps
    .map((step, index) => ({
      index: index + 1,
      step,
      output: (ex.stepOutputs?.[step.id] ?? '').trim(),
    }))
    .filter((entry) => entry.output.length > 0);

  if (stepEntries.length > 0) {
    lines.push('## Step outputs', '');
    for (const { index, step, output } of stepEntries) {
      const label = step.outputLabel?.trim();
      lines.push(
        label ? `### ${index}. ${step.name} — ${label}` : `### ${index}. ${step.name}`,
        '',
        output,
        '',
      );
    }
  }

  if (ex.output?.trim()) {
    lines.push(`## Final output — ${system.outputName}`, '');
    if (ex.image) lines.push('![Workflow image](./workflow-output.webp)', '');
    lines.push(ex.output.trim(), '');
  }

  const comparison = matchedComparison(ex);
  if (comparison) {
    const direct = comparison.direct;
    lines.push('## Single-prompt output', '');
    if (direct.model) lines.push(`**Model:** ${direct.model}`, '');
    if (direct.prompt)
      lines.push(
        '**Prompt**',
        '',
        ...direct.prompt.split('\n').map((line) => (line ? `> ${line}` : '>')),
        '',
      );
    if (direct.excerpt) lines.push('*Recorded excerpt*', '');
    if (direct.image) lines.push('![Single-prompt image](./single-prompt-output.webp)', '');
    lines.push(direct.output.trim(), '');
  }

  return lines.join('\n');
}

function formatLongSampleInputDetails(system: AgentSystem): string[] {
  const longSamples = system.inputs.filter((inp) => {
    if (acceptsChatAttachment(inp)) return false;
    const sample = (inp.sample ?? '').trim();
    return sample.length > 0 && (sample.includes('\n') || sample.length > 100);
  });
  if (longSamples.length === 0) return [];
  const lines: string[] = [
    '',
    '<details>',
    `<summary>${longSamples.length === 1 ? 'Sample input you can copy' : 'Sample inputs you can copy'}</summary>`,
    '',
  ];
  for (const inp of longSamples) {
    lines.push(`**${inp.name}**`, '', '```text', inp.sample!.trim(), '```', '');
  }
  lines.push('</details>');
  return lines;
}

export function buildGitHubBundle(
  system: AgentSystem,
  options: GitHubBundleOptions = {},
): GitHubBundle {
  const issues = validateSystem(system);
  if (issues.length) {
    throw new Error(`Invalid system: ${issues.map((i) => i.message).join(' ')}`);
  }

  const parsedInput = options.repo?.trim() ? parseGitHubLocation(options.repo) : null;
  const rawRepo = parsedInput?.repo ?? options.repo?.trim() ?? '';
  const repoPlaceholderUsed = !rawRepo;
  const repo = rawRepo || 'YOUR-USERNAME/YOUR-REPO';
  const ref = options.ref?.trim() || parsedInput?.ref || 'main';
  const subdir = normalizeSubdir(options.subdir ?? parsedInput?.path);
  const promptUrlStyle: PromptUrlStyle = options.promptUrlStyle ?? 'raw';
  const studioBaseUrl = (
    options.studioBaseUrl || 'https://agent-sciences.github.io/builder/'
  ).replace(/\/?$/, '/');

  const { pageUrl, promptUrl, rawReadmeUrl } = buildWorkflowPromptUrl(
    repo,
    ref,
    subdir,
    promptUrlStyle,
  );

  const editParams = new URLSearchParams({ repo, ref });
  if (subdir) editParams.set('path', subdir);
  const editUrl = `${studioBaseUrl}?${editParams.toString()}`;

  const repoName = repoPlaceholderUsed ? system.id : repo.split('/')[1] || system.id;
  const createRepoUrl = `https://github.com/new?name=${encodeURIComponent(repoName)}&description=${encodeURIComponent(system.description.slice(0, 200))}`;

  const revision = systemRevision(system).slice(0, 12);
  const principles = systemPrinciples(system);
  const { best, supportsFreeFallback } = recommendPlatforms(system);
  const calls = estimateCalls(system);
  const bestLabels = best.map((id) => PLATFORMS[id].shortName).join(', ') || 'Check capabilities';
  const callNote =
    calls.baseCalls === 0 && calls.maxCallsWithRetries === 0
      ? 'No subagent runs — pauses for you'
      : calls.maxCallsWithRetries > calls.baseCalls
        ? calls.hasVariableItems && calls.hasRetries
          ? `~${calls.baseCalls}–${calls.maxCallsWithRetries} agent runs (by item count & retries)`
          : calls.hasVariableItems
            ? `~${calls.baseCalls}–${calls.maxCallsWithRetries} agent runs (up to item limit)`
            : `~${calls.baseCalls}–${calls.maxCallsWithRetries} agent runs (with retries)`
        : `~${calls.baseCalls} agent runs`;

  const supportsChatGPT = best.includes('chatgpt-paid');
  const supportsClaude = best.includes('claude-paid');
  const runHostLine =
    supportsChatGPT && supportsClaude
      ? 'Copy and paste the prompt below into **ChatGPT** or **Claude** (replace the input with your own):'
      : supportsChatGPT
        ? 'Copy and paste the prompt below into **ChatGPT** (replace the input with your own; requires capabilities not natively supported on Claude):'
        : supportsClaude
          ? 'Copy and paste the prompt below into **Claude** (replace the input with your own):'
          : `Copy and paste the prompt below into **${bestLabels}** (replace the input with your own):`;

  const shortPrompt = compileShortPrompt(system, promptUrl);
  const specMarkdown = compileReadmeSpec(system);
  const exampleRunMd = formatExampleRunDocument(system);
  const exampleImages: Record<string, Uint8Array> = {};
  for (const [filename, image] of [
    ['workflow-output.webp', system.exampleRun?.image],
    ['single-prompt-output.webp', matchedComparison(system.exampleRun)?.direct.image],
  ] as const) {
    if (image) exampleImages[filename] = Uint8Array.from(atob(image.webp), (c) => c.charCodeAt(0));
  }

  const platformTips: string[] = [];
  if (supportsChatGPT) {
    platformTips.push(
      '**ChatGPT:** switch the composer from **Chat** to **Work** to spawn real isolated subagents (Chat mode runs a fast single-chat staged fallback).',
    );
  }
  if (supportsClaude) {
    platformTips.push(
      '**Claude:** spawns isolated subagents out of the box (on Pro, enable Dynamic Workflows in `/config` if needed).',
    );
  }

  const readmeLines = [
    `# ${system.name}`,
    '',
    ...(system.description.trim() ? [system.description, ''] : []),
    `> **Principles:** ${principles.join(' · ')}  `,
    `> **Best on:** ${bestLabels}${supportsFreeFallback ? ' · *Works on Free / single chat with staged fallback*' : ''} · **Size:** ${callNote}`,
    '',
    '![Workflow diagram](./diagram.svg)',
    '',
    '## Run this agent system',
    '',
    runHostLine,
    '',
    '```text',
    shortPrompt,
    '```',
    ...(promptUrlStyle === 'tree'
      ? [
          '',
          `<sub>If your chat app has trouble reading the GitHub page, use the direct Markdown URL instead: <code>${rawReadmeUrl}</code></sub>`,
        ]
      : []),
    ...formatLongSampleInputDetails(system),
    ...(platformTips.length ? ['', `<sub>${platformTips.join(' ')}</sub>`] : []),
    '',
    `[**Edit this workflow in Agent Systems Studio →**](${editUrl})${exampleRunMd ? '  ·  [**See an example run →**](./example-run.md)' : ''}  ·  [Agent Sciences Research Initiative →](https://agent-sciences.org/)`,
    '',
    '---',
    '',
    '## Agent System Specification',
    '',
    `> *Read directly by ChatGPT, Claude, or coding agents when invoked via the URL above. Generated from [\`system.json\`](./system.json) (rev \`${revision}\`).*`,
    '',
    specMarkdown,
    '',
  ];

  const indexEntry: RepoIndexEntry = {
    id: system.id,
    name: system.name,
    description: system.description,
    path: subdir || system.id,
    revision,
  };

  return {
    readme: readmeLines.join('\n'),
    svg: renderDarkModeSafeSvg(system),
    json: JSON.stringify(system, null, 2) + '\n',
    ...(exampleRunMd ? { exampleRunMd } : {}),
    exampleImages,
    revision,
    subdir,
    repoPlaceholderUsed,
    createRepoUrl,
    editUrl,
    pageUrl,
    promptUrl,
    rawReadmeUrl,
    shortPrompt,
    indexEntry,
  };
}

/**
 * Verifies that a published `README.md` matches both the workflow's semantic revision AND the
 * current compiler's exact execution specification (`compileReadmeSpec`), catching compiler-only
 * drift even when `systemRevision` did not change. Returns an error message on drift, or
 * `undefined` when the README matches.
 */
export function verifyPublishedReadme(system: AgentSystem, readmeText: string): string | undefined {
  const short = systemRevision(system).slice(0, 12);
  const normalized = readmeText.replace(/\r\n/g, '\n');
  if (!normalized.includes(short)) {
    return `was not generated from revision ${short}.`;
  }
  const specHeading = '## Agent System Specification';
  const specHeadingIdx = normalized.indexOf(specHeading);
  const marker = '### Execution rules';
  const start =
    specHeadingIdx !== -1
      ? normalized.indexOf(marker, specHeadingIdx + specHeading.length)
      : normalized.indexOf(marker);
  if (start === -1) {
    return `is missing the compiled execution specification (${marker}).`;
  }
  const actualSpec = normalized.slice(start).trim();
  const expectedSpec = compileReadmeSpec(system).replace(/\r\n/g, '\n').trim();
  if (actualSpec !== expectedSpec) {
    const digest = (s: string) => bytesToHex(sha256(new TextEncoder().encode(s))).slice(0, 12);
    return `compiled execution specification drifted from revision ${short} (published spec ${digest(actualSpec)}, local build ${digest(expectedSpec)}).`;
  }
  return undefined;
}

export function buildMultiWorkflowRepo(
  systems: AgentSystem[],
  options: MultiWorkflowRepoOptions = {},
): MultiWorkflowRepoBundle {
  const repo = options.repo?.trim() || DEFAULT_STARTER_REPO;
  const ref = options.ref?.trim() || DEFAULT_STARTER_REF;
  const name = options.name?.trim() || 'Agent Systems';
  const description =
    options.description?.trim() ||
    'Ready-to-run multi-agent workflows grounded in Agent Management Science. Click any workflow to see its diagram and copy a 3-line prompt for ChatGPT or Claude, or open the whole collection in Studio.';
  const studioBaseUrl = (
    options.studioBaseUrl || 'https://agent-sciences.github.io/builder/'
  ).replace(/\/?$/, '/');
  const promptUrlStyle: PromptUrlStyle = options.promptUrlStyle ?? 'raw';

  const workflows: Record<string, GitHubBundle> = {};
  const entries: RepoIndexEntry[] = [];
  const groupedRows = new Map<string, string[]>();

  for (const system of systems) {
    const bundle = buildGitHubBundle(system, {
      repo,
      ref,
      subdir: system.id,
      studioBaseUrl,
      promptUrlStyle,
    });
    workflows[system.id] = bundle;
    const group = options.groups?.[system.id];
    entries.push({
      id: system.id,
      name: system.name,
      description: system.description,
      path: system.id,
      revision: bundle.revision,
      ...(group ? { group } : {}),
    });
    const principles = systemPrinciples(system).slice(0, 3).join(', ');
    const { best } = recommendPlatforms(system);
    const platformsLabel = best
      .filter((id) => id === 'chatgpt-paid' || id === 'claude-paid')
      .map((id) => (id === 'chatgpt-paid' ? 'ChatGPT' : 'Claude'))
      .join(', ');
    const row = `| [**${escapeMarkdownCell(system.name)}**](./${system.id}/) | ${escapeMarkdownCell(system.description)} | ${escapeMarkdownCell(principles)} | ${platformsLabel || 'Coding agents'} | [Edit →](${bundle.editUrl}) |`;
    const key = group ?? '';
    const list = groupedRows.get(key) ?? [];
    list.push(row);
    groupedRows.set(key, list);
  }

  const index: RepoIndex = {
    schemaVersion: 3,
    name,
    description,
    workflows: entries,
  };

  const openCollectionUrl = `${studioBaseUrl}?${new URLSearchParams({ repo, ref }).toString()}`;
  const firstSystem = systems.find((s) => s.id === DEFAULT_STARTER.id) ?? systems[0];
  const firstBundle = firstSystem ? workflows[firstSystem.id] : undefined;
  const firstHosts = firstSystem ? recommendPlatforms(firstSystem).best : [];
  const firstTryLabel =
    firstHosts.includes('chatgpt-paid') && firstHosts.includes('claude-paid')
      ? '**ChatGPT** or **Claude**'
      : firstHosts.includes('chatgpt-paid')
        ? '**ChatGPT**'
        : firstHosts.includes('claude-paid')
          ? '**Claude**'
          : '**your agent host**';

  const tableSections: string[] = [];
  for (const [groupLabel, rows] of groupedRows.entries()) {
    tableSections.push(
      `## ${groupLabel || 'Workflows'}`,
      '',
      '| Workflow | What it does | AMS Principles | Best on | Studio |',
      '|---|---|---|---|---|',
      ...rows,
      '',
    );
  }

  const rootReadmeLines = [
    `# ${name}`,
    '',
    description,
    '',
    `[**Open this collection in Agent Systems Studio →**](${openCollectionUrl})  ·  [Agent Sciences Research Initiative →](https://agent-sciences.org/)`,
    '',
    ...tableSections,
    ...(firstBundle && firstSystem
      ? [
          `## Try one right now (${firstSystem.name})`,
          '',
          `Paste these 3 lines into ${firstTryLabel}:`,
          '',
          '```text',
          firstBundle.shortPrompt,
          '```',
          '',
          '<sub>**ChatGPT:** switch from **Chat** to **Work** for real isolated subagents (Chat mode runs a fast single-chat staged fallback). **Claude:** runs isolated subagents out of the box.</sub>',
          '',
        ]
      : []),
    '---',
    '',
    '<sub>Generated by Agent Systems Studio · Machine-readable catalog in [`index.json`](./index.json)</sub>',
    '',
  ];

  return {
    rootReadme: rootReadmeLines.join('\n'),
    indexJson: JSON.stringify(index, null, 2) + '\n',
    index,
    workflows,
  };
}

/**
 * Adds a workflow to a repo's catalog, or replaces the entry it already has (matched by ID or
 * by folder). The other entries keep their order.
 */
export function mergeRepoIndex(index: RepoIndex, entry: RepoIndexEntry): RepoIndex {
  const samePath = (a: string, b: string) =>
    a.replace(/^\/+|\/+$/g, '') === b.replace(/^\/+|\/+$/g, '');
  const position = index.workflows.findIndex(
    (existing) => existing.id === entry.id || samePath(existing.path, entry.path),
  );
  const workflows = [...index.workflows];
  if (position === -1) {
    workflows.push(entry);
  } else {
    const group = entry.group ?? workflows[position].group;
    workflows[position] = { ...entry, ...(group ? { group } : {}) };
  }
  return { ...index, workflows };
}

/**
 * GitHub's page for uploading several files in one commit. It always points at the repo root:
 * dragging a folder onto it keeps the folder, and a subfolder that does not exist yet has no
 * upload page of its own.
 */
export function buildUploadUrl(repo: string, ref = 'main'): string {
  return `https://github.com/${repo}/upload/${encodePathSegments(ref.trim() || 'main')}`;
}

// Pure-JS STORE ZIP archive builder (zero external dependencies)
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export function buildBundleZip(files: Record<string, string | Uint8Array>): Uint8Array {
  const encoder = new TextEncoder();
  const entries = Object.entries(files).map(([name, content]) => {
    const nameBytes = encoder.encode(name);
    const dataBytes = typeof content === 'string' ? encoder.encode(content) : content;
    return { nameBytes, dataBytes, crc: crc32(dataBytes) };
  });

  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const localHeader = new Uint8Array(30 + entry.nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, 0, true);
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0x597e, true);
    lv.setUint32(14, entry.crc, true);
    lv.setUint32(18, entry.dataBytes.length, true);
    lv.setUint32(22, entry.dataBytes.length, true);
    lv.setUint16(26, entry.nameBytes.length, true);
    lv.setUint16(28, 0, true);
    localHeader.set(entry.nameBytes, 30);

    localParts.push(localHeader, entry.dataBytes);

    const centralHeader = new Uint8Array(46 + entry.nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0x597e, true);
    cv.setUint32(16, entry.crc, true);
    cv.setUint32(20, entry.dataBytes.length, true);
    cv.setUint32(24, entry.dataBytes.length, true);
    cv.setUint16(28, entry.nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    centralHeader.set(entry.nameBytes, 46);
    centralParts.push(centralHeader);

    offset += localHeader.length + entry.dataBytes.length;
  }

  const centralSize = centralParts.reduce((sum, p) => sum + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const totalLength = offset + centralSize + eocd.length;
  const out = new Uint8Array(totalLength);
  let cursor = 0;
  for (const part of [...localParts, ...centralParts, eocd]) {
    out.set(part, cursor);
    cursor += part.length;
  }
  return out;
}

export interface GitHubLoadResult {
  system: AgentSystem;
  catalog?: RepoIndex;
  repo: string;
  ref: string;
  path: string;
  subdir: string;
  rawUrl: string;
  usedApiFallback: boolean;
}

async function fetchRaw(
  url: string,
  fetcher: typeof fetch,
): Promise<{ ok: boolean; status: number; text: string }> {
  let res: Response;
  try {
    res = await fetcher(url, {
      signal: AbortSignal.timeout(15_000),
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    });
  } catch {
    throw new Error(
      'Could not load from GitHub. Verify that the repository is public and try again (GitHub may also be temporarily throttling requests), or import a local system.json file.',
    );
  }
  if (res.status === 404) return { ok: false, status: 404, text: '' };
  if (res.status === 429 || res.status === 403) {
    throw new Error(
      `GitHub temporarily rate-limited this request (${res.status}). Wait a moment or import a local system.json file.`,
    );
  }
  if (!res.ok) {
    throw new Error(`Could not fetch ${url} (HTTP ${res.status}).`);
  }
  const len = Number(res.headers.get('content-length'));
  if (len > MAX_BYTES) throw new Error('Workflow file exceeds 2 MB limit.');
  const text = await res.text();
  if (text.length > MAX_BYTES) throw new Error('Workflow file exceeds 2 MB limit.');
  return { ok: true, status: res.status, text };
}

/**
 * The revisions a repository's `index.json` lists, by workflow ID. Returns nothing when the
 * repository cannot be read, for whatever reason, and never throws: this is how the app
 * checks that a link it is about to hand out is live, and an unreachable repository only
 * means the link is not offered.
 */
export async function fetchRepoCatalog(
  repo: string,
  ref: string = DEFAULT_STARTER_REF,
  fetcher: typeof fetch = fetch,
): Promise<RepoIndex | undefined> {
  const parsed = parseGitHubLocation(repo);
  if (!parsed) return undefined;
  const url = `https://raw.githubusercontent.com/${parsed.repo}/${encodeURIComponent(ref)}/index.json`;
  try {
    const res = await fetcher(url, {
      signal: AbortSignal.timeout(6_000),
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    });
    if (!res.ok) return undefined;
    const text = await res.text();
    if (text.length > MAX_BYTES) return undefined;
    const index = repoIndexSchema.safeParse(JSON.parse(text));
    if (!index.success) return undefined;
    return index.data;
  } catch {
    return undefined;
  }
}

export async function fetchListedRevisions(
  repo: string,
  ref: string = DEFAULT_STARTER_REF,
  fetcher: typeof fetch = fetch,
): Promise<Record<string, string> | undefined> {
  const index = await fetchRepoCatalog(repo, ref, fetcher);
  return index && Object.fromEntries(index.workflows.map((entry) => [entry.id, entry.revision]));
}

export async function loadFromGitHub(
  source: { repo: string; ref?: string; path?: string; system?: string },
  fetcher: typeof fetch = fetch,
): Promise<GitHubLoadResult> {
  const parsed = parseGitHubLocation(source.repo);
  if (!parsed) {
    throw new Error(
      'Enter a GitHub repository (owner/repo) or a full github.com repository/folder URL.',
    );
  }
  const repo = parsed.repo;
  const effectiveRef = source.ref?.trim() || parsed.ref;
  const rawPathInput = source.path?.trim() || parsed.path || '';
  const pathError = validateSubdir(rawPathInput);
  if (pathError) {
    throw new Error(pathError);
  }
  const rawPath = rawPathInput.replace(/^\/+|\/+$/g, '');

  const candidateRefs = effectiveRef ? [effectiveRef] : ['main', 'master'];
  const buildRawUrl = (ref: string, filePath: string) =>
    `https://raw.githubusercontent.com/${repo}/${encodeURIComponent(ref)}/${encodePathSegments(filePath)}`;

  const tryRef = async (
    ref: string,
    usedApiFallback: boolean,
  ): Promise<GitHubLoadResult | null> => {
    if (rawPath) {
      const candidates = rawPath.endsWith('.json')
        ? [rawPath]
        : [`${rawPath}/system.json`, `${rawPath}/agent-system.json`];
      for (const filePath of candidates) {
        const rawUrl = buildRawUrl(ref, filePath);
        const res = await fetchRaw(rawUrl, fetcher);
        if (res.ok) {
          const subdir = filePath.includes('/') ? filePath.slice(0, filePath.lastIndexOf('/')) : '';
          let catalog: RepoIndex | undefined;
          try {
            const idxRes = await fetchRaw(buildRawUrl(ref, 'index.json'), fetcher);
            if (idxRes.ok) {
              const parsedIdx = repoIndexSchema.safeParse(JSON.parse(idxRes.text));
              if (parsedIdx.success) catalog = parsedIdx.data;
            }
          } catch {
            /* Sibling catalog is optional. */
          }
          return {
            system: parseSystemJson(res.text),
            catalog,
            repo,
            ref,
            path: filePath,
            subdir,
            rawUrl,
            usedApiFallback,
          };
        }
      }
      return null;
    }

    for (const rootFile of ['system.json', 'agent-system.json']) {
      const rawUrl = buildRawUrl(ref, rootFile);
      const res = await fetchRaw(rawUrl, fetcher);
      if (res.ok) {
        return {
          system: parseSystemJson(res.text),
          repo,
          ref,
          path: rootFile,
          subdir: '',
          rawUrl,
          usedApiFallback,
        };
      }
    }

    const indexUrl = buildRawUrl(ref, 'index.json');
    const indexRes = await fetchRaw(indexUrl, fetcher);
    if (indexRes.ok) {
      const catalog = parseRepoIndexJson(indexRes.text, repo);
      const wanted = source.system?.trim();
      const chosen = wanted ? catalog.workflows.find((w) => w.id === wanted) : catalog.workflows[0];
      if (!chosen) {
        throw new Error(
          wanted
            ? `Workflow "${wanted}" was not found in ${repo}.`
            : `Catalog index.json in ${repo} has no workflows.`,
        );
      }
      const entryDir = normalizeSubdir(chosen.path);
      const filePath = entryDir.endsWith('.json') ? entryDir : `${entryDir}/system.json`;
      const wfUrl = buildRawUrl(ref, filePath);
      const wfRes = await fetchRaw(wfUrl, fetcher);
      if (!wfRes.ok) {
        throw new Error(`Catalog entry "${chosen.id}" points to missing file "${filePath}".`);
      }
      return {
        system: parseSystemJson(wfRes.text),
        catalog,
        repo,
        ref,
        path: filePath,
        subdir: entryDir.endsWith('.json') ? '' : entryDir,
        rawUrl: wfUrl,
        usedApiFallback,
      };
    }

    return null;
  };

  for (const ref of candidateRefs) {
    const loaded = await tryRef(ref, false);
    if (loaded) return loaded;
  }

  if (!effectiveRef) {
    const metaRes = await fetchRaw(`https://api.github.com/repos/${repo}`, fetcher);
    if (metaRes.ok) {
      const meta = JSON.parse(metaRes.text) as { default_branch?: string };
      if (meta.default_branch && !candidateRefs.includes(meta.default_branch)) {
        const loaded = await tryRef(meta.default_branch, true);
        if (loaded) return loaded;
      }
    }
  }

  throw new Error(
    `Could not find ${rawPath ? `${rawPath}/system.json` : 'system.json or index.json'} in public repository ${repo}.`,
  );
}
