import { parseArgs } from 'node:util';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  ALL_STARTERS,
  DEFAULT_STARTER_REF,
  DEFAULT_STARTER_REPO,
  PLATFORMS,
  assessPlatform,
  buildGitHubBundle,
  buildMultiWorkflowRepo,
  compileCompletePrompt,
  loadFromGitHub,
  parseSystemJson,
  renderDarkModeSafeSvg,
  validateSystem,
  type PlatformId,
  type PromptUrlStyle,
} from './core/index.ts';

const help = `Agent Systems Studio CLI

  agent-systems validate SYSTEM.json
  agent-systems prompt SYSTEM.json [--target chatgpt-paid|claude-paid|free-single-chat|claude-code|codex] [--inputs INPUTS.json] [--out FILE]
  agent-systems svg SYSTEM.json [--out diagram.svg]
  agent-systems build-github SYSTEM.json --repo OWNER/REPO [--subdir FOLDER] [--ref main] [--prompt-url raw|tree] --out DIR
  agent-systems build-repo --repo OWNER/REPO [--ref main] [--prompt-url raw|tree] --out DIR
  agent-systems fetch --repo OWNER/REPO [--ref main] [--path FOLDER] [--system ID] [--out system.json]
`;

export async function main(args = process.argv.slice(2)) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      target: { type: 'string' },
      inputs: { type: 'string' },
      repo: { type: 'string' },
      ref: { type: 'string' },
      subdir: { type: 'string' },
      path: { type: 'string' },
      system: { type: 'string' },
      'prompt-url': { type: 'string' },
      studio: { type: 'string' },
      out: { type: 'string' },
    },
  });

  const [command, file] = positionals;
  if (values.help || !command) {
    console.log(help);
    return;
  }

  const writeOut = async (text: string) =>
    values.out ? writeFile(resolve(values.out), text, 'utf8') : console.log(text);

  if (command === 'fetch') {
    if (!values.repo) throw new Error('Specify --repo OWNER/REPO.');
    const loaded = await loadFromGitHub({
      repo: values.repo,
      ref: values.ref,
      path: values.path,
      system: values.system,
    });
    await writeOut(JSON.stringify(loaded.system, null, 2) + '\n');
    console.error(`Loaded ${loaded.rawUrl}`);
    return;
  }

  if (command === 'build-repo') {
    const outDir = resolve(values.out ?? 'systems-repo');
    const promptUrlStyle: PromptUrlStyle = values['prompt-url'] === 'tree' ? 'tree' : 'raw';
    const bundle = buildMultiWorkflowRepo(ALL_STARTERS, {
      repo: values.repo ?? DEFAULT_STARTER_REPO,
      ref: values.ref ?? DEFAULT_STARTER_REF,
      studioBaseUrl: values.studio ?? 'https://agent-sciences.github.io/builder/',
      promptUrlStyle,
    });
    await mkdir(outDir, { recursive: true });
    await Promise.all([
      writeFile(resolve(outDir, 'README.md'), bundle.rootReadme, 'utf8'),
      writeFile(resolve(outDir, 'index.json'), bundle.indexJson, 'utf8'),
    ]);
    for (const [id, wf] of Object.entries(bundle.workflows)) {
      const dir = resolve(outDir, id);
      await mkdir(dir, { recursive: true });
      const writes = [
        writeFile(resolve(dir, 'README.md'), wf.readme, 'utf8'),
        writeFile(resolve(dir, 'diagram.svg'), wf.svg, 'utf8'),
        writeFile(resolve(dir, 'system.json'), wf.json, 'utf8'),
      ];
      if (wf.exampleRunMd) {
        writes.push(writeFile(resolve(dir, 'example-run.md'), wf.exampleRunMd, 'utf8'));
      }
      for (const [name, bytes] of Object.entries(wf.exampleImages))
        writes.push(writeFile(resolve(dir, name), bytes));
      await Promise.all(writes);
    }
    console.log(`Wrote ${Object.keys(bundle.workflows).length} workflows to ${outDir}`);
    return;
  }

  if (!file) throw new Error('Specify a system JSON file. Run with --help for usage.');
  const system = parseSystemJson(await readFile(resolve(file), 'utf8'));

  if (command === 'validate') {
    const issues = validateSystem(system);
    await writeOut(JSON.stringify({ valid: issues.length === 0, issues }, null, 2));
    if (issues.length) process.exitCode = 1;
    return;
  }

  if (command === 'prompt') {
    const targetId = (values.target ?? 'chatgpt-paid') as PlatformId;
    if (!PLATFORMS[targetId]) {
      throw new Error(`Unknown target "${targetId}". Use ${Object.keys(PLATFORMS).join(', ')}.`);
    }
    const inputs = values.inputs
      ? (JSON.parse(await readFile(resolve(values.inputs), 'utf8')) as Record<string, string>)
      : {};
    const findings = assessPlatform(system, targetId);
    for (const f of findings.filter((item) => item.severity === 'hard')) {
      console.error(`Warning (${f.severity}): ${f.message}`);
    }
    await writeOut(compileCompletePrompt(system, targetId, inputs));
    return;
  }

  if (command === 'svg') {
    await writeOut(renderDarkModeSafeSvg(system));
    return;
  }

  if (command === 'build-github') {
    const outDir = resolve(values.out ?? system.id);
    const promptUrlStyle: PromptUrlStyle = values['prompt-url'] === 'tree' ? 'tree' : 'raw';
    const bundle = buildGitHubBundle(system, {
      repo: values.repo,
      ref: values.ref ?? 'main',
      subdir: values.subdir,
      studioBaseUrl: values.studio ?? 'https://agent-sciences.github.io/builder/',
      promptUrlStyle,
    });
    await mkdir(outDir, { recursive: true });
    const writes = [
      writeFile(resolve(outDir, 'README.md'), bundle.readme, 'utf8'),
      writeFile(resolve(outDir, 'diagram.svg'), bundle.svg, 'utf8'),
      writeFile(resolve(outDir, 'system.json'), bundle.json, 'utf8'),
    ];
    if (bundle.exampleRunMd) {
      writes.push(writeFile(resolve(outDir, 'example-run.md'), bundle.exampleRunMd, 'utf8'));
    }
    for (const [name, bytes] of Object.entries(bundle.exampleImages))
      writes.push(writeFile(resolve(outDir, name), bytes));
    await Promise.all(writes);
    console.log(`Wrote GitHub bundle (rev ${bundle.revision}) to ${outDir}`);
    return;
  }

  throw new Error(`Unknown command "${command}". Run with --help for usage.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
