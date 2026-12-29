## Summary

Moved training lifecycle policy into the public Rust `neat-ai::training`
modules. Both `trainDir` entry points use Rust for dataset preparation,
settings, deadlines, capability refusals, requests, results, finalisation
ordering, compact selection and trace alignment. Superseded TypeScript policy is
removed; the native trainer retains its epoch loop.

Expiry after successful compaction now returns the best native creature and
trace without starting validation. Synapse metadata survives native training.
Training requires `libneat_ai` alongside the backprop library; install the
matching library with `./scripts/runlib.sh`.

This is the implementation PR; the separate test-migration PR is outstanding.

Part of #4489

## Spec

### Intent and Rationale

- Give Rust one owner for lifecycle decisions while preserving recorded training
  behaviour and the native epoch loop.
- Admit each unbounded finalisation stage against the immutable deadline.
  Preserve full, partial and unmeasured outcomes.
- Make the policy accessible to native Rust callers as well as the JSON bridge.

### Essential Design Decisions

- Structural operations still use the production WASM core through live-creature
  adapters. The engine remains a separate FFI library; no creature types are
  linked across the differing core revisions.
- Public owners include `settings::{resolve, timeout_ts}`, `request::build`,
  `outcome::judge`, `library::refusal`,
  `finalisation::{next, age_compact,
  compact_choice}`, `trace::align` and
  `DatasetSize::order_draws`. Grace arithmetic is re-exported from core.
- Deliberate difference: grace budgets saturate at core's u32 limit,
  4,294,967,295 rounds. Ordinary budgets retain their values and age once.
- Engine synapse-tag omissions are handled by UUID/role matching in the adapter.
  The engine is not a declared Cargo dependency here; it is not linked or
  modified by this PR.

### Undiscoverable Facts

- Intent revalidation: review — reviewed Develop@e759c2293a53,
  milestone/4456-move-the-training-and-tuning-steps-to-rust@883e410e8c61 — since
  2026-12-28T07:09:25Z (issue opened) — 15 overlapping, 0 cited by an owner, 0
  delivered by this issue — INCOMPLETE: seven basename-only paths were
  unchecked. Classification: **actionable** after checking their full paths on
  both branches and reading the overlapping commits/PRs. No `INTENT.md` is
  tracked. The milestone head `883e410e8c61` is merged into this branch.
- Dependencies #4452, #4487 and #4488 are closed; sync PR #4568 is merged. The
  newer frozen/ordinary-trainer and cache changes are preserved.
- Validation ran on ARM64 Linux. Both engines were built through
  `scripts/native_engine.sh` from public pins. The scorer was built from
  `32c69c02a74d31f3f9147db72c8e9b3faab151cc`.
- Independent reviewer agents were not dispatched because this executor was
  explicitly instructed not to delegate. No independent verdict or reviewer
  provenance marker is claimed below.

## Evidence

Backend-only change.

```mermaid
flowchart LR
    Entry[trainDir / trainDirAsync] --> Policy[Rust preparation and request]
    Policy --> Engine[Native epoch loop]
    Engine --> Outcome[Rust outcome and trace policy]
    Outcome --> Input[Return input when nothing trained]
    Outcome --> Stopped[Return best native result when stopped]
    Outcome --> Admission[Rust stage admission]
    Admission --> Host[Live-creature WASM adapter]
    Host --> Admission
    Admission --> Stopped
    Admission --> Finished[Trained result and optional compact copy]
```

| Check                                                          | Final implementation result                 |
| -------------------------------------------------------------- | ------------------------------------------- |
| Focused training, compaction, grace, deadline and worker suite | 341 passed, 0 failed, 1 ignored             |
| Rust tests                                                     | 90 passed, 0 failed                         |
| Parity gate policy checks                                      | 5 passed                                    |
| Parity gate Deno suite                                         | 325 passed, 0 failed, 1 ignored             |
| Full `./quality.sh < /dev/null`                                | 9,966 passed, 0 failed, 43 ignored; 2 steps |
| Rust format/lint, Deno format/lint/type checks                 | Passed through the full gate                |

`./build.sh --rev f6ac8e954e66f5efd280c44905bca17dd665a518` verified the
existing WASM bundle unchanged. Then `scripts/parity-gate.sh --skip-sync` ran
policy, Rust and Deno checks; sync had already run explicitly against that
immutable pin rather than advancing Develop.

Eleven fixture cases actually ran against the current engine; twelve fixtures
replay through both entry points. The seeded-random case remains replay-only
because its original native crypto seed was not recorded. Live tolerances remain
**1e-6 error** and **1e-5 weights and biases**; replay comparisons remain exact.

The focused run included the complete test list in
`.github/workflows/native-backprop.yml`, with both engine variables set.
`test/architecture/training/NativeDeadlineIntegration.ts` invoked the native
probe for productive expiry, already-expired input, legacy behaviour, the real
worker boundary and scheduling. GitHub's x86 workflow itself remains pending.

Pins reused: current engine `038b3a25625dfc0ef08e449fd8978603469f6820`
(v0.1.74), legacy engine `f444bc4c1d73c088e8ec1188252df6da4501efca` (v0.1.49),
and crate core `38b42af23956cc8f68bd9362502752336d3ca876` (v0.48.4), now using
immutable `rev`. WASM uses core v0.50.13 at
`f6ac8e954e66f5efd280c44905bca17dd665a518`; the current engine independently
uses core v0.49.3. Structural operations were not moved onto the older native
core.

## Acceptance Criteria

These are local assessments, not independent reviewer verdicts.

