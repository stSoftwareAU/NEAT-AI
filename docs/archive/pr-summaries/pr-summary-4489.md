## Summary

The decisions around a training run now come from Rust, in the `neat-ai` crate
(`neat-ai/src/training/`), through eight `training.*` calls of `libneat_ai`:
checking and counting the dataset, refusing options, resolving settings, the one
deadline, the engine's request, reading its answer, how the run is finalised,
and matching the trace to the cleaned creature. The TypeScript that did this is
deleted. The epoch loop is still NEAT-AI-Backpropagation's.

Behaviour that changed:

- A deadline that passes during finalisation starts no further unbounded stage.
  The trained creature is returned without a compacted copy. Before, every stage
  ran. A run that returns after its deadline is treated the same way.
- Synapse tags survive training. The engine leaves them out of its answer, so
  `src/reconstruct/CRISPR.ts` forgot that a creature had been processed.
- **Breaking:** training needs `libneat_ai` as well as
  `libneat_ai_backpropagation`. `evolveDir` with `trainPerGen` above 0 stops at
  start-up when either is missing.
- A dataset folder that is there but cannot be read is a `DatasetError` with the
  new reason `UNREADABLE`.
- An infinite `iterations` is a `ConfigurationError` (`NOT_FINITE`) that names
  the option. Before, `Infinity` reached the engine as `null`, which its
  `epochs` field cannot hold.

Part of #4489

This is the issue's implementation PR. Its second PR, which moves the tests to
Rust, comes after it.

## Spec

### Intent and Rationale

- One owner for each training rule, in Rust, so the evolution loop that calls it
  can move later without taking TypeScript with it.
- The same creature, data, options and seed must train to the same result as
  before; the reference runs were recorded before any TypeScript was removed.
- A caller waiting on a deadline gets its trained creature near that deadline,
  not once every compaction stage has run.

### Essential Design Decisions

- TypeScript still opens the engine. The engine pins NEAT-AI-core v0.49.3 and
  the crate v0.48.4, and `docs/RUST_LIBRARY.md` requires one core to link them.
- `src/architecture/training/TrainingTeardown.ts` still runs core's exact-zero
  and compaction stages in order, because they act on the live TypeScript
  creature through WASM. Rust decides which finalisation a run gets and, between
  stages, whether its deadline has passed.
- The old code shuffled a file list it never used. The list is gone, but its
  random draws are still taken, one per file, so a seeded run repeats.
- `dataFiles` moved to `src/architecture/DatasetIO.ts` rather than to Rust: only
  evaluation and scoring use it now.

### Undiscoverable Facts

- Intent revalidation: review — reviewed Develop@9d3d60fa1a5e,
  milestone/4456-move-the-training-and-tuning-steps-to-rust@06a47a66aba0 — since
  2026-12-28T07:09:25Z (issue opened) — 14 overlapping, 0 cited by an owner, 0
  delivered by this issue — INCOMPLETE: seven files are named without a
  directory, so they were not checked.
- Classification: **actionable**. The listed commits add other capabilities'
  steps to `docs/PARITY_GATE.md`. I checked the seven files by full path on both
  branches: only #4519 and #4487 touched them, and both are in this branch's
  base. No `INTENT.md` is tracked. The milestone is merged up to `06a47a66`.
- Reused: NEAT-AI-Backpropagation v0.1.74
  (`038b3a25625dfc0ef08e449fd8978603469f6820`), legacy v0.1.49
  (`f444bc4c1d73c088e8ec1188252df6da4501efca`), NEAT-AI-core v0.48.4 in the
  crate and v0.50.13 in WASM. This change moves no pin; the fixtures were
  recorded on WASM v0.50.11.
- Tests ran on ARM Linux; CI builds the engines for x86. The live fixture checks
  allow 1e-6 on the error and 1e-5 on each weight and bias.

## Evidence

Backend-only change; no visual surface changed.

```mermaid
flowchart LR
    T[trainDir / trainDirAsync] --> P["libneat_ai<br/>dataset, refusal, settings, request"]
    P --> E["NEAT-AI-Backpropagation<br/>epoch loop"]
    E --> O["libneat_ai<br/>training.outcome"]
    O -->|nothing trained| I[Input creature]
    O -->|out of time| S[Trained creature, no compacted copy]
    O -->|in time| F[Exact zero, then compaction]
    F -->|"training.expired between stages"| S
    F --> R[Trained creature and compacted copy]
```

| Check                                                             | Result                             |
| ----------------------------------------------------------------- | ---------------------------------- |
| `./quality.sh`, with the current engine and `rust_scorer`         | 9,973 passed, 0 failed, 55 ignored |
| Crate tests (`cargo test --release --locked`)                     | 79 passed, 0 failed                |
| `./scripts/parity-gate.sh --skip-sync`, TypeScript step           | 314 passed, 0 failed, 12 ignored   |
| The test list of `native-backprop.yml`, against both real engines | 118 passed, 0 failed, 1 ignored    |

