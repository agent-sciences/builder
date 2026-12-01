// Checks that the starter repository on GitHub holds the starters exactly as they ship in
// this build: `index.json` lists each one at its built-in revision, and each README (the page
// the 3-line prompt points a chat at) was generated from that revision.
//
//   npm run check:starters                 the repository index.html names
//   npm run check:starters -- owner/repo   another repository
//
// Run it before each deploy. It needs the network, so it is not part of `npm run verify`.
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  ALL_STARTERS,
  DEFAULT_STARTER_REF,
  systemRevision,
  verifyPublishedReadme,
} from '../src/core/index.ts';

const root = resolve(import.meta.dirname, '..');

async function repoFromPage() {
  const html = await readFile(resolve(root, 'index.html'), 'utf8');
  return /data-starter-repo="([^"]+)"/.exec(html)?.[1];
}

const repo = process.argv[2] ?? (await repoFromPage());
if (!repo) {
  console.error('No repository given, and index.html names none in data-starter-repo.');
  process.exit(2);
}

const base = `https://raw.githubusercontent.com/${repo}/${DEFAULT_STARTER_REF}`;

async function get(path) {
  try {
    const res = await fetch(`${base}/${path}`, { signal: AbortSignal.timeout(15_000) });
    return { status: res.status, text: res.ok ? await res.text() : '' };
  } catch (err) {
    return { status: 0, text: '', error: err instanceof Error ? err.message : String(err) };
  }
}

const problems = [];
const index = await get('index.json');
let listed = {};
if (index.status !== 200) {
  problems.push(
    `index.json: ${index.status ? `HTTP ${index.status}` : `not reachable (${index.error})`}. The repository must be public.`,
  );
} else {
  try {
    const data = JSON.parse(index.text);
    listed = Object.fromEntries((data.workflows ?? []).map((w) => [w.id, w.revision]));
  } catch {
    problems.push('index.json: not valid JSON.');
  }
}

for (const starter of ALL_STARTERS) {
  const revision = systemRevision(starter);
  const short = revision.slice(0, 12);
  if (index.status === 200) {
    const entry = listed[starter.id];
    if (!entry) problems.push(`${starter.id}: not listed in index.json.`);
    else if (!revision.startsWith(entry)) {
      problems.push(`${starter.id}: index.json lists revision ${entry}, this build has ${short}.`);
    }
  }
  const readme = await get(`${starter.id}/README.md`);
  if (readme.status !== 200) {
    problems.push(
      `${starter.id}/README.md: ${readme.status ? `HTTP ${readme.status}` : `not reachable (${readme.error})`}.`,
    );
  } else {
    const drift = verifyPublishedReadme(starter, readme.text);
    if (drift) problems.push(`${starter.id}/README.md: ${drift}`);
  }
}

if (problems.length) {
  console.error(`${repo} does not match this build's starters:`);
  for (const problem of problems) console.error(`  - ${problem}`);
  console.error(
    `\nRegenerate it with: npm run cli -- build-repo --repo ${repo} --out ./systems-repo`,
  );
  process.exit(1);
}
console.log(`${repo} holds all ${ALL_STARTERS.length} starters at this build's revisions.`);
