## Summary

The decisions around a training run now live in Rust, in
`neat-ai/src/training/`: the dataset check, option refusals, settings, the one
deadline, the engine's request, the reading of its answer, the order of
finalisation and the alignment of the trace. `trainDir` and `trainDirAsync` both
use them, and the TypeScript that did this is deleted, with no fallback.
NEAT-AI-Backpropagation still owns the epoch loop.

- **Deadline:** Rust checks it before each unbounded finalisation stage. If it
  has passed before the compacted copy's validation starts, no further stage
  starts and the trained creature comes back without that copy.
- **Metadata:** synapse tags, which the engine leaves out, now survive training.
- **Breaking:** training needs `libneat_ai` as well as
  `libneat_ai_backpropagation`. `./scripts/runlib.sh` installs it.

This is the first of the issue's two PRs. Moving the tests to Rust is the
second.

Part of #4489

## Spec

### Intent and Rationale

- One owner for each lifecycle rule, usable by native Rust callers as well as
  through the JSON calls of `libneat_ai`.
- Finalisation could overrun a deadline without limit. Asking Rust before each
  stage bounds the overrun to the stage already running.

### Essential Design Decisions

- Structural work (exact zero, compaction, validation) still runs through the
  WASM core on the live creature. Rust decides which stage is next. The engine
  stays a separate library, because it uses another NEAT-AI-core version.
- JSON cannot carry `Infinity`, so an infinite `iterations` is refused
  (`ConfigurationError`, `NOT_FINITE`) instead of training the default.
- Newborn-grace arithmetic uses core's, which caps a budget at 4,294,967,295
  rounds.
- The engine's missing synapse tags are put back in this repository, by UUID and
  role. NEAT-AI-Backpropagation is not a dependency this repository declares, so
  no change was made there.

### Undiscoverable Facts

- Intent revalidation: review — reviewed Develop@e759c2293a53,
  milestone/4456-move-the-training-and-tuning-steps-to-rust@f49f7b3f6eea — since
  2026-12-28T07:09:25Z (issue opened) — 16 overlapping, 0 cited by an owner, 0
  delivered by this issue — INCOMPLETE (seven files named without a directory).
  Classification: **actionable**. The seven were checked by full path on both
  branches: #4521 and #4535 touched them, and both are merged here. There is no
  `INTENT.md`.