The parity gate replays the training fixtures exactly. Its 12 ignored cases are
the live ones, which need the engine; the workflow's list runs all but the
seeded one. Both engines were built from their pinned public commits with
`scripts/native_engine.sh`.

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **met** — "From the same creature, corpus, options and recorded draws, the
  Rust lifecycle reaches the reference error within the existing parity
  tolerance and preserves the selected best creature and trace. Capture
  reference fixtures before deleting remaining TS logic." — evidence:
  `test/architecture/training/TrainingLifecycleParity.ts` and
  `test/fixtures/training/README.md` — reviewer: met
- **met** — "Deterministic clock/deadline tests cover already-expired input,
  expiry during productive training and expiry during finalisation. The call
  stops and saves/returns the best valid creature; if no measurement completed,
  preserve the current unmeasured-result contract rather than fabricating an
  error." — evidence:
  `test/architecture/training/DeadlineFinalisationStages.ts`,
  `test/architecture/training/RustTrainDirDeadline.ts` and
  `neat-ai/src/training/outcome.rs` — reviewer: met
- **met** — "A worse final epoch cannot overwrite the best result; frozen
  neurons, output weights, target error, trace data and metadata survive." —
  evidence: the cases `worst_epoch_last_keeps_everything` and
  `target_error_stops_early` in `test/fixtures/training/cases.json`, and
  `test/architecture/training/RustTrainDirTagsAndDraws.ts` — reviewer: met
- **met** — "Existing `test/architecture/training/` tests and
  `test/NEAT/PerTaskTrainingTimeout.ts`, `TrainingTaskDeadlineImmutable.ts`,
  `StuckTrainingTaskCancelled.ts`, plus worker timeout-result tests pass against
  Rust." — evidence: all pass in the `./quality.sh` run above, with
  `test/workers/TrainTimeoutFieldsCrossWorkerBoundary.ts` and
  `test/NEAT/UnmeasuredTimeoutNotScored.ts`; the edited ones are listed in the
  Test Plan — reviewer: met — reason: judged on wiring, as the reviewer runs
  nothing; the runs are above
- **partial** — "Extend the parity gate to include deterministic training
  fixtures; `native-backprop.yml` and the native deadline probe pass. Use an
  integration/probe for wall-clock responsiveness, not timing assertions in unit
  tests." — evidence: `scripts/parity-gate.sh` and
  `.github/workflows/native-backprop.yml`, whose test list, probe included,
  passes here on both real engines — reviewer: met — reason: CI not yet verified
  — remaining: merge-verification-only
- **partial** — "Move remaining preparation, sample/file-order policy, option
  resolution, deadline calculation, result interpretation and finalisation out
  of TypeScript" (Scope) — evidence: `neat-ai/src/training/` — reviewer: partial
  — reason: the order of the compaction stages, the fallback between them and
  newborn grace are still in `src/architecture/training/TrainingTeardown.ts`,
  core's synthetic synapses are applied in
  `src/architecture/training/TrainingSetup.ts`, and refusals that depend on the
  loaded engine are in `src/architecture/training/RustTrainDirBridge.ts`. These
  act on the live TypeScript creature or on the engine TypeScript opens. Running
  the stages in the crate would use NEAT-AI-core v0.48.4 where production uses
  v0.50.13.
- **partial** — "Record the Rust API/revision reused and missing capabilities
  addressed upstream." (Delivery) — evidence: `docs/TS_RUST_MIGRATION.md` —
  reviewer: partial — reason: both are recorded, but nothing has changed
  upstream. The engine is not a declared dependency of this repository, so this
  run cannot open a PR there. The two gaps belong to NEAT-AI-Backpropagation:
  returning synapse tags, and pinning the crate's NEAT-AI-core. The first is
  worked around here.
- **unrequested** — `DatasetError` reason `UNREADABLE` — reviewer: unrequested —
  reason: Rust reads the folder now, and its fault would otherwise have been
  reported as a discovery cache error.
- **unrequested** — `evolveDir` stops at start-up without `libneat_ai` —
  reviewer: unrequested — reason: otherwise every training task would fail in
  turn, as in #4262.
- **unrequested** — `docs/api/ERRORS.md` now lists `CORRUPT_DATA` and
  `CORRUPT_PROVENANCE` — reviewer: unrequested — reason: the list gained
  `UNREADABLE` here and reads as complete, and these two were missing from it.

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

- **violation** — "Fail fast on configuration errors": `iterations: Infinity`
  trained the default two epochs without a word — evidence:
  `src/architecture/training/RustTrainingPolicy.ts:118` — reason: fixed in this
  diff; it is refused, with a test that failed first
