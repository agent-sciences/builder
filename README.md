# Agent Systems Builder

Design, run, and share multi-agent workflows for **ChatGPT**, **Claude**, **Claude Code**, and **Codex**—with no API keys, accounts, or backend infrastructure.

Agent Systems Studio is an open-source [Agent Sciences Research Initiative (ASRI)](https://agent-sciences.org) companion tool for _Agent Management Science_. It focuses on three core jobs:

1. **Run workflows in chat:** Click **Run**, supply inputs (e.g., `Topic: A bear`), say where you will run it, and click **Copy prompt**. A workflow that is on GitHub unmodified copies a 3-line prompt; anything else copies a complete, self-contained prompt. Paste it into ChatGPT or Claude. A built-in starter counts as "on GitHub" only while the starter repository lists it at this build's revision, so Studio never hands out a link that does not resolve.
2. **Share workflows via GitHub (the 3-line prompt loop):** Export any workflow into a standalone folder (`README.md`, `diagram.svg`, `system.json`, plus `example-run.md` when it has an example run)—either at a repo root or inside a shared multi-workflow repository—containing a dark-mode-safe workflow diagram, a ready-to-paste 3-line prompt, an **Edit in Studio** link, and an inline execution spec. **Share** walks through it in order: say where it will live, download the zip, drag it onto GitHub's upload page, then share the prompt. A direct Studio link is offered beside it for sharing a workflow to edit.
3. **Build with 10 organizational building blocks:** Studio opens on the editor. Ten orthogonal moves — organized under **Explore** (**Sample diverse ideas**, **Work apart**), **Develop** (**Work alone**, **Divide the work**, **Work together**), **Converge** (**Choose**, **Combine**, **Ask me**), and **Verify** (**Outside check**, **Test a counterexample**) — sit in a palette beside a readable top-to-bottom flow, lowering cleanly to a 7-primitive `schemaVersion: 3` kernel. A click picks a block up, and a click on a slot in the flow places it (or drag it onto a slot), so a step is never added by accident or out of view. Studio then says where the step went and whether it now produces the final output. Each block opens a dedicated settings panel with starting examples (and explicit **Change step type** under **Advanced**); until a step has wording of its own the workflow is not "Ready". Warnings are checked against the platform you chose (and any others you ask for), and free-tier single-chat sessions get an honest staged fallback.

## Quick start

Open [Builder](https://agent-sciences.github.io/builder/) or [browse the published workflows](https://github.com/agent-sciences/systems). Pushing to `main` tests and deploys the editor to GitHub Pages. Local development requires Node.js 22.18 or later.

```sh
npm ci
npm run dev
```

Build the static editor and library:

```sh
npm run build
```

## Supplying files in chat

In **Workflow inputs**, set each input’s source to **Text**, **Chat attachment**, or **Text or chat attachment**. For a chat attachment, paste the copied prompt into your chat and attach the file to that message. For a text-or-attachment input, you can also paste text or load a text file in Builder. **Use example** explicitly selects the sample for that run. The prompt asks the chat to wait for missing, unreadable, or ambiguous required inputs. Optional files can be omitted.

## Sharing via GitHub (Single or Multi-Workflow Repos)

A single repository can host one workflow at its root (`README.md`, `diagram.svg`, `system.json`) or many workflows in subfolders alongside a root `README.md` catalog and `index.json`. Entries in `index.json` may carry an optional `group`, which Studio shows as a collapsible heading. Publishing a workflow into a repository that Studio has already loaded regenerates `index.json` for you:

```text
owner/systems/
├── README.md
├── index.json
├── write-a-story/
│   ├── README.md
│   ├── diagram.svg
│   └── system.json
└── create-an-image/
    ├── README.md
    ├── diagram.svg
    └── system.json
```

Users can invoke any shared workflow in ChatGPT or Claude with 3 lines:

```text
Please run the agent system defined at the URL below, using the inputs provided.
URL: https://github.com/owner/systems/tree/main/write-a-story
Topic: A bear
```

And open any public GitHub workflow directly in Studio via URL parameters (loaded directly from `raw.githubusercontent.com` without hitting `api.github.com` on `main`/`master`):

- `?repo=owner/repo&ref=main` — opens a single-workflow repo or a multi-workflow catalog
- `?repo=owner/repo&ref=main&path=write-a-story` — opens a specific subfolder workflow
- `?system=write-a-story` (or `?starter=write-a-story`) — opens a built-in starter
- add `&task=A+bear` to prefill the first input. Links with inputs open the Run dialog by default
- use `input.<id>=value` for each named input, including multi-input workflows
- add `&run=0` to open the workflow diagram first and prefill its inputs when the reader clicks **Run**
- add `&run=1` to open the Run dialog on arrival without an input

A link that cannot be opened (a missing repository, an unknown starter, a file from another schema version) shows that in place of a workflow. Studio never substitutes a different workflow, and never opens Run on one.

## Schema and starter repository

Workflow files are `schemaVersion: 3`. That version is the public contract for every package on GitHub: `test/fixtures/` holds a frozen schema 3 workflow and catalog, and a change that stops them loading, or changes the workflow's revision, needs a migration rather than an edit to the fixtures. Files from an earlier or a later schema version are refused with a plain message.

The separate [workflow catalog](https://github.com/agent-sciences/systems) contains the starters and the blog workflows. Its `index.json` drives the catalog in Builder. When updating a built-in starter, export it to a staging directory, merge the changed package and index entry into the catalog, then run `npm run check:starters` against the published revision. The CLI's `build-repo` command exports the bundled starters only.

Until the repository lists a starter at this build's revision, Run copies the full prompt for it.

## CLI

```sh
# Generate a complete multi-workflow GitHub repo for all built-in starters
npm run cli -- build-repo --repo agent-sciences/systems --out ./systems-repo

# Export a single workflow folder for GitHub
npm run cli -- build-github path/to/system.json --repo owner/repo --subdir my-flow --out ./my-flow

# Compile a direct-paste prompt or standalone SVG
npm run cli -- prompt path/to/system.json --target chatgpt-paid
npm run cli -- svg path/to/system.json --out diagram.svg

# Fetch a workflow from a public GitHub repo
npm run cli -- fetch --repo owner/repo --ref main --path write-a-story
```

## Verification

```sh
npm run check           # Prettier, ESLint, TypeScript, CLI build, and Node tests
npm run verify          # Full CI gate: check + build:web + Playwright
npm run check:starters  # The starter repository on GitHub matches this build (needs the network)
```