- **met** — From the same creature, corpus, options and recorded draws, the Rust
  lifecycle reaches the reference error within the existing parity tolerance and
  preserves the selected best creature and trace. Capture reference fixtures
  before deleting remaining TS logic. — evidence:
  `test/architecture/training/TrainingLifecycleParity.ts` and
  `test/fixtures/training/README.md`; live/replay coverage above.
- **met** — Deterministic clock/deadline tests cover already-expired input,
  expiry during productive training and expiry during finalisation. The call
  stops and saves/returns the best valid creature; if no measurement completed,
  preserve the current unmeasured-result contract rather than fabricating an
  error. — evidence: `test/architecture/training/RustTrainDirDeadline.ts`,
  `test/architecture/training/DeadlineFinalisationStages.ts` and
  `neat-ai/src/training/finalisation.rs`.
- **met** — A worse final epoch cannot overwrite the best result; frozen
  neurons, output weights, target error, trace data and metadata survive. —
  evidence: the recorded worst-final-epoch, frozen, weighted, target-error and
  trace-store cases in `test/architecture/training/TrainingLifecycleParity.ts`,
  plus `test/architecture/training/RustTrainDirTagsAndDraws.ts`.
- **met** — Existing `test/architecture/training/` tests and
  `test/NEAT/PerTaskTrainingTimeout.ts`, `TrainingTaskDeadlineImmutable.ts`,
  `StuckTrainingTaskCancelled.ts`, plus worker timeout-result tests pass against
  Rust. — evidence: focused/full runs, including
  `test/workers/TrainTimeoutFieldsCrossWorkerBoundary.ts` and
  `test/architecture/training/NativeTrainingWorkerResults.ts`.
- **partial** — Extend the parity gate to include deterministic training
  fixtures; `native-backprop.yml` and the native deadline probe pass. Use an
  integration/probe for wall-clock responsiveness, not timing assertions in unit
  tests. — evidence: `scripts/parity-gate.sh`,
  `test/architecture/training/NativeDeadlineIntegration.ts` and
  `.github/workflows/native-backprop.yml` — reason: CI not yet verified —
  remaining: merge-verification-only.
- **missing** — Test PR: move the capability's tests to Rust, preserving
  scenarios and shared fixtures. List every dropped test with its reason. Retain
  only necessary cross-language API/transport parity coverage until runtime
  retirement. — reason: external: this implementation PR must land before the
  sequential test-migration PR; no test migration is claimed here.
- **missing** — Obtain the documented maintainer removal sign-off before merge.
  — reason: external: a maintainer must record removal sign-off under
  `docs/PARITY_GATE.md` before merging this implementation.

## Standards Review

Independent reviews were not run: delegation was prohibited for this executor.
Local validation covered production paths, UUID/version stability, error
propagation, immutable pins, formatting, linting and type checking. No
independent review marker is included.

## Test Plan

- Added successful-compaction expiry coverage in
  `test/architecture/training/DeadlineFinalisationStages.ts`. It failed against
  milestone production code with the same new double, returning a compact copy
  after expiry, and passes on the implementation. Its in-time control returns
  that valid copy; best error and trained weights remain asserted.
- Added the oversized grace boundary in `test/architecture/NewbornGrace.ts`. It
  failed against the milestone's TypeScript helper and passes against core.
  Existing malformed, spent, ordinary and serialisation assertions remain.
- Rust finalisation tests cover stage order, expiry before unbounded stages,
  empty/successful compaction, optional refusal and invalid stages. JSON tests
  retain settings/dataset values while adding structural flags, draw counts and
  compact-lineage ageing.
- `test/architecture/training/TrainingSetup.ts` now exercises `prepareTraining`
  and resolved timeouts. The unused `fp` helper/test is removed with its
  implementation. Infinite iterations remain refused before JSON can convert
  Infinity into absence.
- `test/architecture/training/TrainingTeardown.ts` retains role-matching
  scenarios through `alignTrace`;
  `test/architecture/training/FinalisationWindow.ts` retains deadline values
  through `isPastTrainingDeadline`. Completed finalisation cases now start in
  time; a separate late-start case asserts the new deadline rule.
- `test/architecture/training/ExactZeroFinalisation.ts` and
  `test/compact/NonfiniteTrace.ts` adapt to teardown's signature without
  dropping outcome assertions. `test/score/FullCorpusScoreFixture.ts` changes
  its dataset import; `test/architecture/training/TrainingTimeout.ts` changes a
  comment.
- Additional passing coverage:
  `test/architecture/training/NativeBackpropPreflight.ts`,
  `test/architecture/training/NativeDeadlineIntegration.ts`,
  `test/architecture/training/RustTrainDirTagsAndDraws.ts`,
  `test/multithreading/TrainDirVanishedDataset.ts`,
  `test/ci/NativeBackpropWorkflow.ts` and `test/scripts/ParityGate.ts`. Named
  test paths were checked at the head.
- Changed consumers share the same owners: both training entries; bridge
  readiness/request/result paths; teardown stage dispatch; compact selection in
  teardown and synthetic pruning; and grace helpers in `compactUnused` and
  teardown. Their existing regressions passed.

## Merge verification

- Pending: GitHub required checks, including `native-backprop.yml` on x86, and
  independent review.
- Required before merge: maintainer removal sign-off under
  `docs/PARITY_GATE.md`.
- Follow-on delivery: the separate Rust test-migration PR, with another version
  bump and scenario/replacement inventory.
- Not checked: GPU scorer lane and native discovery/GPU integration. The full
  gate used the CPU scorer and reports its ignored tests.