- **violation** — "Adding a member owes a docs change too": the new
  `DatasetError` reason was not in the documented list — evidence:
  `docs/api/ERRORS.md:75` — reason: fixed in this diff; `CORRUPT_DATA` and
  `CORRUPT_PROVENANCE`, already missing, were added with it
- **violation** — a comment must match the head code: the live tolerance cited a
  trainer check that does not exist — evidence:
  `test/architecture/training/TrainingLifecycleParity.ts:64` — reason: fixed in
  this diff; it now says where the figure is used
- **clean** — dummy and "how" tests, lost test protection, exports only a test
  uses, doc comments at insertion points, Australian English, fail loud and no
  fallback, deadline handling, UUID and semantic version rules, test isolation,
  pins and versions, security. The reviewer found no rule marked as enforced by
  review for this diff's languages.

Optional points:

- Fixed: wording the change made stale in `CONTRIBUTING.md`, `docs/TIMEOUTS.md`,
  `src/config/TrainOptions.ts` and
  `test/architecture/training/TrainingTimeout.ts`.
- Fixed: the deadline rule was held in Rust and TypeScript, a comment named the
  wrong owner of `trainingSampleRate`, and three workflow invariants had no
  negative test.
- Left: `dataFiles` and Rust's `survey` both say which `.bin` files count. One
  serves scoring, the other training.
- Left: `test/scripts/ParityGate.ts` checks the dry run's label, not the real
  command, as `AGENTS.md` rules out tests that read a script's source.

## Merge verification

- Pending: `native-backprop.yml` and the other required checks on this PR's
  head. The workflow builds its engines for x86; the runs above were on ARM.

## Test Plan

Written for this change:

- `test/architecture/training/TrainingLifecycleParity.ts` with
  `test/fixtures/training/cases.json`: twelve runs recorded from the TypeScript
  at `321286007738373c7c2cbde8d17832527e4114f2`, replayed through both entry
  points and, for eleven, on the real engine. It passes on the old code except
  for the synapse tags. Changing a recorded error or weight turns it red.
- `test/architecture/training/DeadlineFinalisationStages.ts`: a deadline that
  passes in the first stage, in the synthetic prune, in a compaction that finds
  nothing, and before finalisation starts. The three between-stage cases fail
  when the check is removed.
- `test/architecture/training/RustTrainDirTagsAndDraws.ts`: tags return to the
  right synapses, the engine's own tags are kept, and a seeded run draws once
  per file. Three of its four cases failed before the fix.
- `test/architecture/training/NativeBackpropPreflight.ts`: a `libneat_ai` that
  cannot be opened stops the run at start-up.
- `test/architecture/training/TrainingSetup.ts`: an infinite `iterations` is
  refused with `NOT_FINITE`, while the largest safe integer and `NaN` behave as
  before. It failed before the fix.
- `test/multithreading/TrainDirVanishedDataset.ts`: `UNREADABLE`.
- `test/ci/NativeBackpropWorkflow.ts` and `test/scripts/ParityGate.ts`: the new
  workflow step, with a negative case for each invariant, and the gate's dry
  run.
- Unit tests in `neat-ai/src/training/` and `neat-ai/src/calls/training.rs`.

Branch outcomes: input returned, stopped and full finalisation; full, partial
and unmeasured errors; a carried error and none; legacy journal present, missing
and broken; every refusal and its boundary. All are tables in the Rust unit
tests.

Existing tests edited:

- `test/architecture/training/DeadlineFinalisationStages.ts`: the two completed
  runs started one second after the deadline and expected every stage to run.
  The issue asks that "The call stops and saves/returns the best valid creature"
  on "expiry during finalisation", so they now start before it. Their assertions
  on what a full finalisation does are kept, and the late start has its own
  test.
- `test/architecture/training/TrainingSetup.ts`: the resolver tests read the
  same literals through `prepareTraining`. Assertions on removed fields became
  assertions on `timeoutTS`. The `fp` test is dropped, as that helper had no
  caller.
- `test/architecture/training/TrainingTeardown.ts`: the four role tests go
  through `alignTrace` with the same scenarios.
- `test/architecture/training/FinalisationWindow.ts`: the window rule is now
  called by its remaining name, `isPastTrainingDeadline`, with the same values.
- `test/architecture/training/ExactZeroFinalisation.ts`,
  `test/compact/NonfiniteTrace.ts` and `test/score/FullCorpusScoreFixture.ts`:
  signatures and an import path only.
- `test/architecture/training/TrainingTimeout.ts`: its header comment only.
- `test/architecture/training/NativeDeadlineIntegration.ts`: its child processes
  are told where `libneat_ai` is.

Not done or not checked:

- The second PR of the issue, moving the tests to Rust.
- The maintainer's removal sign-off, which the issue wants before merge.
- `native-backprop.yml` itself; its test command was run here on ARM instead.
- The GPU scorer lane and discovery tests that need a GPU.
