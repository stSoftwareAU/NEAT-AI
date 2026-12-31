# NEAT-AI-core Parity Gate

Issue #2345 — parity checklist that validates NEAT-AI stays aligned with the
pinned [NEAT-AI-core](https://github.com/stSoftwareAU/NEAT-AI-core) revision.

The numerically heavy core lives in Rust and is consumed here as a vendored
[WebAssembly (WASM)](GLOSSARY.md#-acronyms) bundle; the
[TypeScript](https://www.typescriptlang.org/) (TS) runtime calls across that
boundary. This gate confirms the two sides still agree — see
[TS_RUST_MIGRATION.md](TS_RUST_MIGRATION.md) for what lives where and why.

**Why the gate exists** is family policy, not local policy:
[principle 6](ENGINEERING_PRINCIPLES.md#6-migrate-typescript--rust-incrementally-and-finish-each-step)
makes a clean run of this gate — plus the maintainer sign-off in step 6 of the
[release checklist](#release-checklist) — the precondition for deleting a
superseded TypeScript implementation, and
[principle 7](ENGINEERING_PRINCIPLES.md#7-no-fallback-no-shadow-implementation-no-long-lived-dual-path)
is why nothing remains to fall back to once that deletion lands. Those rules are
defined once in [ENGINEERING_PRINCIPLES.md](ENGINEERING_PRINCIPLES.md); this
page carries only the mechanics — when to run the gate, what each step asserts,
and what to do when one fails.

```mermaid
flowchart LR
    Pin["deno.json<br/>neatCore.rev (SHA)"] --> S1["Step 1<br/>Core dependency policy<br/>CoreDependencyPolicy.ts"]
    S1 --> S2["Step 2<br/>./build.sh<br/>sync wasm_activation/pkg"]
    S2 --> S3["Step 3<br/>Rust library<br/>cargo build + cargo test"]
    S3 --> S4["Step 4<br/>TS ↔ Rust parity tests<br/>WasmJsScoreParity + MSE<br/>+ CreatureRustRoundTrip<br/>+ RustMutationParity<br/>+ RustAlignmentParity<br/>+ RustCrossoverParity<br/>+ ParentPairs<br/>+ FineTuneCooperative<br/>+ Genus, Species<br/>+ SpeciesStatistics<br/>+ SpeciesPlateauDetector<br/>+ ImproveSquashScan<br/>+ ImproveSquashCombine<br/>+ TacitKnowledge<br/>+ RecordDirectoryAnalysisOutcome<br/>+ DiscoveryRunner<br/>+ DiscoveryReplayRunner<br/>+ TrainingLifecycleParity"]
    S4 --> Pass{"all pass?"}
    Pass -- "yes" --> Sign["Sign-off / release"]
    Pass -- "no" --> Block["Block repin<br/>(see Failure response)"]
```

## When to run the gate

- After bumping `deno.json` `neatCore.rev`.
- Before releases.
- Any time `wasm_activation/pkg` is refreshed.
- Before deleting TypeScript that has moved to the Rust library in `neat-ai/`.

CI runs it on every PR (`.github/workflows/rust.yml`), with `--skip-sync`
because it has already checked the bundle against its pin.

The full `./quality.sh` remains the release-wide quality gate; the parity gate
is a focused alignment check.

## Commands

The single entry point is `scripts/parity-gate.sh`. All steps must pass before
sign-off.

```bash
# Run every step (recommended):
./scripts/parity-gate.sh

# Preview the steps, and the files of the parity tests, without running them:
./scripts/parity-gate.sh --dry-run

# Skip selectively if a toolchain is unavailable:
./scripts/parity-gate.sh --skip-sync   # skip build.sh artifact sync
./scripts/parity-gate.sh --skip-deno   # only the artifact sync

# Help:
./scripts/parity-gate.sh --help
```

### Step 1 — Core dependency policy

```bash
deno test --no-check --allow-read \
  --config ./deno.json test/scripts/CoreDependencyPolicy.ts
```

Verifies the invariants from
[docs/CORE_DEPENDENCY_POLICY.md](CORE_DEPENDENCY_POLICY.md):

- `deno.json` pins `neatCore.repo` and `neatCore.ref`; `neatCore.rev` is a full
  40-character hex SHA when set.
- The policy document exists.
- The `neatCore` block documented in `CORE_DEPENDENCY_POLICY.md` agrees with
  `deno.json` on `repo` and `ref` (the keyword-grep assertions were dropped in
  Issue #2887 in favour of this behavioural check).

### Step 2 — Sync WASM artifacts from pinned rev

```bash
./build.sh
```

Ensures `wasm_activation/pkg` is fetched directly from the pinned NEAT-AI-core
commit and includes required runtime files.

### Step 3 — Rust library

```bash
cargo build --release --locked --target-dir target
cargo test --profile release-test --locked --target-dir target
```

Builds `libneat_ai` from [`neat-ai/`](../neat-ai) and runs its tests. Step 4
opens the library that this step built.

The tests have a profile of their own in [`Cargo.toml`](../Cargo.toml). A
release optimises all dependencies again for each program that it links, and
each file in `neat-ai/tests/` is a program. The profile leaves out only that, so
the tests run as fast and are built in minutes.

### Step 4 — Deno parity tests

```bash
NEAT_AI_LIB_PATH="$PWD/target/release" deno test \
  --allow-read --allow-write --allow-env --allow-ffi --allow-run=df \
  --config ./deno.json \
  test/score/WasmJsScoreParity.ts \
  test/costs/MSE.ts \
  test/creature/CreatureRustRoundTrip.ts \
  test/mutate/RustMutationParity.ts \
  test/breed/RustAlignmentParity.ts \
  test/breed/RustCrossoverParity.ts \
  test/breed/ParentPairs.ts \
  test/NEAT/FineTuneCooperative.ts \
  test/NEAT/Genus.ts \
  test/NEAT/SpeciesPlateauDetector.ts \
  test/intelligentDesign/ImproveSquashScan.ts \
  test/intelligentDesign/ImproveSquashCombine.ts \
  test/intelligentDesign/TacitKnowledge.ts \
  test/ErrorGuidedStructuralEvolution/RecordDirectoryAnalysisOutcome.ts \
  test/discovery/DiscoveryRunner.ts \
  test/discovery/DiscoveryReplayRunner.ts \
  test/architecture/training/TrainingLifecycleParity.ts
```

The files are listed once, in `PARITY_TESTS` in `scripts/parity-gate.sh`:
`--dry-run` prints that list and the step runs it.

Runs the TypeScript-side tests that cross the native boundary:

- `test/score/WasmJsScoreParity.ts` — deterministic synthetic creature scored
  end-to-end via the WASM activation module. Asserts finiteness, non-negativity,
  and the score bound (≤ 1).
- `test/costs/MSE.ts` — Mean Squared Error cost used throughout scoring. Any
  drift between `neat-core`'s MSE implementation (via WASM) and the TS cost
  surface shows up here.
- `test/creature/CreatureRustRoundTrip.ts` — every creature under `test/`,
  loaded and saved by `Creature.fromJSON`/`exportJSON` and by `neat-core`'s
  `Creature`. Asserts the same bytes, or the same refusal with the same reason
  (Issue #4452).
- `test/mutate/RustMutationParity.ts` — what the TypeScript mutation operators
  did to small random creatures, recorded with their random draws before they
  moved to `neat-core`. Asserts that the Rust makes the same creature from the
  same draws (Issue #4453). The `SUB_SELF_CONN` answers are what TypeScript did.
  The `SUB_BACK_CONN` creatures and draws are as recorded, but their answers
  were changed on purpose, because the TypeScript operator removed forward
  connections (Issue #4464).
- `test/breed/RustAlignmentParity.ts` — the names the TypeScript gave 32 small
  fathers, recorded before the code moved to `neat-core`. Asserts that the Rust
  gives the same names, from an export and from a loaded creature (Issue #4478).
  One difference is on purpose: a `legacy-neuron-…` name is neither shared nor
  given.
- `test/breed/RustCrossoverParity.ts` — the children the TypeScript made of 90
  pairs of small parents, recorded with their random draws and new UUIDs before
  the code moved to `neat-core`. Asserts that the Rust makes the same child from
  the same draws and UUIDs, and uses no more and no fewer of them (Issue #4479).
- `test/breed/ParentPairs.ts` — the parents of a generation, whose choice moved
  to the `neat-ai` crate (Issue #4500). Asserts that the settings reach the
  Rust, that TypeScript finds the parents it names, and that a father who cannot
  be used is passed over. That the pairs are those of the TypeScript is held by
  the crate's `src/breeding/tests.rs`, which step 3 runs.
- `test/NEAT/FineTuneCooperative.ts` — the fine tuning of a generation, which
  moved to the `neat-ai` crate (Issue #4491). Asserts that the event loop turns
  meanwhile, and that a run which is over starts no other pairing and keeps the
  candidates it has. That the candidates are the ones the TypeScript made is
  held by the crate's `tests/tuning.rs`, which step 3 runs.
- `test/intelligentDesign/ImproveSquashScan.ts`, `ImproveSquashCombine.ts` and
  `TacitKnowledge.ts` — the search for better squashes, which moved to the
  `neat-ai` crate (Issue #4492). They assert that what the Rust scans, combines
  and applies on real data comes back whole, with the scores that the creatures
  get here. That it is what the TypeScript made is held by the crate's
  `tests/design.rs`, which step 3 runs.
- `test/ErrorGuidedStructuralEvolution/RecordDirectoryAnalysisOutcome.ts` — one
  discovery search, from the recording to the last pass of the analysis, which
  moved to the `neat-ai` crate (Issues #4471 and #4472). It asserts how a search
  says that it ended: complete, without a GPU, without enough records, or
  stopped.
- `test/discovery/DiscoveryRunner.ts` — whole discovery cycles through
  `Creature.discoveryDir()`, which moved to the `neat-ai` crate (Issue #4472):
  the better creature and how each change did, what the caches and the archive
  hold afterwards, that a change which failed is not tried again, that the same
  seed gives the same answer, and that a damaged cache file stops the run and is
  named.
- `test/discovery/DiscoveryReplayRunner.ts` — whole replays, the way
  `Creature.discoveryReplayDir()` makes them, which moved to the `neat-ai` crate
  (Issue #4473): that what helped before helps again, that a change which no
  longer does is filed away, and that a deadline or an abort signal ends it.
- `test/NEAT/Genus.ts` and `SpeciesPlateauDetector.ts` — the species, which
  moved to the `neat-ai` crate (Issue #4496): that TypeScript finds the
  creatures, the statistics and the places that Rust names. The rules, and that
  the keys are those of the TypeScript, are held by the crate's
  `src/species/tests.rs`, which step 3 runs.
- `test/breed/FitnessSharing.ts`, and `PopulationBudget.ts`, `HardDeadline.ts`
  and `PerTaskTrainingTimeout.ts` in `test/NEAT` — the budgets, which moved to
  the `neat-ai` crate (Issue #4498): the places of each species and of each kind
  of creature, when a run stops, and how long a training task may take.

Step 3 holds these comparisons of discovery's parts with what the TypeScript
recorded. The first three run twice: on the crate itself (`tests/`), and through
the calls that the library answers (`src/calls/tests.rs`), which released
packages still make.

- **The two caches** (Issues #4467 and #4468): the same bytes on disk, the same
  entries found and evicted, and the same choice between two successes with one
  key. A cache file that cannot be read or replaced stops the run and is named
  (`failure_cache_disk_compatibility`, `failure_cache_io_errors`,
  `success_cache_index_compatibility`,
  `success_cache_atomic_replacement_errors`).
- **The choice of candidates** (Issue #4469): the same random numbers choose the
  same candidates, in the same order, and log the same lines
  (`candidate_filter_recorded_draw_parity`).
- **The making of candidates** (Issue #4470): the same creatures and changes, in
  the same order, for every type of change, for combinations and for entries of
  the success cache. The same ones are then chosen to try
  (`candidate_construction_application_parity`).
- **The search** (Issue #4471), because an analysis needs a GPU. Step 3 replays
  14 searches that the TypeScript made, with the answers that it got
  (`tests/search.rs`), and 119 ways of sharing the time between passes. It also
  compares what the TypeScript recorded, which neurons it chose, which
  activation functions it found, and what it asked of the analysis
  (`tests/recording.rs`, `tests/focus_selection.rs`, `tests/squash_analysis.rs`,
  `tests/analysis.rs`).

Step 3 also replays 28 whole cycles that the TypeScript made after a search,
with the errors that each creature got (`discovery_cycle_end_to_end_parity` in
`tests/cycle.rs`). It asserts the same creatures in the same order, the same
choice of the best, the same cache and archive files, and the same log. The
tests beside it change the number of threads and the order in which creatures
are done, and stop the cycle, fail an evaluation or damage a cache file.

Step 3 also makes 56 replays of the success cache again that the TypeScript made
(`discovery_replay_queue_parity` in `tests/replay.rs`), with the same scoring
order, answer, files and log. The tests beside it stop a replay, fail an
evaluation or damage an entry.

- `test/architecture/training/TrainingLifecycleParity.ts` — the training
  orchestration as the TypeScript did it, recorded before it moved to the
  `neat-ai` crate (Issue #4489). The cases in
  `test/fixtures/training/cases.json` are trained again by the engine in
  `libneat_ai`: the error to within 1e-6, and each bias and weight to within
  1e-5. Step 3 trains the same cases through the Rust alone
  (`neat-ai/tests/training_run.rs`), apart from the one whose seed was drawn, as
  that seed was not recorded, and runs the deadline and refusal cases.

**Expected artefact:** `ok | N passed | 0 failed` in the Deno test summary.

> [!NOTE]
> After the topology / backprop / elastic-distribution TS fallbacks were removed
> under
> [principle 7](ENGINEERING_PRINCIPLES.md#7-no-fallback-no-shadow-implementation-no-long-lived-dual-path)
> (Issues #2415, #2416), the parity gate compares the WASM scoring path
> (`WasmJsScoreParity.ts`), the MSE cost surface (`MSE.ts`), the loading and
> saving of a creature (`CreatureRustRoundTrip.ts`), the mutation operators
> (`RustMutationParity.ts`), the alignment of two parents
> (`RustAlignmentParity.ts`), the making of a child (`RustCrossoverParity.ts`),
> the choice of parents (`ParentPairs.ts`), fine tuning
> (`FineTuneCooperative.ts`), the species (`Genus.ts`,
> `SpeciesPlateauDetector.ts`), the budgets (`FitnessSharing.ts`,
> `PopulationBudget.ts`, `HardDeadline.ts`, `PerTaskTrainingTimeout.ts`),
> Intelligent Design (`ImproveSquashScan.ts`, `ImproveSquashCombine.ts`,
> `TacitKnowledge.ts`), the discovery search
> (`RecordDirectoryAnalysisOutcome.ts`), whole discovery cycles and replays
> (`DiscoveryRunner.ts`, `DiscoveryReplayRunner.ts`), and the training
> orchestration (`TrainingLifecycleParity.ts`) — these are the only TS-side
> surfaces that cross the native boundary in a way that could drift
> independently. The removed helpers had no remaining TS implementation to
> compare against, so excluding them from the gate is correct. The creature row
> goes when #4458 deletes the TypeScript `Creature`.

## Release checklist

Use this checklist for NEAT-AI-core repins:

1. **Pin** — update `deno.json` `neatCore.rev` to an immutable 40-char SHA.
2. **Refresh** — run `./build.sh` and commit updated `wasm_activation/pkg/**`.
3. **Parity gate** — run `./scripts/parity-gate.sh`. All four steps must pass
   (no skips) for sign-off.
4. **Full quality gate** — run `./quality.sh`. This is the release-wide check;
   parity gate is a narrower pre-removal filter.
5. **Evidence** — paste the final `parity-gate.sh` output into the PR, including
   the test counts and pinned `rev`.
6. **Sign-off** — record maintainer approval on the removal issue (see issue
   #2341). Do not merge until the approval is in writing.

## Failure response

If any step fails:

- **Do not** proceed with the removal PR.
- File (or update) a blocker on issue #2341 naming the failing test.
- If the failure is behavioural drift in NEAT-AI-core artifacts, fix it in
  NEAT-AI-core and bump the `rev` here; do **not** patch generated pkg by hand.
- Re-run the parity gate; only a clean pass unblocks removal.

## Related documents

- [ENGINEERING_PRINCIPLES.md](ENGINEERING_PRINCIPLES.md) — the canonical
  family-wide migration, fallback and rollback policy this gate enforces.
- [AGENTS.md](../AGENTS.md) — contributor guide, including the quality gate
  overview.
- [docs/EXTERNAL_NEAT_AI_CORE.md](EXTERNAL_NEAT_AI_CORE.md) — cluster overview
  and day-to-day workflow for bumping the pinned revision.
- [docs/CORE_DEPENDENCY_POLICY.md](CORE_DEPENDENCY_POLICY.md) — ADR for how
  NEAT-AI consumes NEAT-AI-core.
- [docs/CI_EXTERNAL_NEAT_AI_CORE.md](CI_EXTERNAL_NEAT_AI_CORE.md) — CI plumbing
  for build.sh-driven WASM sync.
- [docs/PARITY_AUDITS.md](PARITY_AUDITS.md) — archived audits (#2367, #2368,
  #2369) for native code that has since been removed.

---

**Up to:** [`README.md`](../README.md) (entry point) ·
[`docs/README.md`](README.md) (topic index).
