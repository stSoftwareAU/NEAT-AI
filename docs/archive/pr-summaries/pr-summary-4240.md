## Summary

Deletes the TypeScript back-propagation (step 4 of #4240), stacked on #4249
(step 3), which must merge first. Removed: `Creature.propagate`,
`propagateUpdate`, `applyLearnings` and `traceDir`, the `propagate()` methods on
`IF` / `MINIMUM` / `MAXIMUM` / `Neuron`, `NeuronPropagation`,
`NoChangePropagate`, `TopologicalBackprop*`, `WasmTopologicalBackprop` (with
`handleSpecialNeuronFallback`), the `src/propagate/` accumulate and apply
modules (`Bias`, `Weight`, `Dropout`, Muon, `BackpropBuffers`),
`DenseNumberMap`, the TypeScript training loop and the
`quality.sh --native-core-backprop` flag. About 27,800 lines go, with their
tests and benches. Discovery recording (`distributeElasticError`,
`RecordElasticity`, `toValue`, `limitValue`) stays. Every `trainDir` call trains
in Rust or throws a `RustTrainDirError`. The Rust trainer does not model frozen
genes, so a creature with a frozen synapse or neuron is now refused with reason
`FROZEN` instead of having its frozen values silently moved.

The neat-core half of step 1 (removing `PropagateOutcome::Special`) is still
outstanding: see criterion 2. Part of #4240.

## Spec

### Intent and Rationale

- Deno is being retired, so TypeScript may only call Rust for back-propagation.
  Keeping a TypeScript copy beside the Rust trainer gave two backends that
  disagreed: TypeScript blame stopped at IF/MIN/MAX.
- The code is deleted, not deprecated: since #4249, `trainDir` reaches only the
  Rust trainer, so nothing in production reached it.

### Essential Design Decisions

- Refusing frozen creatures (`FROZEN`) follows the issue's rule that every case
  "runs in Rust, or fails loudly". Silently training frozen weights would be a
  hidden fallback in behaviour. Callers run `unfreezeAll()` first.
- MAXIMUM / MINIMUM are winner-take-all in the Rust trainer:
  NEAT-AI-Backpropagation's `PropagateLayout::linearise_aggregates` ("MINIMUM /
  MAXIMUM keep the single winning link"). Tracing still marks close runner-ups
  `used` through `RunnerUpProximity.ts`, so it keeps a superset of the links the
  trainer trains. The docs now say this instead of describing a runner-up
  gradient leak that no longer exists.
- Tests that still need a trained creature (`MixedSquashChains`, `Checkpoint`,
  `NormaliseGradients`, the Lamarckian harness) train through the Rust trainer.
  Compaction tests build their trace with the `test/_recordTrace.ts` fixture,
  which records forward activations. That is a superset of what the trainer
  records, and the fixture does not claim to model the trainer.

### Undiscoverable Facts

- Intent revalidation: unverified — reviewed Develop@beeb4196baba.
  Classification: **actionable**. The worker's check was unverified. `Develop`
  has not moved past `beeb4196`, and that commit is already merged into this
  branch's base (`bd0cbcdd`), so nothing newer contradicts the issue.
- Owner comment: NEAT-AI-core#929 was closed as not planned, and its step 1
  (removing `Special`) is now part of this issue. Phase 1 (the in-loop
  IF/MIN/MAX/MEAN training, NEAT-AI-core#950) is merged.
- This run made the core change on branch `issue-4240-remove-propagate-special`
  (commit `d0d5571`), but could not push it. The worker's pre-push gate refused
  every push in this run with
  `[PRE_PUSH_BLOCKED] CI's cargo checks cannot be reproduced locally: .github/workflows/discovery-gpu-off.yml: "(cd "${src}" && CARGO_TARGET_DIR=… cargo test --release --lib lifecycle_tests::)" cannot be reproduced faithfully`.
  The gate's spec is built from NEAT-AI's own workflow. That is a
  worker-environment fault, and the gate may not be bypassed.

## Evidence

Backend / library change only (no UI files).

```mermaid
flowchart LR
    T["trainDir (TypeScript)"] --> B["RustTrainDirBridge<br/>refuses: cost, dropout, Muon,<br/>recurrent, feedbackLoop,<br/>predictive coding, FROZEN"]
    B -- supported --> R["libneat_ai_backpropagation (Rust)"]
    B -- unsupported --> E["throw RustTrainDirError"]
    X["Creature.propagate / IF.propagate /<br/>WasmTopologicalBackprop / src/propagate apply"]:::gone
    classDef gone stroke-dasharray: 5 5
```

- `grep -rn "propagate(" src --include=*.ts` prints nothing at the head.
- Frozen refusal: the `FROZEN` cases in
  `test/architecture/training/RustTrainDirBridge.ts`, plus
  `test/transfer/Checkpoint.ts::training refuses frozen synapses and leaves the weights unchanged`
  and `::training refuses frozen neurons and leaves the biases unchanged`.

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **met** — `grep -rn "propagate(" src --include=*.ts` finds no backprop
  implementation, only calls into WASM/FFI — evidence: the grep prints nothing
  at the head; deleted files are listed in the diff — reviewer: met
- **missing** — `PropagateOutcome::Special` no longer exists in neat-core —
  reviewer: partial — reason: the core change (variant removed; the checked loop
  refuses a role-less IF/MAX/MIN with `PropagateError::AggregateWithoutRoles`;
  the legacy loop and WASM export report it `Skipped`; tests and `RELEASING.md`
  entry; `cargo clippy -D warnings` clean, neat-core tests 0 failed) was made
  locally but could not be pushed: the pre-push gate blocked it (see
  Undiscoverable Facts). The Standards reviewer also found that core's
  `RELEASING.md` three-phase flow wants `Special` marked `#[deprecated]` in a
  released version before it is removed. So the next attempt first ships that
  deprecation, then the removal. Nothing has changed in neat-core yet, so
  `missing` rather than the reviewer's `partial`.
- **met** — Every `trainDir` call runs in Rust, or fails loudly. There is no
  TypeScript fallback. — evidence:
  `src/architecture/training/RustTrainDirBridge.ts` (`FROZEN` refusal added
  here; the other refusals come from #4249);
  `test/architecture/training/RustTrainDirBridge.ts` — reviewer: met
- **partial** — Each of the four steps ships as its own PR, so the changes can
  be merged one at a time — evidence: step 3 is #4249, step 4 is this PR, step 1
  phase 1 is NEAT-AI-core#950 (merged) — reviewer: partial — reason: the step-1
  `Special` removal still needs its own NEAT-AI-core PR (criterion 2)
- **unrequested** — `trainDir` refuses a creature with a frozen neuron or
  synapse (`FROZEN`) — reviewer: unrequested — reason: the Rust trainer does not
  model freezing, so without the refusal trainDir would silently move frozen
  values. The issue's "fails loudly" rule covers this case.
- **unrequested** — `bump-deps.sh` WASM smoke specs swapped for
  `ActivateAndTraceBatch4Way`, `WasmScoreScan` and `ElasticDistribution` —
  reviewer: unrequested — reason: the previous smoke specs were deleted with the
  TypeScript backprop, so the gate needed live specs on the same activation and
  elastic-distribution paths

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

- **violation** — the runner-up rule's docs still described a gradient leak
  whose only test (and the TypeScript half) was deleted — evidence:
  `src/methods/activations/aggregate/MAXIMUM.ts:15` — reason: fixed in this
  diff. The docs in `MAXIMUM.ts`, `MINIMUM.ts` and `RunnerUpProximity.ts` now
  state that the Rust trainer is winner-take-all and that tracing keeps a
  superset of what it trains. No leak half remains to drift.
- **violation** — trainer-behaviour stub with no contract source, claiming to
  record "as the Rust trainer does" — evidence: `test/_recordTrace.ts:13` —
  reason: fixed in this diff. It is reworded as a forward-activation fixture
  that is a superset of the trainer's trace and does not model it. Same fix in
  `test/docs/ModExportBanners.ts`.
- **violation** — new assertion checked documentation text (`#4240`,
  `/refuses/`) — evidence: `test/docs/UniqueApproachesPriorArt.ts:276` — reason:
  fixed in this diff (assertion removed; the Muon refusal is covered by the
  `MUON` case in `test/architecture/training/RustTrainDirBridge.ts`)
- **clean** — Review-enforced rules checked with no breach: no timing APIs in
  tests, no `Deno.env.set`/`delete` in tests, no new `console.*` under `src/`,
  no `@std/log`, Australian English, NEAT vs NEAT-AI wording, neuron/creature
  UUID rules, `semanticVersion` untouched, no integer ids on wire formats,
  principle 7 (no TypeScript fallback), TDD for the `FROZEN` refusal, and
  changed test expectations still go red without their code. The reviewer's core
  three-phase-flow finding concerns the NEAT-AI-core commit that was not pushed,
  not this PR, and is recorded under criterion 2. The optional notes that were
  fixed here: `TrainOptions.ts` now lists `FROZEN`, `scripts/test-timings.json`
  drops the deleted `TrainingOutcome.ts`, and `AGENTS.md` no longer lists the
  backprop loop as a core operation NEAT-AI wraps.

## Test Plan

- Removed tests only exercised deleted TypeScript maths
  (`IF`/`MINIMUM`/`MAXIMUM.propagate`, `NeuronPropagation`,
  `TopologicalBackprop*`, `WasmTopologicalBackprop`, Muon, dropout, the
  TypeScript training loop). That functionality and its callers are gone:
  `grep -rn "propagate(" src --include=*.ts` is empty.
- `test/methods/activations/RunnerUpProximity.ts` now asserts the trace's `used`
  flags instead of `applyLearnings` survival. The gradient-leak half was deleted
  with the TypeScript trainer, and the Rust trainer is winner-take-all.
- Tests that still train now train through the Rust trainer:
  `test/transfer/Checkpoint.ts` (frozen creatures are refused and their weights
  and biases are left unchanged), `test/propagate/NormaliseGradients.ts`, and
  the mixed-squash and Lamarckian harnesses.
- `test/docs/UniqueApproachesPriorArt.ts`: the Muon test keeps its scale-caveat
  and unproven assertions. The bench-citation assertion went with the deleted
  `bench/MuonVsBaseline.ts`.
- This run:
  `deno test -A test/docs/UniqueApproachesPriorArt.ts test/docs/ModExportBanners.ts test/methods/activations/RunnerUpProximity.ts`
  passed (26 passed, 0 failed). `test/ci/CoverageTestTimings.ts` and
  `test/ci/CoveragePathScoping.ts` passed (11 passed, 0 failed).
- This run: `./quality.sh --lint-only` and `./quality.sh --check-only` passed
  (exit 0). The full gate was not run here: `./quality.sh` stopped at its
  pre-flight with
  `❌ Native rust_scorer is required (quality.sh default) but was not found.`,
  and this container has neither `rust_scorer` nor `libneat_ai_backpropagation`.
  This run changed only comments, docs, a test fixture's doc and one doc-test
  assertion.

<!-- vibe-quality-gate-skipped reason="rust_scorer (and libneat_ai_backpropagation) not present in this container; quality.sh pre-flight refused; --lint-only and --check-only passed" -->