- #4452, #4487 and #4488 are closed. The milestone at `f49f7b3f6eea`, with
  candidate selection (#4469), is merged into this branch.
- Everything was run on ARM64 Linux with engines built locally by
  `scripts/native_engine.sh` from CI's pins. CI builds them for x86-64.
- `docs/archive/handover/issue-4489.md` was committed by the worker, not as part
  of this change.

## Evidence

Backend only; no visual surface.

```mermaid
flowchart LR
    Entry[trainDir / trainDirAsync] --> Policy[Rust: dataset, refusals, settings, request]
    Policy --> Engine[Engine: epoch loop]
    Engine --> Outcome[Rust: read the answer]
    Outcome -- nothing trained --> Input[Input creature]
    Outcome -- stopped or late --> Stopped[Trained creature, no compacted copy]
    Outcome -- in time --> Step{Rust: next stage, or stop?}
    Step -- stage --> Adapter[Live-creature adapter, WASM core]
    Adapter --> Step
    Step -- deadline passed --> Stopped
    Step -- finished --> Done[Trained creature, compacted copy if there is one]
```

| Check                                                              | Result                             |
| ------------------------------------------------------------------ | ---------------------------------- |
| `./quality.sh`, with the current engine and the CPU scorer         | 9,958 passed, 0 failed, 55 ignored |
| Rust crate tests                                                   | 92 passed, 0 failed                |
| `scripts/parity-gate.sh --skip-sync`                               | 316 passed, 0 failed, 12 ignored   |
| `./build.sh --verify-only` (the sync step that was skipped)        | Bundle matches the pinned core     |
| `native-backprop.yml` test list, both real engines, with the probe | 119 passed, 0 failed, 1 ignored    |

Eleven of the twelve recorded runs were repeated on the real engine, within
**1e-6** on error and **1e-5** on weights and biases. `seeded_random_draws` is
the ignored one: its engine seed is random, so it is only replayed. All twelve
replay exactly through both entry points.

Pins: engine `038b3a25625dfc0ef08e449fd8978603469f6820` (v0.1.74), legacy engine
`f444bc4c1d73c088e8ec1188252df6da4501efca` (v0.1.49), crate core
`38b42af23956cc8f68bd9362502752336d3ca876` (v0.48.4, now by commit), WASM core
`f6ac8e954e66f5efd280c44905bca17dd665a518`, scorer
`32c69c02a74d31f3f9147db72c8e9b3faab151cc`.

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **met** — From the same creature, corpus, options and recorded draws, the Rust
  lifecycle reaches the reference error within the existing parity tolerance and
  preserves the selected best creature and trace. Capture reference fixtures
  before deleting remaining TS logic. — evidence:
  `test/architecture/training/TrainingLifecycleParity.ts`,
  `test/fixtures/training/README.md` — reviewer: met
- **met** — Deterministic clock/deadline tests cover already-expired input,
  expiry during productive training and expiry during finalisation. The call
  stops and saves/returns the best valid creature; if no measurement completed,
  preserve the current unmeasured-result contract rather than fabricating an
  error. — evidence: `test/architecture/training/RustTrainDirDeadline.ts`,
  `test/architecture/training/DeadlineFinalisationStages.ts`,
  `test/architecture/training/FinalisationWindow.ts` — reviewer: met
- **met** — A worse final epoch cannot overwrite the best result; frozen
  neurons, output weights, target error, trace data and metadata survive. —
  evidence: `worst_epoch_last_keeps_everything`, `frozen_parts_and_metadata`,
  `output_weights_two_outputs` and `target_error_stops_early` in
  `test/architecture/training/TrainingLifecycleParity.ts`;
  `test/architecture/training/RustTrainDirTagsAndDraws.ts` — reviewer: met
- **met** — Existing `test/architecture/training/` tests and
  `test/NEAT/PerTaskTrainingTimeout.ts`, `TrainingTaskDeadlineImmutable.ts`,
  `StuckTrainingTaskCancelled.ts`, plus worker timeout-result tests pass against
  Rust. — evidence: the `./quality.sh` run above, which includes
  `test/workers/TrainTimeoutFieldsCrossWorkerBoundary.ts` — reviewer: met
- **partial** — Extend the parity gate to include deterministic training
  fixtures; `native-backprop.yml` and the native deadline probe pass. Use an
  integration/probe for wall-clock responsiveness, not timing assertions in unit
  tests. — evidence: `scripts/parity-gate.sh`,
  `test/architecture/training/NativeDeadlineIntegration.ts` — reviewer: partial
  — reason: CI not yet verified — remaining: merge-verification-only
- **missing** — Test PR: move the capability's tests to Rust, preserving
  scenarios and shared fixtures. — reviewer: missing — reason: external: the
  issue asks for two sequential PRs, so this one has to merge before the second
  is raised
- **missing** — Obtain the documented maintainer removal sign-off before merge.
  — reviewer: missing — reason: external: a maintainer records approval as step
  6 of the checklist in `docs/PARITY_GATE.md` asks
- **unrequested** — an infinite `iterations` throws `NOT_FINITE` — reviewer:
  unrequested — reason: JSON would turn it into "absent" and train the default
- **unrequested** — a new `DatasetError` reason, `UNREADABLE` — reviewer:
  unrequested — reason: Rust reads the dataset folder now, and its read failure
  needs a typed error
- **unrequested** — newborn-grace arithmetic comes from core, with its cap —
  reviewer: unrequested — reason: ageing grace is part of finalisation, and core
  already owned the rule
- **unrequested** — `docs/api/ERRORS.md` also lists `CORRUPT_DATA` and
  `CORRUPT_PROVENANCE` — reviewer: unrequested — reason: the list gained
  `UNREADABLE` and would have read as complete without them

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

- **violation** — Every outcome of a branch you add needs a test that reaches it
  — evidence: `src/architecture/training/TrainingTeardown.ts:205` — reason:
  fixed in this diff, by two tests in
  `test/architecture/training/FinalisationWindow.ts`
- **violation** — A code change owes a docs change: the page still said a legacy
  engine "runs as before" — evidence: `docs/TIMEOUTS.md:607` — reason: fixed in
  this diff
- **violation** — Prose about the PR's own change: three descriptions disagreed
  on when the compacted copy is dropped — evidence: `docs/TIMEOUTS.md:577`,
  `CHANGELOG.md:103`, `src/config/TrainOptions.ts:70` — reason: fixed in this
  diff
- **clean** — workflow and its validator, named tests, deleted helpers, typed
  dataset errors, UUID-only payloads, logging, no timing in unit tests, no
  TypeScript fallback, immutable pins, Australian English. Optional notes, not
  changed: the "past the deadline" comparison is also in the scheduler's
  watchdog (`src/NEAT/PerTaskTrainingTimeout.ts`), and the rule for which `.bin`
  files count is also in `dataFiles`, which scoring uses

Both reviewers read the diff before the last commit. That commit fixes the three
violations and adds a line to `AGENTS.md`; the checks above ran after it.

## Merge verification

- Pending: the required GitHub checks, with `native-backprop.yml` on x86-64.
- Pending: maintainer removal sign-off.
- Not run: the GPU scorer lane and the discovery tests that need a GPU.

## Test Plan

Added:

- `test/architecture/training/TrainingLifecycleParity.ts` replays the recorded
  runs, and repeats them on the real engine when it is there.
- `test/architecture/training/RustTrainDirTagsAndDraws.ts` covers synapse tags
  and the seeded draws.
- `test/architecture/training/FinalisationWindow.ts`: a deadline already passed
  before finalisation disconnects the untrained synthetic probe. It failed when
  that branch was made to skip the disconnect. With time left, the same creature
  gets a compacted copy.
- `test/architecture/training/DeadlineFinalisationStages.ts`: a deadline that
  passes during a successful compaction returns no copy.
- `test/architecture/training/NativeBackpropPreflight.ts` (a `libneat_ai` that
  will not open stops the run), `test/multithreading/TrainDirVanishedDataset.ts`
  (`UNREADABLE`) and `test/architecture/NewbornGrace.ts` (the cap).
- `test/ci/NativeBackpropWorkflow.ts` and `test/scripts/ParityGate.ts` hold the
  workflow and the gate to the new steps.
- Rust unit tests beside each module in `neat-ai/src/training/` except
  `library.rs`, whose refusals are tested through TypeScript.

Changed expectations in existing tests:

- `test/architecture/training/DeadlineFinalisationStages.ts`: the two completed
  runs now start before their deadline, because "expiry during finalisation"
  must stop the call. They still assert what each stage did. A late return has
  its own test.
- `test/architecture/training/TrainingSetup.ts`: the option values are now
  asserted through `prepareTraining`, as the TypeScript resolvers are gone. The
  `fp` test went with `fp`, and `BYTES_PER_RECORD` with that unused field.
- `test/architecture/training/TrainingTeardown.ts`: the role cases run through
  `alignTrace`. The assertions on restoring the best creature went with that
  code: the best creature is loaded when the engine's answer is read, which
  `test/architecture/training/TrainingLifecycleParity.ts` checks.
- `test/architecture/training/FinalisationWindow.ts`: the same edges, through
  `isPastTrainingDeadline`, which replaced a second copy of the rule.
- `test/architecture/training/ExactZeroFinalisation.ts`,
  `test/compact/NonfiniteTrace.ts`, `test/score/FullCorpusScoreFixture.ts`,
  `test/architecture/training/NativeDeadlineIntegration.ts` and
  `test/architecture/training/TrainingTimeout.ts`: arguments, imports, probe
  environment or comments only.
