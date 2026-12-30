# 🤖 AGENTS.md - Coding Guidelines for NEAT-AI

This file is the single source of truth for **this repository's** coding
conventions, project terminology, and development workflows in NEAT-AI
(NeuroEvolution of Augmenting Topologies — Artificial Intelligence). The
engineering policy shared across the whole repository family is owned by
[`docs/ENGINEERING_PRINCIPLES.md`](./docs/ENGINEERING_PRINCIPLES.md) and is
linked, never restated, from here. All contributors (human and AI) follow both.

> [!IMPORTANT]
> **Shared engineering policy lives once, in
> [`docs/ENGINEERING_PRINCIPLES.md`](./docs/ENGINEERING_PRINCIPLES.md)** — read
> it before changing behaviour. This file holds only what is specific to _this_
> repository: terminology, invariants, and the local mechanics of those
> principles. It is written for human contributors and AI coding agents alike;
> humans arriving via [`CONTRIBUTING.md`](./CONTRIBUTING.md) are pointed at the
> same policy document, so there is no agent-only dialect. When in doubt, follow
> the conventions described here rather than assuming defaults from other
> projects.

## 📌 Summary and where to go next

This file collects the **conventions that apply across every subsystem** —
terminology, the two critical invariants (neuron UUID stability and semantic
version stability), the WASM (WebAssembly) compute contract, and the testing /
logging policies. It assumes you have already met the project via
[`README.md`](./README.md); it does **not** re-explain what NEAT-AI does.

For deep dives on a single topic, follow the dedicated docs (full index in
[`docs/README.md`](./docs/README.md)):

- **Family-wide engineering principles** —
  [`docs/ENGINEERING_PRINCIPLES.md`](./docs/ENGINEERING_PRINCIPLES.md). The
  canonical policy this file defers to; read it before changing behaviour.
