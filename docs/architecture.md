# Architecture (schema 3 · Launch Studio)

Agent Systems Studio is a static-first, zero-backend browser studio and pure-TypeScript core package (`@agent-sciences/builder`) focused on three workflows:

1. **Run in chat:** Supply task inputs, select a target platform (`chatgpt-paid`, `claude-paid`, `free-single-chat`, `claude-code`, `codex`), and copy either a complete self-contained prompt or a 3-line GitHub URL prompt.
2. **Share via GitHub:** Compile any workflow into a standalone 3-file folder (`README.md`, `diagram.svg`, `system.json`)—either at a repository root or inside a multi-workflow catalog (`index.json` + root `README.md`)—and load arbitrary public repositories directly from `raw.githubusercontent.com`.
3. **Build with 10 organizational building blocks over a 7-primitive kernel:** Compose **Explore** (`Unusual options`, `Work apart`), **Develop** (`Work alone`, `Split & map`, `Work together`), **Converge** (`Choose`, `Combine`, `Ask me`), and **Verify** (`Outside check`, `Test a counterexample`) in a top-to-bottom flow. Every step lowers cleanly to the 7 orthogonal `schemaVersion: 3` kernel primitives (`single`, `parallel`, `map`, `team`, `choose`, `human`, `check`), with trait-driven Inspectors, warnings checked against one chosen platform (plus any others the author asks for), and honest staged single-chat fallback.

## Module boundaries

```text
src/core/                  Pure TypeScript, zero React/DOM dependencies
├── schema.ts              Zod schemaVersion 3 (7 orthogonal primitives from 4 traits), shared isMainSessionStep helper, plain messages for other versions, cycle/retry validation, canonical SHA-256 revision
├── components.ts          Unified Layer-1 Component Registry (10 rail blocks, 11 component definitions, strict 1-to-1 resolveComponent & stepIconKind, safe convertStepToComponent, recipes, placeholder detection, and context-aware suggestions)
├── flow.ts                Top-to-bottom flow layout (rows, gutter lanes, input/output nodes), insertComponent (including 2-step Split & map), edge-derived boundary cues, and describePlacement
├── platforms.ts           5 target platform profiles, call estimation, 3-tier findings, and the author's warning for a step still with placeholder wording
├── compile.ts             Complete prompt compiler, per-step preview, 3-line prompt & README spec
├── diagram.ts             Dark-mode-safe standalone SVG renderer with mini-topology icons (no scripts/external fonts)
├── github.ts              GitHub URL parser, workflow & multi-workflow bundle + ZIP builder, index.json merge, raw CDN loader, and published README drift verification
└── starters.ts            Built-in starters, their bundled catalog, and whether a starter is published unchanged

src/cli.ts                 CLI wrapper (validate, prompt, svg, build-github, build-repo, fetch)

src/web/                   React + Vite SPA (no diagram library)
├── App.tsx                The one screen: top bar, palette, canvas, on-demand right panel; URL routing, the failed-load state, drafts, undo, picking up and placing steps
├── RunDialog.tsx          Run as a dialog: inputs, platform, which prompt is copied and why, numbered next steps
├── Palette.tsx            The 10 building blocks grouped under Explore · Develop · Converge · Verify: click to pick up, or drag onto a slot
├── Flow.tsx               Description, input node and compact cards with measured SVG connectors; slots to place or drop a step on; compact Suggested next pill strip; insert, duplicate, delete
├── TitleMenu.tsx          Menu behind the workflow title: loaded repo, starters, drafts, file actions
├── ChecksChip.tsx         The one platform control: readiness chip and its panel (choice, findings, also-check, estimate)
├── Inspector.tsx          Trait-driven right panel (zero top-level morph dropdowns + explicit Advanced → Change step type), inputs, or workflow details; a sheet on phones
├── icons.tsx              Inline UI icons and DESIGN.md 20×20 mini-topology SVGs
├── drafts.ts, prefs.ts    Per-workflow drafts and the remembered platform choice
├── Dialog.tsx             Modal on the native <dialog> element (focus, Escape, inert page behind)
├── ShareModal.tsx         A link to edit, or publishing to GitHub as ordered steps (.zip, upload link, 3-line prompt)
└── OpenRepoModal.tsx      One pasted GitHub link or owner/repo, or a local system.json
```

## Rules the app keeps

- **A step is placed, never dropped in.** A click on a palette row picks the step type up; a click on a slot in the flow places it (`held` in `App.tsx`, the `[data-slot]` buttons in `Flow.tsx`). Dragging shows the same slots. A workflow with no steps has one slot, so there a click places the step at once. After any step is added, `describePlacement` supplies the line that says where it went and whether the final output moved, and the connectors to mark.
- **"Ready" means ready.** `assessForAuthor` adds a warning for each step whose wording is still its type's default. The chip, the step cards and the Run dialog read that one list. `assessPlatform`, which the CLI and the published README read, is about platforms only.
- **A link that does not resolve is not handed out.** On load the app reads the starter repository's `index.json` (`fetchListedRevisions`) and offers a starter's 3-line prompt only while that repository lists it at this build's revision (`isPublishedStarter`). `npm run check:starters` makes the same comparison before a deploy.
- **A workflow that cannot be opened is not replaced.** A failed `?repo=`, an unknown `?system=`, a missing draft or a broken shared link shows the failure in place of the flow (`loadError` in `App.tsx`) and keeps the Run dialog closed.
- **Schema 3 is the contract.** `test/fixtures/schema-3-*.json` stand for packages already on GitHub. There is no migration from schema 2, which predates launch; the first schema change after launch brings one.

## Catalogs

A repository's `index.json` lists its workflows. The built-in starters ship as the same structure (`STARTER_CATALOG` in `starters.ts`), so the title menu lists starters and a loaded repository through one code path. An entry may carry an optional `group`; entries sharing a group are listed together under a collapsible heading, which is how the essay workflows stay out of the way of the practical starters. A workflow opened from the starter repository that matches a built-in starter opens as that starter (`matchOfficialStarter`), so it is one workflow however it was reached. When a workflow is published into a repository whose `index.json` is already loaded, Share regenerates that file with the workflow added or replaced (`mergeRepoIndex`).

## Future IR roadmap

Offline code backends (LangGraph, DSPy, Shepherd) and local API execution are intentionally deferred so launch stays simple and zero-backend. Because every `schemaVersion: 3` step has crisp organizational semantics and keeps `layout` out of `systemRevision()`, existing GitHub `system.json` files can lower cleanly into a formal Core IR later—see the Phase-1 RFC in [ir-spec.md](ir-spec.md).
