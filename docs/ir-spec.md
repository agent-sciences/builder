# RFC: Execution Kernel IR, Lowering Pipeline, and Backend Conformance

**Status:** Future roadmap RFC (Revision 2). Builder ships the seven-primitive `schemaVersion: 3` authoring kernel described in [architecture.md](architecture.md).

**Scope:** `@agent-sciences/builder` and future external target runtimes (including Python/Shepherd and LangGraph)

**Companion docs:** [Architecture and execution contracts](architecture.md) · [Studio README](../README.md)

---

## 1. Motivation & Milestone Scope

> **Current v3.0 baseline:** Agent Systems Studio currently ships as a static, zero-backend authoring studio and prompt compiler built on the 7-primitive `schemaVersion: 3` Layer-1/2 authoring contract (`single`, `parallel`, `map`, `team`, `choose`, `human`, `check`; see [architecture.md](architecture.md)). The sections below preserve the post-v3.0 Execution Kernel IR RFC for lowering onto native/programmatic runtimes (LangGraph, Shepherd, and a reference interpreter).

Agent Systems aims to grow into a **portable runtime and open-source compiler at the modular layer above individual agents**—allowing researchers and practitioners to compose reusable organizational building blocks, run them natively, share them as verifiable packages, and compile one design down to heterogeneous platforms with different capability tiers (native runtime, LangGraph, ASRI [Shepherd](https://github.com/shepherd-agents/shepherd), Claude Code, Codex, and consumer chat).

The original `schemaVersion: 1` alpha exposed four structural limits that motivated this RFC:

1. **Closed, overloaded node taxonomy.** `nodeSchema` (`src/core/model.ts`) hardcodes six component kinds (`worker`, `explorers`, `team`, `sampler`, `gate`, `subsystem`) and assumes every node is an LLM call. Community authors cannot define or share new organizational patterns without forking core schemas, validators, planners, runtimes, and emitters.
2. **Duplicated, under-specified execution semantics.** Execution behavior is currently implemented separately across `src/runtime/execute.ts`, `src/core/emitters.ts`, and `src/core/compile.ts`. Without a normative graph-level transition boundary, even patched emitters diverge on observable behavior (for example, when two gates request concurrent revisions in the same wave).
3. **Unverified capability claims on export targets.** Target profiles (`src/core/targets.ts`) can declare capabilities as `enforced` by static assertion without binding-specific conformance evidence.
4. **Runtime and experiment coupling to text-only local calls.** `preflightExperiment()` (`src/core/experiments.ts`) hardcodes `localTarget()`, and `src/runtime/execute.ts` executes text-generation calls only. Real tools, evaluators, and external runtimes cannot yet participate as first-class experimental runners.

### Milestone 1 Scope Rule

This RFC deliberately separates a **small, fully specified mandatory Execution Kernel (`irVersion: 1`)** from **versioned optional features** (`boards`, `archives`, `dynamic maps`, `durable suspension`, and `parameterized sharing`).

> **First implementation milestone:** A formally specified Execution Kernel IR, one reference IR interpreter (replacing the source-AST loop in `src/runtime/execute.ts`), and demonstrated behavioral conformance with one additional backend.

Optional features remain part of the roadmap (Section 9), each gated behind explicit `requiredFeatures` declarations and added only when driven by a complete working AMS experiment.

---

## 2. Four-Layer Architecture

```text
Layer 1 · Authoring, Standard Pattern Library & Shareable Packages
  AgentSystem visual blocks, library patterns (Gate, Explorers, Team, ...),
  future parameterized community components & evidence-backed packages
                                      │
                                      ▼  [validate + expand patterns + attach sourceMap]
Layer 2 · Execution Kernel IR (ProgramIR, irVersion: 1, language-neutral JSON)
  Normative settled-wave graph kernel · Pure vs. External Invocation vs. Scoped Call
  Explicit ResourceContracts · Versioned requiredFeatures · Canonical serialization
                                      │
                                      ▼  [Prepare: resolve bindings + check capabilities + lower]
Layer 3 · Bound Execution Plan (immutable plan hash + transformations + obligations)
  Semantic-preserving lowerings, disclosed prompt degradations, or hard blocks
                                      │
                                      ▼  [Execute / Emit via pluggable backend contracts]
Layer 4 · Target Backends + Binding-Specific Conformance Suite
  ┌─────────────────────┬─────────────────────┬───────────────────┬──────────────────┐
  │ Native AS Runtime   │ LangGraph Backend   │ Shepherd Backend  │ Prompt Backends  │
  │ (reference Kernel   │ (Pregel superstep   │ (pinned version   │ (Claude Code,    │
  │  IR interpreter)    │  mapping)           │  binding)         │  Codex, Chat)    │
  └─────────────────────┴─────────────────────┴───────────────────┴──────────────────┘
                                      │
                                      ▼  [uniform RunRecord trace schema]
                     Experiments · Blinded & Programmatic Scorers · Evidence Cards
```

**Layer boundary principle:** Humans author and share **Layer 1** (`AgentSystem` and ergonomic library patterns), not raw `ProgramIR` JSON. `ProgramIR` is the machine-targeted assembly layer that runtimes and compilers implement once. Non-semantic `sourceMap` and `patternHint` annotations carry Layer 1 structure through lowering so diagnostics, UI highlighting, and Markdown prompt targets stay human-readable.

---

## 3. Mandatory Execution Kernel (`ProgramIR`, `irVersion: 1`)

### 3.1 Program, Graph, and Step Structure

The kernel keeps a clean hierarchy: a **Program** contains named **Graphs**, each Graph executes **Steps** across settled waves, and each Step contains an internal **OperationGraph** plus a **PublicationRule**.

```ts
export type ProgramIR = {
  irVersion: 1;
  entry: GraphId;

  graphs: Record<GraphId, GraphIR>;
  schemas: Record<SchemaId, ValueSchema>;

  /** External capabilities and bindings required by invoke ops; resolved at Prepare time. */
  imports: Record<BindingName, InvocationContract>;
  resources: Record<ResourceName, ResourceContract>;

  /** Optional versioned features required to execute this program (empty for kernel-only). */
  requiredFeatures: FeatureRequirement[];

  /** Non-semantic mapping back to Layer 1 source IDs and pattern annotations (excluded from hashes). */
  sourceMap?: Record<IRId, SourceAnnotation>;
};

export type GraphIR = {
  inputs: PortContract[];
  steps: StepIR[];
  outputs: OutputBinding[];
  revisions: RevisionRule[];
  scheduling: 'settled-waves';
};

export type StepIR = {
  id: StepId;
  inputs: InputBinding[];
  activation: {
    join: 'all' | 'any';
    /** Optional ports supply data when present, but never activate an inactive step. */
    requiredPorts: PortId[];
  };
  body: OperationGraph;
  publication: PublicationRule;
};
```

Unknown entries in `requiredFeatures` **must** fail validation or preparation rather than being silently ignored. A backend implementing only the mandatory kernel can execute all current alpha workflows without also implementing live sessions, boards, archives, dynamic maps, or durable human checkpoints.

### 3.2 Three Orthogonal Operation Classes & Explicit Effects

Inside `StepIR.body` (`OperationGraph`), every operation belongs to one of three distinct classes:

| Operation class  | Purpose                                                                                                                                                                                    | Effect & compiler contract                                                                                                                                                                                             |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`pure`**       | Deterministic value transformations over supplied inputs (context/prompt assembly, ordered report collection, structured vote aggregation, schema normalization, threshold warning checks) | Zero external effects; deterministic; safe to inline or inspect statically.                                                                                                                                            |
| **`invoke`**     | Work delegated outside the kernel to a bound external target via an `InvocationContract` (`model_call`, `agent_session`, `tool_invocation`, or `evaluator`)                                | **Effectful and potentially nondeterministic.** Even non-LLM tools (shell commands, test suites, graders, MCP tools) may touch mutable files, clocks, networks, or randomness and are **never** assumed deterministic. |
| **`call_graph`** | Scoped invocation of another `GraphIR` through explicit input/output port bindings                                                                                                         | Inherits parent hard requirements (`enforcement: 'runtime'`, `workspaceIsolation: true`) and shares the parent run's concurrency pool, call ceiling, and deadline.                                                     |

Key kernel invariants on `invoke`:

- **Distinct accounting for `model_call` vs. `agent_session`:** One stateless model request and a multi-turn, tool-using agent session are different operations with different cost, concurrency-slot (`model-calls` vs. `agent-sessions`), and accounting contracts.
- **No deduplication of identical invocations:** Two identical `invoke` operations (e.g., two isolated explorers given the same prompt and inputs) are distinct stochastic samples and distinct budget events. Lowering passes and runtimes must never memoize, CSE, or eliminate them as pure expressions.
- **Explicit `InvocationContract`:** Declares input/output `SchemaId`s, invocation kind (`model_call | agent_session | tool_invocation | evaluator`), required `ResourceName`s, enforcement floor (`default | runtime | instruction`), nondeterminism/side-effect profile, cancellation behavior, and accounting unit.

### 3.3 Resources (`ResourceContract`)

A `ResourceContract` declares a named capability or shared asset required by invocations or scopes (for example, workspace read access, isolated copy-on-write workspace, shell execution, or—in Phase 2+—a versioned board or archive), together with permitted operations (`read`, `write`, `append`, `snapshot`, `fork`) and lifetime expectations.

Concrete bindings, credentials, filesystem paths, and MCP endpoints are **never** stored in `ProgramIR` or `SystemPackage`; they are supplied separately during **Prepare** (Section 7).

### 3.4 Canonical Serialization & Cross-Language Identity

JSON serialization alone does not guarantee identical hashes across TypeScript, Python, and other runtimes (key ordering, `-0`/float formatting, Unicode escaping). `irVersion: 1` therefore defines a canonical serialization profile:

- UTF-8, lexicographically sorted object keys, no insignificant whitespace, normalized numeric representation, and omitted `undefined` fields.
- **Semantic hashes** (`irRevision`, `sourceRevision`) **exclude** `sourceMap`, display descriptions, and visual layout metadata, and **include** all graphs, schemas, contracts, revisions, and `requiredFeatures`.
- The conformance suite includes cross-language **canonical hash test vectors** (`H01`–`H04`) that every language implementation must match byte-for-byte.

---

## 4. Normative Execution Semantics

An IR specification must define **state transitions**, not just JSON shapes. The rules below are normative for every kernel-conforming runtime and backend.

### 4.1 The Settled-Wave Graph Transition

Every `GraphIR` with `scheduling: 'settled-waves'` executes a loop of atomic wave transitions until all steps are settled (`done | skipped`) and no revision is triggered:

> **Wave transition:** Determine eligible & skipped steps → Execute eligible steps concurrently → Collect & validate wave outputs → Reconcile all wave revisions → Atomically publish next graph state.

1. **Eligibility & Skipping (to quiescence):**
   - For each unsettled step whose incoming dataflow predecessors are all settled (`done | skipped`), gather active incoming artifacts.
   - A step is **eligible** iff at least one incoming dataflow edge produced an active artifact **and** either `activation.join === 'any'` or every port in `activation.requiredPorts` has an active artifact. (Optional ports never activate an otherwise inactive step.)
   - Any unsettled step whose predecessors are all settled and that fails eligibility is marked `skipped` (`node.skipped`), which may in turn settle downstream steps within the same eligibility pass.
   - If no step is eligible and unsettled steps remain, fail explicitly (unresolvable dependency).
2. **Concurrent Wave Execution:**
   - Execute all eligible steps in the wave concurrently under the shared concurrency pool, call ceiling, and abort signal.
   - **Wave isolation:** Outputs produced during wave $t$ are **not visible** to sibling steps in wave $t$; they become visible only after atomic publication at the end of wave $t$.
   - Inside a step, `OperationGraph` obeys its own data dependencies and shares the run's concurrency pool and abort signal.
3. **Result Collection & Port Validation:**
   - Validate every published artifact against its port's `ValueSchema`.
   - Each step's `PublicationRule` publishes either unconditional named outputs or **exactly one** selected outcome case (e.g., one of `accept`, `revise`, `reject`).
   - **Exclusive-port collision rule:** If two or more active edges deliver artifacts to the same `(stepId, portId)` or `(output, portId)`, execution **must fail explicitly** rather than silently overwriting.
4. **Revision Reconciliation (Wave-Wide):**
   - Inspect all `RevisionRule`s activated by publications produced in wave $t$ **together** before launching any re-execution.
   - Each rule has a scoped counter keyed by `(scopePath, rule.id)` that persists across re-entry into enclosing scopes.
   - If `used >= rule.maxRetries`: rewrite the originating step's publication to its configured exhaustion outcome (`decision: 'reject'`, `exhausted: true`), emit `retry.exhausted`, and do not invalidate upstream steps.
   - Otherwise: increment the scoped counter, stage the feedback payload onto `(rule.targetStep, rule.targetPort)`, and add `rule.targetStep` plus all steps reachable from `rule.targetStep` via forward dataflow edges to the wave's invalidation set.
   - **Feedback collision rule:** If two active revisions in the same wave target the **same** `(targetStep, targetPort)`, fail explicitly.
   - **Simultaneous non-colliding revisions:** If two active revisions in the same wave target the same `targetStep` on **distinct** feedback ports (or invalidate overlapping descendants), both feedback payloads are staged together and reconciled in one atomic publication, so `targetStep` re-executes **once** in wave $t+1$ receiving both objections (eliminating the race/order-dependence seen in sequential loops).
5. **Atomic State Publication:**
   - Commit all wave outputs; remove status, outputs, and stale inner feedback for every step in the invalidation set; install staged feedback for the next wave; emit wave transition events.
   - **Scope of atomicity:** Publication is atomic with respect to downstream graph consumers. It does **not** imply that external side effects inside `invoke` operations (e.g., filesystem writes or external API calls) are transactional.

### 4.2 Failure, Cancellation, Repair, and Budgets

- **Abort on first unrecoverable failure:** An unrecoverable failure in any invocation immediately triggers the shared abort controller; queued invocations emit `call.skipped`, in-flight siblings emit `call.aborted`, and the `RunRecord` retains all completed events, partial outputs, and reported token usage.
- **Structured-output repair:** When an `invoke` with a structured response schema returns malformed output flagged as repairable, a runtime may execute **at most one** explicitly logged repair invocation (`call.repair`) counted against the shared call budget. No implicit network retries may silently repeat paid calls.
- **Shared nested budgets:** `call_graph` scopes share one parent concurrency semaphore, one call budget, and one elapsed-time deadline.

### 4.3 Normative Specification Checklist for Future Operations & Features

Any future kernel operation or optional feature RFC **must** explicitly specify all eight items before implementation:

1. Input/output schemas and validation rules
2. Eligibility and completion conditions
3. Information and resource visibility boundaries
4. Observable effects, nondeterminism, and accounting units
5. Failure, cancellation, and retry behavior
6. State lifetime and stable identity rules
7. Valid lowering transformations and their checked preconditions
8. Required `RunRecord` trace obligations and conformance fixtures

---

## 5. Standard Library Pattern Expansion (Layer 1 → Kernel IR)

Every existing alpha v1 `AgentSystem` construct is treated as an ergonomic **Layer 1 library pattern** with an explicit, lossless expansion into `ProgramIR` v1:

| Alpha v1 construct                | Explicit Kernel IR expansion                                                                                                                                                                                                                                                                 |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `worker`                          | One `StepIR` containing a single `invoke(model_call)` → unconditional `result` publication.                                                                                                                                                                                                  |
| `explorers` ($N$, `assignments`)  | One `StepIR`: `pure` per-index instruction assembly → $N$ parallel `invoke(model_call)` ops (no peer inputs) → `pure` ordered `collect` → `results` publication.                                                                                                                             |
| `team` (`rounds`, $N$, $R$)       | $R$ sequential rounds inside `StepIR` (or $R$ chained steps): for each round $r$, `pure` context construction supplying `ownPrior` separately from round $r-1$ `peerReports` → $N$ parallel `invoke(model_call)` → `pure` barrier collect; followed by final synthesis `invoke(model_call)`. |
| `team` (`sequential`, $N$, $R$)   | $R \times N$ ordered `invoke(model_call)` ops, each receiving accumulated prior reports via `pure` context assembly, followed by final synthesis `invoke(model_call)`.                                                                                                                       |
| `team` (`live`, $N$, $R$)         | Requires `requiredFeatures: ["live-sessions@1"]`; $N$ simultaneous `invoke(agent_session)` participants with round barrier + final synthesis.                                                                                                                                                |
| `sampler` (`count`, `tail`)       | One `invoke(model_call, schema: candidates)` → `pure` unique-ID normalization & tail-threshold warning check → `candidates` publication.                                                                                                                                                     |
| `gate` ($N$, `criterion`, `rule`) | One `StepIR`: $N$ parallel `invoke(model_call, schema: decision)` evaluators → `pure` collect → `pure` aggregate (`unanimous \| majority`) → exclusive `publication` of `accept`, `revise`, or `reject`.                                                                                     |
| `subsystem` (`systemId`)          | One `StepIR` executing `call_graph(childGraphId)` with explicit port mappings, transitive dependency closure, and inherited hard requirements.                                                                                                                                               |
| `link` (`kind: 'retry'`)          | `RevisionRule` on the enclosing `GraphIR` with precomputed forward-reachable invalidation set and scoped `maxRetries` key.                                                                                                                                                                   |

### Preserving Pattern Structure for Prompt Targets

Prompt backends (`Claude Code`, `Codex`, `Paid Chat`, `Single Chat`) must remain ergonomic and human-readable—emitting _"3 isolated explorers"_ or _"3 workers across 2 rounds"_ rather than unrolled low-level operations.

To support this cleanly without re-introducing separate ad-hoc validators:

- Pattern expansion attaches structured `SourceAnnotation` entries in `ProgramIR.sourceMap` (identifying the originating Layer 1 pattern kind, parameters, and human labels).
- Prompt backends run through the exact same **Prepare** compatibility and capability check over `ProgramIR`, and may use `sourceMap` pattern annotations during **Emit** to render concise, idiomatic Markdown workflows that faithfully reflect the checked `BoundPlan`.

---

## 6. State-Transition Operations & Capability-Gated Lowering

### 6.1 Five Distinct Operations (Never Conflated)

Revision, replay, state restoration, branching, and crash recovery have fundamentally different semantics and **must not** be conflated:

| Operation                  | Normative meaning                                                                                                                                                              |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Revision**               | Re-execute affected graph steps (usually with new feedback) after invalidating downstream graph artifacts. Consumes fresh budget and may produce different stochastic outputs. |
| **Recorded-result replay** | Reuse explicitly specified recorded observations without re-invoking external models or tools.                                                                                 |
| **Restore**                | Revert explicitly identified state and versioned resources (e.g., workspace files) to a prior snapshot/checkpoint.                                                             |
| **Fork**                   | Create a new independent continuation branching from an identified state/resource snapshot.                                                                                    |
| **Resume**                 | Continue an interrupted execution under an explicit recovery policy distinguishing completed calls from unknown in-flight outcomes.                                            |

> **Explicit rule — no generic `replay-rollback` lowering:** Re-running invalidated steps is **Revision**, not **Restore**. Even with isolated model calls, re-execution produces new stochastic samples, consumes additional call/time budget, and does **not** restore modified files inside a sandboxed workspace. A backend may implement one operation using another **only** under explicitly checked preconditions recorded in the `BoundPlan`.

### 6.2 Three Lowering Outcomes

Given `(ProgramIR, TargetProfile, TargetBindings, LoweringPolicy)`, **Prepare** classifies every requirement into one of three explicit outcomes:

1. **Semantic-preserving lowering (`status: 'adapted'`):**
   - `queue-independent-workers`: execute $N$ independent invocations through $K < N$ slots while preserving frozen inputs, worker order, and the collection barrier.
   - `inline-scope`: flatten a non-isolated `call_graph` into prefixed IDs on targets without nested graph primitives, preserving scoped retry counters and shared concurrency/call limits.
2. **Disclosed degradation (`status: 'conditional' | 'degraded'`, prompt targets only, blocked if `hard: true`):**
   - `instruction-enforcement`: coordinator-followed instructions on agentic hosts (Claude Code, Codex, Paid Chat).
   - `single-context-walkthrough`: sequential single-chat execution with mandatory shared-context disclosure.
3. **Hard block (`status: 'blocked'`):**
   - Any unsatisfied `hard: true` requirement (`enforcement: 'runtime'`, `workspaceIsolation: true`).
   - Any unsupported entry in `requiredFeatures` or unbound `InvocationContract` / `ResourceContract`.
   - Any `live` session requirement where `liveMessaging` is unsupported or simultaneous `agent-sessions` $< N$.

---

## 7. Pluggable Backend Architecture (`Prepare / Execute / Emit`)

To support arbitrary external runtimes and ecosystems without leaking native-runtime assumptions (`provider: 'openai' | 'anthropic' | 'simulation'` in `src/core/model.ts`), the backend contract separates three responsibilities:

```ts
export interface TargetPlanner {
  readonly id: string;
  readonly group: 'native' | 'prompt' | 'code' | 'external';
  readonly label: string;
  readonly shortNote: string;

  /** Capability profile linked to binding-specific conformance evidence when tested. */
  profile(bindings?: TargetBindings): TargetProfile;

  /**
   * Resolve bindings, validate requiredFeatures and contracts, apply valid rewrites
   * (preserving sourceMap and re-validating), and return an immutable BoundPlan.
   */
  prepare(program: ProgramIR, bindings: TargetBindings, policy: LoweringPolicy): BoundPlan;
}

export interface RunnableBackend extends TargetPlanner {
  execute(plan: BoundPlan, inputs: Values, options?: ExecutionOptions): Promise<RunRecord>;
}

export interface EmitBackend extends TargetPlanner {
  emit(plan: BoundPlan, inputs?: Values): CompiledArtifact;
}
```

- **`BoundPlan`** records `sourceRevision`, `irRevision`, `planRevision`, adapter/runtime versions, resolved non-secret binding metadata, applied transformations, diagnostics, and outstanding obligations.
- **Native AS Runtime (`@agent-sciences/systems/runtime`):** Implements `RunnableBackend` as the reference `ProgramIR` interpreter; OpenAI/Anthropic/Ollama/simulation provider settings live inside the native runtime's `TargetBindings`, not in the universal backend interface.
- **LangGraph Backend:** Maps settled-wave steps onto LangGraph's Pregel superstep model (which naturally separates planning, execution, and atomic state updates), verified by the kernel conformance suite rather than ad-hoc string templates.
- **Shepherd Backend:** Must bind and pin to a specific released version/commit of `shepherd-agents/shepherd`. Note that published Shepherd `v0.3.0` documentation covers retained runs and explicit settlement while listing task-as-value delegation and public replay as future work; the Shepherd adapter must match the actual pinned release API and report `evidence.kind: 'documented'` until its pinned adapter passes conformance.
- **Prompt Backends (Claude Code, Codex, Paid/Free Chat, generic host):** Implement `EmitBackend`, consuming `BoundPlan` plus `sourceMap` pattern annotations.

---

## 8. Shared Behavioral Conformance Suite & Binding-Specific Evidence

To enforce _"a profile claim alone is not verification"_, language-neutral conformance fixtures live under `conformance/`:

### 8.1 Mandatory Kernel Conformance Suite (`K01`–`K11` + Hash Vectors)

Each fixture provides a `ProgramIR` JSON document, deterministic mock `InvocationHandler` responses, budgets, and required assertions on the resulting `RunRecord`:

| Fixture ID                                     | Normative kernel contract verified                                                                                                                                                                           |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `H01`–`H04`                                    | Cross-language canonical serialization and `irRevision` / `planRevision` hash vectors.                                                                                                                       |
| `K01-fresh-context-isolation`                  | Parallel invocations receive only bound inputs; adapter mutations and sibling outputs never leak.                                                                                                            |
| `K02-queued-worker-ordering`                   | 7 isolated invocations on concurrency 6 cap active calls at 6, freeze inputs, and collect in worker order `1..7`.                                                                                            |
| `K03-round-barrier-and-own-prior`              | Round 2 sees own round-1 output separately from peers' round-1 outputs; round 2 never starts before round 1 settles.                                                                                         |
| `K04-inactive-branch-skipping`                 | Inactive post-gate branches—including steps whose inputs are all optional—are skipped and never invoked.                                                                                                     |
| `K05-retry-invalidation-and-feedback-clearing` | Revision clears stale downstream outputs and clears stale inner feedback on outer retries; unaffected upstream branches do not re-run.                                                                       |
| `K06-simultaneous-revisions`                   | Two gates requesting revisions in the same wave targeting distinct feedback ports on an upstream step reconcile atomically into one re-execution receiving both objections (no order-dependent extra draft). |
| `K07-retry-exhaustion-and-scoped-counters`     | Exhausting `maxRetries` rewrites publication to `reject` (`exhausted: true`); scoped counters persist across `call_graph` re-entry.                                                                          |
| `K08-nested-shared-concurrency-ceiling`        | Parallel `call_graph` invocations share one parent concurrency pool rather than multiplying slots.                                                                                                           |
| `K09-port-and-feedback-collision`              | Two simultaneous active artifacts at one data port or two concurrent revisions targeting one feedback port fail explicitly.                                                                                  |
| `K10-abort-and-cancellation`                   | First unrecoverable failure or external cancellation aborts queued (`call.skipped`) and in-flight (`call.aborted`) siblings while retaining partial events and usage.                                        |
| `K11-structured-repair-and-budget`             | Malformed structured output triggers at most one logged `call.repair` counted against `maxCalls`; truncated/non-repairable errors fail immediately without retry.                                            |

### 8.2 Binding-Specific Conformance Reports

A conformance runner emits `conformance-report.schema.json` identifying:

- `backendId`, `adapterVersion`, `runtimeVersion`, `featureProfile`, `environment` (OS/runtime), `commitHash`, `timestamp`, and per-fixture pass/fail results.
- A `TargetProfile` may declare `evidence.kind: 'tested'` **only** for capabilities backed by passing fixtures for that specific binding.
- Passing fixture tests verifies structural kernel semantics for that binding; it does **not** certify arbitrary host sandboxes or guarantee identical stochastic model outputs.

---

## 9. Versioned Optional Features (Phase 2+ Roadmap)

Each capability below is an explicitly versioned optional feature (`requiredFeatures`) with its own normative transition rules and independent conformance suite, introduced one complete working AMS example at a time:

1. **External Invocation Contracts & Real Evaluators (`external-invocations@1`):**
   - Full `tool_invocation` and `evaluator` bindings with explicit side-effect/nondeterminism declarations, resource access, and accounting.
   - **Driving example:** AMS Finding 3's `"win twice"` prompt-optimization experiment (LLM proposer + real evaluator executing candidate prompts across two fresh case splits) and **target-agnostic `Experiments`** (decoupling `preflightExperiment()` from `localTarget()`, supporting any `RunnableBackend`, pluggable programmatic scorers alongside blinded human review, and paired per-case statistics across $K \ge 2$ variants).
2. **Versioned Communication & State Resources (`versioned-resources@1`):**
   - Models shared/scoped message boards and trajectory archives as versioned resources with explicit read, publication, conflict, and lifetime contracts (`round`, `revision`, `scope`, `run`, or `durable`).
   - Requires stable random-draw identities and captured turn-revisions for probabilistic peer reading (e.g., AMS Finding 1's $p = 0.25$ condition: capture permitted board revision at turn start → draw read decision with recorded seed/ID → select eligible peer uniformly → record selection and revision).
   - Experimental trials must explicitly reset or fork shared resources so one variant can never pollute another.
   - **Driving examples:** Finding 1 (25% intermittent peer reading) and Finding 2 (ProgramLab local + global team boards).
3. **Dynamic Cardinality Maps (`dynamic-map@1`):**
   - Runtime-sized fan-out over collections with normative rules for bounded cardinality, deterministic child scope identities, collection ordering, empty-input behavior, shared budgets, and cancellation.
   - **Driving example:** Full ArXivMath prover (trajectory archive + dynamic 4-agent proof team per discovered candidate answer).
4. **Durable Suspension, Checkpoints & Recovery (`durable-checkpoints@1`):**
   - Supports `human_checkpoint` interrupts (ASRI _AI and Human Agency_) and crash recovery.
   - Explicitly addresses the external-effect boundary: an append-only event log alone cannot resolve a crash occurring after an external side effect succeeds but before its receipt is persisted. Recovery policies must distinguish **known completion** from **unknown outcome** and rely on idempotency keys or reconciliation hooks where supported.
5. **Parameterized Authoring Components & Open-Source Registry (Layer 1 v2):**
   - Structural parameters and pluggable child-scope slots on reusable `AgentSystem` packages, resolved during Layer 1 → Layer 2 expansion.
   - Content-addressed external imports (`github:owner/repo@<commit>#<systemId>` or registry `pkg@semver`), materialized into frozen `Snapshot`s.
   - Evidence-backed system cards attaching revision-verified experiment summaries (baseline delta, cost/call multiplier, tested bindings) to shared packages, with secrets/paths isolated in separate local binding manifests.

---

## 10. Implementation Sequence (Kernel-First)

To keep `npm run verify` green throughout and eliminate dual source-level vs. IR interpreters early:

1. **Step 1 — Normative Kernel transitions & conformance fixtures:** Specify the settled-wave transition rules, canonical serialization + hash test vectors (`H01`–`H04`), and JSON fixtures `K01`–`K11` (explicitly adding `K06-simultaneous-revisions` alongside existing runtime, retry, and budget tests).
2. **Step 2 — Source lowering + reference IR interpreter together:** Implement `src/core/ir.ts` (`ProgramIR` schema + `lowerToIR(system, library)` with `sourceMap` annotations) and refactor `src/runtime/execute.ts` into the reference `ProgramIR` interpreter. Prove full parity against all existing tests and `K01`–`K11`.
3. **Step 3 — Move one additional execution path onto `ProgramIR`:** Route one second backend (e.g., LangGraph or a pinned Python runner) through `ProgramIR` and prove behavioral agreement across `K01`–`K11` before generalizing the registry to `Prepare / Execute / Emit` (`TargetPlanner`, `RunnableBackend`, `EmitBackend`).
4. **Step 4 — External invocation contracts & real evaluator:** Ship `external-invocations@1` driven end-to-end by Finding 3's `"win twice"` experiment, exercising real evaluator bindings, effect accounting, and target-agnostic `Experiments`.
5. **Step 5 — Dynamic maps & versioned resources:** Ship `versioned-resources@1` and `dynamic-map@1` driven by one complete AMS research system (intermittent peer reading / local+global boards / trajectory-archive prover), with explicit lifetime, RNG identity, and trial-isolation conformance tests.
6. **Step 6 — Durable suspension & recovery:** Ship `durable-checkpoints@1` once idempotency and unknown-outcome recovery semantics are formally specified and tested.

---

## 11. Non-Goals (for Phase 1)

- **No hosted multi-tenant SaaS or cloud scheduler:** Execution remains local-first and user-owned; cloud orchestration is an optional external backend.
- **No silent auto-migration of obsolete alpha files:** Retain strict format validation until `irVersion: 1` stabilizes.
- **No conflating structural conformance with empirical accuracy or sandbox certification:** Passing `K01`–`K11` proves structural isolation, routing, revision reconciliation, and budget enforcement for a tested binding—not identical stochastic model outputs, task quality (the job of `Experiments`), or arbitrary host OS isolation.
