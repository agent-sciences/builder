# Contributing to Agent Systems Studio

Work from the repository root. Requires Node.js 22.18 or later (CI runs Node 22). Install locked dependencies and the pinned Playwright browser once:

```sh
npm ci
npm run browser:install
npm run verify
```

On Linux machines needing system browser libraries, run `npm run browser:install -- --with-deps`.

## Development loop

```sh
npm run dev           # Vite dev server for Studio UI
npm run check         # Prettier, ESLint, TypeScript, and Node unit tests
npm run format        # Format authored code and docs
npm run build         # TypeScript SDK/CLI (lib/) + production web bundle (dist/)
npm run test:browser  # Playwright end-to-end tests against dist/
npm run verify        # Full CI gate: check + build:lib + build:web + test:browser
```

## Architecture & guidelines

- Keep `src/core/` pure TypeScript with zero React or DOM dependencies (`schema.ts`, `flow.ts`, `templates.ts`, `platforms.ts`, `compile.ts`, `diagram.ts`, `github.ts`, `starters.ts`).
- Step positions are computed by `flowLayout()` from the wiring. The optional `layout` field is ignored by the app and stays excluded from `systemRevision()`.
- Use one name for each thing in the UI: "workflow", "step", "step type", "agent runs". Compiled prompt wording is frozen; changing what `compile.ts` emits means checking the affected published workflows in their target chat hosts.
- Never rely on `raw.githubusercontent.com/.../HEAD/...` or unconditional `api.github.com` calls in browser GitHub loading.
- Preserve honest capability warnings and mandatory single-context disclosures when targeting Free / single-chat sessions.
- Schema 3 is the contract with every package on GitHub. Do not edit `test/fixtures/schema-3-*.json`; a change that breaks them needs a migration.
- After changing a starter, regenerate and publish the starter repository, and run `npm run check:starters` before deploying.
- See [docs/architecture.md](docs/architecture.md) for the static-first architecture and [docs/ir-spec.md](docs/ir-spec.md) for the Phase-1 Core IR roadmap.