- **Incident learning** — significant failures get a blameless review under
  [principle 13](./docs/ENGINEERING_PRINCIPLES.md#13-learn-from-significant-failures-without-blame);
  records and the template live in
  [`docs/incidents/`](./docs/incidents/README.md).
- **Activation / squash functions** —
  [`docs/ACTIVATION_FUNCTIONS.md`](./docs/ACTIVATION_FUNCTIONS.md) and
  [`src/methods/activations/README.md`](./src/methods/activations/README.md).
- **Neuron UUID rules** — quality-gate test
  [`test/creature/NeuronUuidStability.ts`](./test/creature/NeuronUuidStability.ts);
  identity vs runtime integer `id` lives in
  [`src/architecture/NeuronId.ts`](./src/architecture/NeuronId.ts) (Issue
  #1958).
- **Semantic version rules** — quality-gate test
  [`test/creature/SemanticVersionStability.ts`](./test/creature/SemanticVersionStability.ts).
- **Synapse identity `(from, to, type)`** — the rule and its API are in
  [Synapse identity](#-synapse-identity-from-to-type-issue-3873) below; the key
  itself lives in
  [`src/architecture/SynapseKey.ts`](./src/architecture/SynapseKey.ts) (Issue
  #3873).
- **Cross-engine creature JSON contract** — the golden creature fixtures
  [`test/fixtures/golden/README.md`](./test/fixtures/golden/README.md); gate
  test
  [`test/creature/GoldenMetadataRoundTrip.ts`](./test/creature/GoldenMetadataRoundTrip.ts)
  (Issue #3752, memetic coverage Issue #3814). Adding a persisted field to the
  creature interfaces means extending those fixtures in the same change, and
  every committed fixture must parse in every engine. (Issue #3752). Adding a
  persisted field to the creature interfaces means extending that fixture in the
  same change.
- **`creatureValidate` conformance corpus** — the language-neutral JSON cases
  [`test/fixtures/validate/README.md`](./test/fixtures/validate/README.md); gate
  test
  [`test/validate/CreatureValidateConformance.ts`](./test/validate/CreatureValidateConformance.ts)
  (Issue #3801). The corpus describes current behaviour so NEAT-AI-core can port
  validation against it — changing a validation rule means changing the rule and
  its case together.
- **Breeding corpora** — the language-neutral JSON cases
  [`test/fixtures/breed/README.md`](./test/fixtures/breed/README.md); gate test
  [`test/breed/RustAlignmentParity.ts`](./test/breed/RustAlignmentParity.ts)
  (Issue #4474). It records how the TypeScript lined a father up with a mother.
  NEAT-AI-core now does (Issue #4478), so the recorded answers are final.
- **Weight/bias magnitude penalty** — the language-neutral corpus
  [`test/fixtures/scoring/README.md`](./test/fixtures/scoring/README.md); gate
  test
  [`test/score/MagnitudeSelectionPressure.ts`](./test/score/MagnitudeSelectionPressure.ts)
  (Issue #3881). Every decade of magnitude costs the same, and every value — not
  just the largest — carries a gradient. NEAT-AI-core's `neat-core/src/score.rs`
  owns the formula; the TypeScript gate exercises it through WASM. Changing the
  curve, the decade cap, or `MAGNITUDE_COST` means changing core and the shared
  corpus in the same change.
- **Evolution fixtures** — one whole generation and the merging of finished
  work, in language-neutral JSON
  [`test/fixtures/evolution/README.md`](./test/fixtures/evolution/README.md);
  gate tests
  [`test/evolution/FirstGenerationReplay.ts`](./test/evolution/FirstGenerationReplay.ts)
  and
  [`test/evolution/CompletedResultsReplay.ts`](./test/evolution/CompletedResultsReplay.ts)
  (Issue #4493). The Rust loop is ported against them, so changing what a
  generation does means recording them again in the same change. The longer runs
  it has to match are frozen in
  [`bench/evolution/README.md`](./bench/evolution/README.md).
- **Training lifecycle fixtures** — recorded `trainDir` runs in JSON
  [`test/fixtures/training/README.md`](./test/fixtures/training/README.md); gate
  test
  [`test/architecture/training/TrainingLifecycleParity.ts`](./test/architecture/training/TrainingLifecycleParity.ts)
  (Issue #4489).
  [`neat-ai/tests/training_lifecycle.rs`](./neat-ai/tests/training_lifecycle.rs)
  reads the same cases. They record what `trainDir` did before its lifecycle
  logic moved to Rust, so change an answer only when training is meant to behave
  differently.
- **Crossover corpus** — the language-neutral JSON cases
  [`test/fixtures/breed/crossover/README.md`](./test/fixtures/breed/crossover/README.md);
  gate test
  [`test/breed/RustCrossoverParity.ts`](./test/breed/RustCrossoverParity.ts)
  (Issue #4475). It records the child the TypeScript made from given parents and
  random answers. NEAT-AI-core's `breed` now makes the child (Issue #4479) and
  has to give the same one, so the recorded answers are final.
- **Breeding schedule corpus** — the language-neutral JSON cases
  [`test/fixtures/breed/schedule/README.md`](./test/fixtures/breed/schedule/README.md);
  gate test `neat-ai/src/breeding/tests.rs` (Issue #4500). It records which
  parents the TypeScript paired, and in which order, for given scores and draws.
  The `neat-ai` crate now pairs them, so the recorded answers are final. The
  corpora for one choice and for the distance of two parents went to
  NEAT-AI-core, in `neat-core/tests/golden`.
- **Repair contract** — [`docs/REPAIR_CONTRACT.md`](./docs/REPAIR_CONTRACT.md)
  (Issues #3845, #3848). A repair pass may never return a creature worse than
  the one it was given: repair the element the failing rule named, leave
  role-typed `IF` structure you cannot interpret alone, and refuse with a
  `RepairError` rather than hand back damage. Adding a structural family means
  adding a fixture to
  [`test/fixtures/StructuralFamilies.ts`](./test/fixtures/StructuralFamilies.ts).
- **Discovery / FFI (Foreign Function Interface)** —
  [`docs/DISCOVERY_GUIDE.md`](./docs/DISCOVERY_GUIDE.md),
  [`docs/DISCOVERY_ARCHITECTURE.md`](./docs/DISCOVERY_ARCHITECTURE.md), and
  [`docs/DISCOVERY_DIR.md`](./docs/DISCOVERY_DIR.md).
- **NEAT-AI-core dependency** —
  [`docs/CORE_DEPENDENCY_POLICY.md`](./docs/CORE_DEPENDENCY_POLICY.md) and
  [`docs/PARITY_GATE.md`](./docs/PARITY_GATE.md).
- **Contributor onboarding / quality gate** —
  [`CONTRIBUTING.md`](./CONTRIBUTING.md).
- **Security disclosure** — [`SECURITY.md`](./SECURITY.md).
- **Release notes** — [`CHANGELOG.md`](./CHANGELOG.md).

## 📖 Terminology

NEAT-AI keeps a playful vocabulary, but every nickname maps to a mainstream
machine-learning idea. The **canonical, plain-language definitions** for every
themed term (Creature, Discovery, Intelligent Design, Islands, CRISPR, Grafting,
Squash, memetic evolution, MCMC acceptance, synthetic synapses, horizontal gene
transfer, …) and every acronym live in the **canonical glossary**,
[`docs/GLOSSARY.md`](./docs/GLOSSARY.md). Define a term once there and link back
rather than restating it.

This file stays the canonical home for the two project-name terms — most docs
link here for them — and for the
[NEAT vs NEAT-AI rule](#-neat-vs-neat-ai--which-term-to-use):

- **NEAT** — the original **NeuroEvolution of Augmenting Topologies** algorithm
  published by
  [Stanley & Miikkulainen (2002)](http://nn.cs.utexas.edu/downloads/papers/stanley.ec02.pdf).
  Use this term **only** when discussing the algorithm as defined in that paper
  (speciation by historical markings, structure-mutation crossover, and so on).
  Synonyms acceptable for emphasis: "standard NEAT", "pure NEAT", "the 2002 NEAT
  algorithm".
- **NEAT-AI** — **this project**. Started from pure NEAT but extends it well
  beyond the 2002 algorithm with memetic evolution, error-guided **Discovery**,
  MCMC (Markov Chain Monte Carlo) mutation acceptance, synthetic synapses,
  Muon-style orthogonalised gradients, and other modern algorithms. Use this
  term for **all** references to features, behaviour, or APIs in this
  repository.

A few terms are specific to this codebase and are **not** in the glossary:

- **Layer assignment** — the topological ordering of neurons into discrete
  layers by longest-path distance from input neurons; used by synthetic-synapse
  generation to decide which neuron pairs are in adjacent layers.
- **Episode rollout** — one full play-through of a simulator for a creature,
  from `reset` to a terminal state (or a `maxSteps` cap). Each tick is observe →
  `Creature.activate` → decode action → `sim.step`. Used for
  reinforcement-learning tasks; see
  [`docs/REINFORCEMENT_LEARNING.md`](./docs/REINFORCEMENT_LEARNING.md).
- **Streaming observation** — the input to `Creature.activate` in an episode
  rollout, where the next observation depends on the agent's previous action.
  The simulator owns world state; the creature owns weights. See
  [`docs/REINFORCEMENT_LEARNING.md`](./docs/REINFORCEMENT_LEARNING.md).

Spotted a fun label that is not yet defined? Add it to
[`docs/GLOSSARY.md`](./docs/GLOSSARY.md) with a link to the standard term it
stands for.

### 🆚 NEAT vs NEAT-AI — which term to use

Because the project has extended far past the 2002 algorithm, mixing the two
terms in docs and code comments has been a source of confusion. Use this rule of
thumb:

- ✅ Say **NEAT-AI** when discussing what **this repo** does — features,
  behaviour, configuration, APIs, defaults, and roadmap.
- ✅ Say **NEAT** (or "standard NEAT", "pure NEAT", "the 2002 NEAT algorithm")
  **only** when contrasting with the original Stanley & Miikkulainen algorithm —
  for example, "standard NEAT speciates by historical markings; NEAT-AI also
  accepts mutations via an MCMC criterion".
- ❌ Avoid using bare **NEAT** as shorthand for the implementation in
  user-facing docs. If you mean "this codebase", write **NEAT-AI**.
- 🧩 Inside historical-context paragraphs (e.g. the project's origin story or
  the `src/NEAT/` folder name), bare "NEAT" is acceptable because the meaning is
  clear from context, but prefer **NEAT-AI** when describing current behaviour.

When a single sentence mentions both, name them explicitly to make the
distinction unambiguous (e.g. "NEAT-AI inherits speciation from standard NEAT
but replaces unconditional mutation acceptance with MCMC").

## 🏗️ Project Architecture

### ⚙️ Technology Stack

- **TypeScript** on **Deno 2.x** for the core library
- **WASM** (WebAssembly, required) for activation/scoring — initialised
  automatically, no manual init needed
- **Rust** library `libneat_ai`, called through FFI (Foreign Function
  Interface), with
  [NEAT-AI-Discovery](https://github.com/stSoftwareAU/NEAT-AI-Discovery) in it
  for GPU (Graphics Processing Unit) accelerated structural analysis
- **wgpu** for cross-platform GPU compute shaders (Metal on macOS, Vulkan on
  Linux, DX12 (DirectX 12) on Windows). Discovery analysis is **GPU-only** —
  there is no CPU (Central Processing Unit) path; without an adapter, the
  analysis fails and discovery yields no proposals while evolution continues
  (see [`docs/GPU_ACCELERATION.md`](./docs/GPU_ACCELERATION.md))

### 📂 Directory Structure

The per-module layout under `src/` grows as the source tree evolves, so it is
**not** duplicated here — a hand-maintained tree only rots and misleads. Browse
`src/` for the current, authoritative module layout, where each subdirectory is
a subsystem.

Top-level repository directories:

- `src/` — Source code (one subdirectory per subsystem)
- `test/` — Tests (mirrors `src/` structure)
- `bench/` — Benchmarks
- `docs/` — Extended documentation
- `wasm_activation/pkg/` — Vendored WASM runtime artifacts from NEAT-AI-core
- `scripts/` — Utility scripts

### 🗝️ Key Files

- `mod.ts` - Public API entry point
- `deno.json` - Deno configuration, dependencies, lint rules
- `quality.sh` - Pre-commit quality gate (lint, format, type-check, test)

### 🧬 Neuron UUID stability (CRITICAL INVARIANT)

> [!CAUTION]
> **A neuron's UUID is assigned once at creation and MUST NEVER change for the
> lifetime of that neuron.** This is not a nice-to-have — it is the foundation
> of how distributed evolution works. Violating this invariant silently corrupts
> breeding across the entire fleet. See `test/creature/NeuronUuidStability.ts`
> for the quality gate test.

**Why this matters:** In production, ~20 machines independently evolve
populations for hours, periodically pushing their fittest creatures to a shared
GitHub repository. Other machines pull those creatures and breed them with their
own population. Breeding aligns neurons between parents **by matching UUIDs** —
not by array position, not by integer index. If a mutation, compaction, or any
other operation silently changes a neuron's UUID, cross-machine breeding
produces garbage offspring. The creatures look valid but their topology is
meaninglessly scrambled.

**The rules:**

1. **A neuron's `uuid` is immutable once assigned.** No mutation operator,
   compaction pass, breeding step, discovery application, or serialisation
   round-trip may change an existing neuron's UUID. Inserting a new neuron
   between existing ones does not change the UUIDs of those existing neurons.

2. **New neurons get a new UUID at creation** (via `crypto.randomUUID()`). That
   UUID then follows rule 1 for the rest of the neuron's life.

3. **Numeric integer IDs (`id`, `fromId`, `toId`) are internal-only
   implementation details.** They MUST NOT appear in any JSON that crosses a
   process, machine, disk, cache, or FFI boundary. They are ephemeral values
   derived at runtime — never persisted, never used for identity. Issue #2090
   proved that hash-colliding integer IDs silently corrupt forward-only
   creatures.

4. **`creature.exportJSON()` is UUID-only.** No `id`, `fromId`, or `toId`
   fields. This is the canonical external format. `exportSnapshotJSON()` is
   equivalent. Any code path that adds numeric IDs to an export that leaves the
   process is a bug.

5. **`loadFrom` resolves synapses by UUID first** (Issue #2090). Integer IDs are
   a fallback only for internal round-trips where UUIDs may not be present.

6. **Genetic compatibility** uses `getHiddenNeuronWireKeys()` (UUID-based wire
   labels), not integer ids.

7. **Quality gate test**
   ([`test/creature/NeuronUuidStability.ts`](./test/creature/NeuronUuidStability.ts)):
   builds a creature, records all neuron UUIDs, runs multiple generations of
   mutation and breeding, then asserts that every surviving original neuron
   still has its original UUID. This test MUST pass before any commit.

#### 🔁 Neuron UUID lifecycle

```mermaid
stateDiagram-v2
    [*] --> Created: crypto.randomUUID() at creation
    Created --> Persisted: exportJSON() (UUID-only wire format)
    Persisted --> Loaded: loadFrom() resolves by UUID first
    Loaded --> InMemory: integer id assigned at runtime (ephemeral)
    InMemory --> Mutated: mutate / compact / discovery
    Mutated --> InMemory: UUID preserved (rule 1)
    InMemory --> Bred: breed aligns parents by matching UUIDs
    Bred --> InMemory: child neurons keep parent UUIDs;\nnew neurons get new UUIDs
    InMemory --> Persisted: round-trip preserves UUID
    Persisted --> [*]: archived / shared across machines
```

The integer `id` is recreated on every load and is **never** part of an external
wire format. UUIDs are the only stable identity that survives a process
boundary, disk write, or cross-machine handoff.

### 🧬 Creature UUID: the opposite rule (Issue #3843)

A **neuron's** UUID is an identity that must never move. A **creature's** `uuid`
is the opposite: it is _derived from content_, so it must never outlive the
content it describes. Two creatures share a `uuid` if and only if their neurons,
synapses, biases, weights, squashes and synapse roles are identical.

Why it matters: `Fitness.calculate` skips creatures that already carry a `score`
and deduplicates the evaluation queue **by uuid**, copying the representative's
score/error/tags onto every "duplicate". A creature wearing an identity it did
not earn is handed a score it never earned.

The rule that makes that safe is **provenance**:

1. **In-process identity is trusted, and cached.** `CreatureUtil.makeUUID`
   returns the cached `creature.uuid` on sight. Recomputing the hash costs ~3 ms
   on a production-scale creature (~1,500 neurons / ~20,000 synapses), so the
   short-circuit is a requirement, not an implementation detail — do not "fix"
   identity by making `makeUUID` recompute or re-verify.
2. **Every in-process mutation sheds identity.** Any edit to a hash input —
   neuron, synapse, bias, weight, squash, synapse role, frozen flag — must
   `delete creature.uuid` at the mutation site. `clearCache()`, `clearState()`,
   `connect`/`disconnect`/`connectBatch` and `Neuron.setSquash()` all look like
   invalidation points and are **not**; the removal/insertion primitives
   `removeHiddenNeuron()` and `createConstantOne()` are, and clear `uuid`
   alongside `memetic`. The two full safe harbours are `Creature.fix()` and
   `loadFrom()`.
3. **Identity from outside the process is discarded.** `loadFrom` deliberately
   does **not** adopt the incoming creature-level `uuid` — a uuid read from a
   file, deserialised from JSON, or received over a wire carries no guarantee
   that the content beside it is the content it was computed from. It is left
   undefined so the first `makeUUID` computes it once from what actually
   arrived. Per-neuron uuids are the opposite case and _are_ loaded: they are
   stable identity labels and an **input** to the creature hash.

`CreatureMutation.ts` shows the robust idiom for a pass that needs to know
whether it changed anything — delete, recompute, compare — rather than trusting
a hand-maintained `changed` flag, which drifts:

```ts
delete creature.uuid;
const endUUID = CreatureUtil.makeUUID(creature);
if (startUUID !== endUUID) delete creature.memetic;
```

Tags and `score` are excluded from the hash, so a tag-only change must
invalidate nothing. Regression test:
[`test/architecture/StaleUuidAfterStructuralChange.ts`](./test/architecture/StaleUuidAfterStructuralChange.ts).

### Neuron identity: wire UUID vs runtime integer `id` (Issue #1958)

- **Stable identity** (anything that crosses generations, disks, or species
  boundaries): use **UUID strings only** — `neuron.uuid` for hidden/constant,
  canonical `input-N` / `output-N` in synapse endpoints.

- **Runtime integer `id`** (`src/architecture/NeuronId.ts`): allowed **only
  in-memory** for hot paths (WASM, `Map<number, …>`, internal breeding
  traversal) where **profiling** shows a material win. Internal code that needs
  integer IDs in serialised form should use `exportJSON()` from
  `CreatureSerialization.ts`. Do **not** introduce new integer-keyed surfaces
  for lineage, export, or user-visible JSON without a benchmark in `bench/` and
  a short note in the PR.

- **Discovery/cache/FFI wire contract:** any JSON that crosses a library, app,
  worker/cache boundary, or Rust FFI boundary must use **UUIDs only** for neuron
  and synapse identity. This includes discovery candidates, success/failure
  cache `rustRequest` payloads, diagnostics written to disk, and replay inputs.
  Do **not** persist or emit `neuronId`, `fromNeuronId`, `toNeuronId`,
  `insertBeforeNeuronId`, `fromId`, or `toId` in these wire payloads. Resolve
  UUIDs to runtime integers only at the last internal application step.

- **No legacy fallback on wire formats:** when reading discovery cache or other
  persisted wire payloads, reject or skip numeric-id-only entries instead of
  silently accepting them. Backward compatibility must not reintroduce runtime
  ids into external contracts.

- **Reference benchmarks** (evidence for keeping internal integer maps):
  `bench/ParallelBreeding.ts` and WASM activation/serialisation paths tied to
  Issue #1958.

- **Serialisation hot path:** `exportJSON` must not run full `creatureValidate`
  on every call in production — only when `creature.DEBUG` is true.
  `Creature.fromJSON` / `loadFrom` default to `validate: false` for the same
  reason. Invariants belong in mutation/breed/discovery and in targeted tests;
  adding unconditional validation to export/import is a performance regression
  (see `test/creature/CreatureSerializationPolicy.ts`).

- **Grafting / `createCompatibleFatherFromCreatures`**: A father's hidden and
  constant neurons take the mother's UUIDs so that crossover can pair them: **by
  matching stable wire `uuid` first**, then, when the parents share a smaller
  part of their hidden neurons than `syntheticAlignmentThreshold` (default
  `0.2`, Issue #2614), by **place in the network** (Issue #2613), and last by
  having the same connections. NEAT-AI-core does the matching (`father_renames`,
  Issue #4478) and answers with the renames alone, so the resulting
  `CreatureExport` only ever carries UUIDs that one of the parents had.
  **Cross-machine**: the same saved genome should carry the same uuids;
  alignment does not depend on neuron array position. When genetic compatibility
  is below threshold, core's crossover (`breed`, Issue #4479) may still graft
  the father onto the mother by **scan order** — that path is a deliberate
  fallback for badly mismatched topologies.

### 🔢 Semantic version is immutable after upgrade (CRITICAL INVARIANT)

> [!CAUTION]
> **Once a creature is upgraded to 4.x, its `semanticVersion` MUST be preserved
> through every operation for the rest of its life.** Upgrade is a one-time
> load-from-disk check — it should never fire again. If any pipeline step
> (mutation, breeding, compaction, discovery, export/import) drops or resets the
> semantic version, that is a bug.

**Why this matters:** The entire population has been 4.x for a long time. There
is no path to downgrade. There is no need to re-upgrade. Scattered
forward-only-bump helpers (`bumpToFourIfForwardOnlyConfirmed` /
`upgradeSemanticVersionIfForwardOnlyConfirmed`) that previously existed
throughout the pipeline were dead code for 4.x creatures and have been removed.

**The rules:**

1. **Upgrade happens once, at load from disk** (`Creature.fromJSON` /
   `upgrade()`). After that, `semanticVersion` is carried through unchanged.

2. **No version bumping in breed, mutate, compact, or discovery.** These
   operations must not modify `semanticVersion`. The `Creature` constructor
   defaults to `CURRENT_CREATURE_SEMANTIC_VERSION` (`"4.0.0"`), so newly created
   creatures (including offspring) are automatically 4.x.

3. **`exportJSON()` includes `semanticVersion`** and `fromJSON()` restores it. A
   round-trip must preserve the exact version string.

4. **Pre-4.x creatures reaching the pipeline are a critical error.** If
   `prepareCreatureForBreeding` encounters a pre-4.x creature, it logs a `🚨`
   alarm and runs the legacy upgrade as a safety net — but this should never
   happen in practice.

5. **Quality gate test**
   ([`test/creature/SemanticVersionStability.ts`](./test/creature/SemanticVersionStability.ts)):
   verifies that `semanticVersion` survives mutation, breeding, compaction, and
   export/import round-trips. This test MUST pass before any commit.

#### 🔁 Semantic version invariant flow

```mermaid
flowchart LR
    Disk[(JSON on disk<br/>any version)] -->|fromJSON / loadFrom| Up{semanticVersion<br/>== 4.x?}
    Up -- "yes" --> Carry[Carry version unchanged]
    Up -- "no (legacy)" --> Repair[upgrade()<br/>one-time repair]
    Repair --> Carry
    Carry --> Mut[mutate]
    Carry --> Brd[breed]
    Carry --> Cmp[compact]
    Carry --> Dsc[discovery]
    Mut --> Out[exportJSON()<br/>preserves semanticVersion]
    Brd --> Out
    Cmp --> Out
    Dsc --> Out
    Out --> Disk
```

If a pipeline stage other than `upgrade()` ever changes `semanticVersion`, that
is a bug — fail fast and fix the producer rather than masking it downstream.

## 📝 Coding Conventions

### 🌏 Language

Use **Australian English** spelling throughout code, comments, and
documentation:

- colour, behaviour, organisation, favour, metre, centre
- optimise, normalise, analyse, summarise
- licence (noun), license (verb)

> [!TIP]
> If you are unsure whether a spelling is Australian English, prefer the `-ise`
> suffix over `-ize`, and `-our` over `-or` (e.g., `optimise`, `colour`).

### 🎨 Style

- Follow the Deno lint rules configured in `deno.json` (recommended + jsr tags)
- Use `deno fmt` for formatting
- Prefer `camelCase` for variables and functions
- Prefer explicit types where they aid readability
- Follow KISS, DRY, and the Boy Scout Rule
- Prefer smaller, focused files over large monolithic ones (Single
  Responsibility Principle)

### 📝 Logging Policy

NEAT-AI uses its own pluggable `Logger` abstraction in `src/utils/Logger.ts`
(introduced in #1398, which removed ~350 scattered `console.*` calls). The
project deliberately does **not** depend on `@std/log`.

**Rules:**

1. **All internal logging MUST go through `getLogger()`** from
   `src/utils/Logger.ts`. Do not add new `console.*` calls in production code
   under `src/`.
2. **`@std/log` (`jsr:@std/log`) MUST NOT be added to `deno.json`'s `imports`**
   and MUST NOT appear as a transitive dependency. Rationale: `@std/log` is
   marked **unstable** on JSR (see [jsr.io/@std/log](https://jsr.io/@std/log))
   and the existing `Logger` interface is consumer-pluggable, so there is no
   benefit to taking on an unstable dependency.
3. **Consumers wanting structured / external logging integration** (pino,
   winston, cloud logging) inject a custom `Logger` via `NeatOptions.logger` or
   call `setLogger()` directly:

   ```typescript
   import { Creature, type Logger, setLogger } from "@stsoftware/neat-ai";

   const myLogger: Logger = {
     debug: (...a) => myPino.debug({ args: a }),
     info: (...a) => myPino.info({ args: a }),
     warn: (...a) => myPino.warn({ args: a }),
     error: (...a) => myPino.error({ args: a }),
   };

   // Option A — inject via NeatOptions on any public evolve call
   const creature = new Creature(2, 1);
   await creature.evolveDataSet(dataSet, { logger: myLogger, iterations: 100 });
   // …or creature.evolveDir(dataSetDir, { logger: myLogger, iterations: 100 });

   // Option B — set globally, before any evolve call
   setLogger(myLogger);
   ```

   > **One entry point.** `deno.json` declares `"exports": "./mod.ts"`, so the
   > package exposes exactly one public specifier: `@stsoftware/neat-ai`. There
   > are no subpaths (`/utils/Logger`, `/wasm`, …); every public symbol is
   > re-exported from the root barrel. Import from `@stsoftware/neat-ai` only.

4. **Missing logging features** (e.g. structured key/value pairs, async sinks)
   should be raised as a separate issue against `src/utils/Logger.ts`. Do not
   reach for `@std/log` to fill the gap.

The tree contains zero `@std/log` references; confirm with
`grep -r '@std/log' src test mod.ts deno.json` (expect no matches).

### 🕒 Date/time handling — Temporal vs Date

NEAT-AI uses the native [`Temporal`](https://tc39.es/proposal-temporal/docs/)
API for **wall-clock and calendar-style timestamps**, and keeps `Date.now()` /
`performance.now()` for **elapsed-time measurements**. `Temporal` is stable in
**Deno 2.7+** — no `--unstable-temporal` flag and no polyfill are required.

**Use `Temporal` for wall-clock / calendar timestamps** — anything recording
_when something happened_ on the real-world clock: log timestamps, event-payload
timestamps (e.g. training events), timestamps persisted to JSON, and dates
printed in user-facing reports.

**Keep `Date.now()` / `performance.now()` for elapsed-time measurements** —
anything measuring _how long something took_ or driving a relative deadline:
per-phase timings, throttling cool-downs, sliding-window TTLs (time-to-live),
and `Date.now()`-delta deadlines. `Temporal` is **not** the right tool for
monotonic elapsed timing — do not migrate these.

```typescript
// ✅ Wall-clock instant (log / event / JSON field)
const occurredAt = Temporal.Now.instant().toString(); // "2026-05-30T03:21:09.123Z"
// ✅ Elapsed-time measurement — keep performance.now()
const start = performance.now();
runPhase();
const elapsedMs = performance.now() - start;
```

**Canonical "do NOT migrate" examples** (these measure elapsed time, not
wall-clock instants):

- `src/NEAT/MemoryMonitor.ts` — sampling cadence and elapsed-window logic.
- `src/NEAT/ThroughputMetrics.ts` — throughput is `count / elapsed`.
- Per-phase timing in `src/NEAT/NeatEvolution.ts` — phase start/stop deltas.

**Forbidden dependencies.** Do **not** add either of the following, and do not
introduce any new `package.json`-only dependency to satisfy date/time needs
(consistent with the project's Deno-regression guardrail):

- `@js-temporal/polyfill` — native `Temporal` is already stable in Deno 2.7+, so
  the polyfill is redundant.
- `@std/datetime` (`jsr:@std/datetime`) — `Temporal` covers wall-clock
  formatting and arithmetic without an extra dependency.

> [!NOTE]
> Quick test of which tool to reach for: if the value answers _"at what point on
> the calendar?"_ use `Temporal`; if it answers _"how long?"_ use `Date.now()` /
> `performance.now()`.

### 🧪 Testing

#### Unit Tests vs Benchmarks

- **Unit tests** (`test/`) verify **what** the code does — correct outputs,
  correct errors, correct state changes. They must never measure timing or
  performance.
- **Benchmarks** (`bench/`) measure **how fast** the code runs. Use
  `Deno.bench()` or `performance.now()` here, never in unit tests.
- Tests run in parallel; timing in unit tests is inherently unreliable. Do not
  use `performance.now()`, `performance.mark()`, `Date.now()`, or any timing API
  in test files.
- Do not reduce iteration counts to make "performance tests" faster — move them
  to `bench/` instead.

> [!WARNING]
> Using timing APIs (`performance.now()`, `Date.now()`) inside `test/` files
> will cause flaky, unreliable results because tests run in parallel. Move any
> performance-sensitive checks to `bench/`.

#### ✅ "What" Tests (Good) vs ❌ "How" Tests (Bad)

Tests assert behaviour, not implementation — the rule and its rationale are
[principle 3](./docs/ENGINEERING_PRINCIPLES.md#3-tests-describe-behaviour-not-implementation).
In this repository that rules out, concretely:

- Asserting that a specific internal method was called
- Checking that a particular algorithm or data structure is used
- Grepping source files for patterns, keywords, or headings
- Inspecting function bodies, line counts, or documentation content
- Verifying that one function calls another

If you need to verify performance characteristics (e.g., that a cache makes
things faster), write a benchmark in `bench/`.

#### 📋 Conventions

- Tests use `Deno.test()` with `@std/assert` imports
- Test files live under `test/` and are included via `deno.json`
- Name test files after the functionality they verify, not after performance
  characteristics (avoid "Benchmark" or "Performance" in test file names)
- Never call `Deno.env.set` / `Deno.env.delete` from a test: every file under
  `deno test --parallel` shares one process environment, so the mutation leaks
  into sibling tests. Inject the value instead — an `EnvReader` /
  `(key) => string | undefined` parameter on the code under test, or a
  per-isolate test hook such as `__setRustScorerTmpDirForTests` — or run the
  case in a child process as `test/config/RustScorerOption.ts` does (Issue
  #4034).

### ⚠️ Error Handling

- Use typed errors from `src/errors/`
- Fail fast on configuration errors
- Use `ValidationError` for structural validation

## 🔧 Quality Gate

Before committing, run:

```bash
./quality.sh
```

> [!TIP]
> Run `./quality.sh` before every commit. It covers linting, formatting,
> type-checking, WASM sync, and all tests in one step — no need to run them
> individually.

In one step it updates dependencies, formats (`deno fmt`), lints
(`deno lint --fix`), checks bash syntax, type-checks (`deno check`), builds
NEAT-AI's Rust library, syncs `wasm_activation/pkg` from the pinned NEAT-AI-core
(`./build.sh`), and runs all tests in parallel with leak detection.

Run `./quality.sh --help` for the authoritative list of steps and optional flags
(`--skip-tests`, `--skip-wasm`, `--lint-only`, `--check-only`, `--dry-run`,
combinable). The contributor walkthrough is in
[`CONTRIBUTING.md`](./CONTRIBUTING.md).

### 🚀 Deployment Checklist

1. Run `./quality.sh` in both NEAT-AI and NEAT-AI-Discovery repositories
2. Increment version in `deno.json` (NEAT-AI) or NEAT-AI-Discovery metadata
3. Verify all tests pass before committing

## ⚡ Activation / WASM

Activation uses WASM (required). The library initialises the WASM backend
automatically; callers do not need to call any init function or set environment
variables. This works transparently in both the main thread and Deno Worker
contexts. If WASM cannot be loaded, activation/scoring fails fast with an
actionable error.

> [!NOTE]
> No manual WASM initialisation is required. The library handles this
> automatically in all supported contexts.

### Memory model: wasm64 (Memory64) — Issue #3743

NEAT-AI-core dual-ships the activation bundle as **wasm32** and **wasm64**;
NEAT-AI pins the wasm64 one. `deno.json` `neatCore.memoryModel` declares which,
`./build.sh` fetches the matching release asset and rejects bytes whose memory
section disagrees, and `src/wasm/WasmModuleLoader.ts` re-checks the bundle it
actually instantiates (main thread **and** worker handshake). There is **no
silent fallback to wasm32** — a mismatch throws like a missing bundle.

Keep the two ceilings distinct: `--max-old-space-size` is the **V8 JS heap**
lever; the wasm64 bundle is the **WASM linear-memory** lever. Neither moves the
other. See [`docs/troubleshooting/MEMORY.md`](docs/troubleshooting/MEMORY.md)
and [`docs/troubleshooting/WASM.md`](docs/troubleshooting/WASM.md).

Grow linear memory through `growWasmMemory` (`src/wasm/WasmMemoryModel.ts`); it
takes a **BigInt** page delta and rejects a `Number` rather than truncating it.

### WASM-only operations (no TS fallback)

Several read-heavy and hot-path computations live exclusively in NEAT-AI-core
(WASM) — there is **no TypeScript fallback**. This is the worked example of
[principle 7](./docs/ENGINEERING_PRINCIPLES.md#7-no-fallback-no-shadow-implementation-no-long-lived-dual-path):
if the WASM bundle cannot be loaded, these operations fail fast with an
actionable error pointing at `./build.sh`.

- **Topological helpers** (`src/wasm/WasmTopologyOps.ts`): `validateTopology`,
  `scanAvailableConnections`, `computeReverseTopologicalOrder`,
  `validateStructuralIntegrity`, `detectCycles`. Backed by
  `neat-core/src/topology_ops.rs`. The previous `*TS` fallbacks were removed in
  Issue #2415 once core stabilised.
- **Score weight/bias scans** (`src/wasm/WasmStandaloneFunctions.ts`):
  `wasmComputeScoreComponents`, `wasmScanMaxWeight`, `wasmScanMaxBias`, backed
  by `neat-core/src/score_scan.rs`. When the bundle is unavailable they throw;
  `Score.ts` no longer falls back to a TypeScript copy of the scan (Issue
  #4294).
- **Output-weight numeric validation** (`src/costs/OutputWeights.ts`):
  `wasmValidateOutputWeights` calls core's `validate_output_weights` for the
  finite, positive and count rule (Issue #4339). TypeScript retains input-shape
  checks; it does not provide a numeric fallback.
- **Cost contract** (`src/costs/`, Issue #4487): `neat-core/src/cost.rs` owns
  the built-in costs, the dataset figure, the task descriptors, the default
  output squash, early stop, the champion rule and which costs take output
  weights. TypeScript keeps the names, the types and custom costs. Add a cost to
  core first, then its name to `BUILT_IN_COST_NAMES`.
- **Score formula** (`src/architecture/Score.ts`): scalar penalties, mean and
  sum magnitude penalties, and final scoring delegate to
  `neat-core/src/score.rs` through WASM. Importing `Score.ts` never loads the
  bundle in a worker that defers auto-init; the parent's payload supplies it.
  Core owns the magnitude cost (`wasmMagnitudeCost`). `valuePenalty` accepts
  finite non-negative values above `Number.MAX_SAFE_INTEGER`; `magnitudePenalty`
  clamps in core.
- **Backpropagation and elastic distribution**: training runs only in the Rust
  trainer, NEAT-AI-Backpropagation, which is built into `libneat_ai` (Issue
  #4620). `src/architecture/training/RustTrainDirBridge.ts` calls it and refuses
  any request it cannot honour with a `RustTrainDirError`. The TypeScript
  backprop (`Creature.propagate`, `propagateUpdate`, `applyLearnings`) was
  removed in Issue #4240. The orchestration policy around the trainer (dataset
  checks, option refusals, settings, the deadline, the engine request and
  response, and how a run is finalised) is in the `neat-ai` crate
  (`neat-ai/src/training/`, Issue #4489), reached through
  `src/architecture/training/RustTrainingPolicy.ts`. It needs `libneat_ai`.
  Elastic error distribution for discovery recording happens inside core's error
  recorder, which `libneat_ai` calls
  (`neat-ai/src/discovery/recording/recorder.rs`).
- **Topology export** (DOT / JSON): when available from core (Issue #2417), the
  thin TS wrapper delegates formatting to core; there is no TS re-implementation
  of the DOT or JSON formatter.
- **Scalar activation maths** (`src/wasm/ActivationMethods.ts`, Issue #4295):
  `squash`, `derivative`, `unSquash` and `calculateError` are called by squash
  name; the 33 scalar activation classes in `src/methods/activations/types/` no
  longer implement them and keep only name, `mutationProbability` and `range`.
  `UnSquashInterface` and `hasUnSquash` are deleted. **One documented
  exception:** `StdInverse` squash stays TypeScript f64 in that file, because
  WASM is f32 and values near +/-1e12 lose thousands of units to f32 rounding;
  neat-core exports no f64 path. The bridge also guards its input, which is not
  maths: `squash` squashes a non-finite input as 0 (StdInverse returns 0 for
  ±Infinity, its 1/x limit, because its `squash(0)` is the 1/0 pole, and still
  throws `ActivationError` `NON_FINITE_RESULT` for NaN), and `derivative` throws
  `ActivationError` (`NON_FINITE_INPUT`) for one, where the WASM kernels return
  NaN or an arbitrary value. The removed classes had no single non-finite rule,
  so the `squash` result differs from theirs for most squashes (CHANGELOG.md
  lists them); the production forward pass is WASM's own and does not go through
  the bridge.
- **Hidden-neuron pruning** (`src/wasm/WasmPruneNeuron.ts`): `corePruneNeuron`
  bridges discovery's `removeHarmfulNeuron` / `removeLowImpactNeuron` onto
  core's `prune_neuron`, which owns the mean bias fold, the removal, the memetic
  prune, the cleanup cascade, canonicalisation and validation. The superseded
  TypeScript rewrite was removed in Issue #3975. Scope is the single-neuron
  rewrite only: the ordered multi-op `applyCoordinatedStructuralCandidate` plan
  and the `applyRemoveNeuron` replay are still TypeScript.
- **Mutation** (`src/mutate/MutationTurn.ts`, Issue #4453): core's
  `mutate_creature_turn` chooses the place, makes the change, tidies up after it
  and repairs the result, for a creature's whole turn in one call. The random
  numbers come from here. `Mutator` keeps which operators to use, the telemetry,
  the acceptance and the compile gate.
- **Choice of parents** (`src/breed/ParentPairs.ts`, Issues #4477, #4480 and
  #4500): the `neat-ai` crate decides who breeds with whom, with core's
  arithmetic for scores and distances. It keeps the rankings of a generation, so
  each is made once. A `legacy-neuron-…` name never counts as a shared neuron.
- **Father alignment** (`src/wasm/WasmFatherAlignment.ts`, Issue #4478):
  `createCompatibleFatherFromCreatures` sends both parents' names, and their
  synapses as numbers, to core's `father_renames`, and puts the names it answers
  with on the father. A `legacy-neuron-…` name is neither shared nor given.
- **Training setup** (`src/wasm/WasmTrainingSupport.ts`, Issue #4488): core
  checks and fills in the training options, works out neuron depths, layer
  buckets and serial chains, picks the synthetic synapses to add and the ones
  training left unused, and measures gradient depth. The random numbers come
  from here, and the callers change the creature.

If you add a new read-heavy or hot-path operation that lives in core, **do not
re-implement a TypeScript fallback** — fail fast via `requireWasm(...)` instead.

### WASM smoke audit gate in `bump-deps.sh` (Issue #2465)

Because the WASM-only operations above have no TS fallback, a freshly bumped
WASM bundle that traps at runtime (e.g. `RuntimeError: unreachable` inside an
activation or scoring export) cannot be detected by `deno check` — the static
type-check still passes. Issue #2460 demonstrated 120 silent test failures
landing on `main` from exactly this class of regression.

`bump-deps.sh` therefore runs a two-phase audit gate after the bumps:

1. **WASM smoke gate** — a curated subset of `deno test` specs covering the
   activate-and-trace, elastic error distribution, and
   `compute_score_components` paths. The list is intentionally small so the
   total wall-clock stays under ~120 seconds; the gate is hard-capped via
   `$TIMEOUT_CMD` (`gtimeout` on macOS, `timeout` on Linux).
2. **`deno check`** — the existing static type-check.

Either gate failing fails the script with exit 1, and the Vibe Coder worker
reverts the bump. Use `--skip-smoke` only when running the full `./quality.sh`
immediately afterwards (which exercises the same paths and more).

### Unattended upstream lookup (Issue #3990)

`build.sh` resolves the upstream revision with the first strategy that answers —
`gh api`, `git ls-remote`, then `curl` against the REST API — and the release
probe falls through from a failing `gh` to `curl` in the same way. Only `gh`
needs an authenticated session, so a worker running with no interactive login
still resolves the ref and still downloads the bundle.

When every strategy fails because upstream was **unreachable**, `build.sh`
prints `BUILD_STATUS=upstream-unresolved` and exits `3`; `bump-deps.sh` degrades
to a **skipped** internal bump only when it sees both the marker and the status,
then continues with the external bumps — nothing was written, so there is
nothing to revert. A ref upstream reports as **missing** is a configuration
error and exits `1`, as does any other build failure.

The same marker and exit `3` also cover a release asset download that fails for
any reason other than the asset being absent: a transport failure, or an HTTP
403, 429 or 5xx from the signed asset host (Issue #4120). The pin, `deno.json`
and the vendored bundle are left untouched, so `bump-deps.sh` reports the same
skipped internal bump. An HTTP 404 or 410 on the asset stays a hard failure and
exits `1`. With `--clean`, which deletes `wasm_activation/pkg` before
downloading, a failed download still exits `1`, because the bundle has already
been removed.

## 🦀 Rust Discovery Module

[NEAT-AI-Discovery](https://github.com/stSoftwareAU/NEAT-AI-Discovery) provides
GPU-accelerated structural hints used by `discoveryDir()`. It is built into
NEAT-AI's own Rust library, `libneat_ai`, at the commit that
`neat-ai/Cargo.toml` names.

**Setup** (clone/build, explicit-path override, validation) lives in
[`CONTRIBUTING.md`](./CONTRIBUTING.md); the end-to-end workflow is in
[`docs/DISCOVERY_GUIDE.md`](./docs/DISCOVERY_GUIDE.md). The conventions that
matter for contributors:

- **Discovery is always optional.** When the library cannot be resolved, tests
  skip gracefully and discovery is disabled — no environment variable required.
- **Guard discovery calls with `isRustDiscoveryEnabled()`** so controllers fail
  fast when the module is unavailable.

## 🦀 NEAT-AI-core Dependency Policy

NEAT-AI consumes shared Rust computation from the external
[NEAT-AI-core](https://github.com/stSoftwareAU/NEAT-AI-core) repository. The
**full policy** — pinning, semver tiers, sync flow, commit policy, parity gate,
and scorer alignment — is in
[docs/CORE_DEPENDENCY_POLICY.md](docs/CORE_DEPENDENCY_POLICY.md); the day-to-day
workflow is in [docs/EXTERNAL_NEAT_AI_CORE.md](docs/EXTERNAL_NEAT_AI_CORE.md).
The two rules contributors most often trip over:

1. **`deno.json` is the single source of truth** for the core revision
   (immutable 40-char `neatCore.rev`, never branch pinning) **and** the memory
   model (`neatCore.memoryModel`, currently `wasm64` — Issue #3743). Run
   `./build.sh` to refresh `wasm_activation/pkg` from the pin, and commit
   `deno.json`, `wasm_activation/pkg` and `src/wasm/WasmBundleSha256.ts`
   together.
2. **No TS fallbacks for core-owned operations**
   ([principle 7](./docs/ENGINEERING_PRINCIPLES.md#7-no-fallback-no-shadow-implementation-no-long-lived-dual-path)).
   The operations already moved into NEAT-AI-core are topology
   validation/scanning, reverse topological order, structural integrity, cycle
   detection, elastic weight distribution, score and magnitude-penalty maths,
   scalar squash / derivative / unSquash / calculateError / range-limit maths
   (Issue #4295; `StdInverse` squash and unSquash stay TypeScript f64 as a
   documented exception), output-weight numeric validation
   (`validate_output_weights`, Issue #4339), hidden-neuron pruning
   (`prune_neuron`, Issue #3975), and mutation with its repair
   (`mutate_creature_turn`, Issue #4453). Their wrappers in `src/wasm/`,
   `src/architecture/Score.ts` and `src/propagate/` call into WASM and fail fast
   if the bundle is unavailable — do not reintroduce `*TS` fallbacks. Training
   (back-propagation) has no NEAT-AI wrapper: it runs only in the Rust trainer
   (Issue #4240).

## 🔄 Feed-forward vs Recurrent Connections

NEAT-AI supports two topology styles:

- **Feed-forward (forward-only)**: No self-loops or backward connections. Each
  activation depends only on the current input and upstream neuron activations.
- **Recurrent (feedback-enabled)**: Self-loops and backward connections allowed,
  useful for time-series behaviours.

In our production workloads, the default is feed-forward/forward-only.

## 🔑 Synapse identity: `(from, to, type)` (Issue #3873)

A synapse is identified by the **triple** `(from, to, type)`, and the canonical
sort order of `creature.synapses` is that same triple so it stays total. The
wire format is unchanged — `type` was always in the JSON.

An `IF` neuron carries a role on each inward synapse (`condition`, `positive`,
`negative`) and the kernel keeps a **separate sum per role**:

```text
if (condition_sum > 0) positive_sum + bias else negative_sum + bias
```

So a term that must apply whichever way the `IF` branches needs two synapses
into that neuron from one source. **Only an `IF` target may carry more than one
role from one source.** Every other squash sums its inward synapses regardless
of role, so two synapses from one source there are exactly one with the summed
weight — redundancy with no meaning, which evolution must not be able to create.

```mermaid
flowchart LR
    S(["shared source"]) -- "positive" --> G{{"gate — IF"}}
    S -- "negative" --> G
    C(["condition source"]) -- "condition" --> G
    G --> O(["output"])
```

The single TypeScript home for the key is
[`src/architecture/SynapseKey.ts`](./src/architecture/SynapseKey.ts) —
`compareSynapses`, `synapseRoleRank`, `isRoleReadingTarget`. Reach for it rather
than re-deriving a `(from, to)` key:

- `Creature.connect(from, to, weight, type)` refuses an exact repeat of the
  triple, and refuses a second role into anything but an `IF`.
- `Creature.getSynapse(from, to, type?)` answers one role;
  `getSynapses(from,
  to)` answers all of them;
  `occupyingSynapse(from, to, type?)` answers the one a new synapse would
  collide with.
- `Creature.disconnect(from, to, type?)` removes one role, or every role when
  `type` is omitted.

A pass that writes `synapse.type` **in place** is a producer of both halves of
the rule: the role it hands out may be one the source already carries, and the
rewritten row moves within its `(from, to)` run. Such a pass owns the repair
before it returns — `normaliseInwardRoles` in
[`src/architecture/CoalesceInwardSynapses.ts`](./src/architecture/CoalesceInwardSynapses.ts)
sums the rows that now share a triple and restores the canonical order (Issue
#3880). Do not leave either for a later `creatureValidate`.

Changing a neuron away from `IF` clears its inward roles, because only an `IF`
target reads them (Issue #4185). `Neuron.setSquash` does it for a live creature,
through `stripRolesAndCoalesceSources`. For an export, `clearStaleSynapseRoles`
(exported from the root barrel) does it, and judges the **effective** squash, so
an output neuron held by the `Activations` output pin is judged by the pin.
Intelligent Design calls it after each squash it writes into an export.

The rules themselves are NEAT-AI-core's (`validate_no_duplicate_synapses`,
`creature_validate` rules 25/26); the conformance cases that pin them are
`if-shared-source-feeds-both-branches`, `synapses-not-sorted-by-type` and
`duplicate-synapse-roles-into-non-if` in
[`test/fixtures/validate/synapses.json`](./test/fixtures/validate/synapses.json).

## 📚 Documentation Layout

The **full topic-by-topic index** of every long-form guide lives in
[`docs/README.md`](./docs/README.md) — do not duplicate it here. Two foundation
docs underpin all of them:

- **[`docs/GLOSSARY.md`](./docs/GLOSSARY.md)** — canonical acronyms and themed
  terms.
- **[`docs/DOC_STYLE.md`](./docs/DOC_STYLE.md)** — the documentation style guide
  every doc follows.

Sibling governance / contributor documents:

- **[docs/ENGINEERING_PRINCIPLES.md](./docs/ENGINEERING_PRINCIPLES.md)** — the
  canonical, family-wide engineering policy this file defers to.
- **[README.md](./README.md)** — human-readable project overview, features, and
  quick start.
- **[CONTRIBUTING.md](./CONTRIBUTING.md)** — first-time contributor guide with
  development setup and workflow.
- **AGENTS.md** (this file) — coding conventions, the NEAT-vs-NEAT-AI rule, and
  the project invariants.
- **[SECURITY.md](./SECURITY.md)** — vulnerability disclosure policy.
- **[CHANGELOG.md](./CHANGELOG.md)** — release notes (Keep a Changelog +
  Semantic Versioning).
- **[COMPARISON.md](./COMPARISON.md)** — comparison with other AI approaches.
