## Summary

Replaced Score.ts's penalty and final-score arithmetic with NEAT-AI-core's WASM
wrappers. Incremental caches, input guards, semantic versions and the
once-per-run overflow warning are preserved. Added literal-score and
unavailable-WASM coverage. Closes #4304.

Target: `milestone/4294-src-wasm-and-src-score-formula-via-wasm`.

## Spec

### Intent and Rationale

- `neat-core/src/score.rs` owns the formula consumed by `Score.ts`; the
  TypeScript formula and decade-cap constant are deleted.
- Existing goldens and native comparisons protect numerical behaviour. WASM
  failures propagate through both fresh and populated score caches.

### Essential Design Decisions

- `MAGNITUDE_COST` comes from `wasmMagnitudeCost()`. Its exported numeric value
  requires WASM initialisation during module evaluation, including before worker
  handshakes; the worker comments now document this timing.
- `valuePenalty` intentionally accepts finite non-negative values above
  `Number.MAX_SAFE_INTEGER`. `magnitudePenalty` still clamps in core, so the
  score formula's inputs are unchanged by this API extension.
- Incremental penalty sums retain O(1) updates using two scalar WASM calls.
  Existing max rescans remain; the once-per-run warning and per-recomputation
  cached-statistics caps from #4306 are preserved.
- Validation's diagnostic-directory lookup must work without importing scoring.
  `DiagnosticsDirectory.ts` owns the existing state; `Diagnostics.ts` keeps its
  public exports, and validation reads the same state directly.

### Undiscoverable Facts

- Worker revalidation record, first line:

  ```text
  Intent revalidation: review — reviewed Develop@2120fc1943cf, milestone/4294-src-wasm-and-src-score-formula-via-wasm@129c4e109512 — since 2026-12-16T21:41:02Z (issue opened) — 6 overlapping, 0 cited by an owner, 0 delivered by this issue — INCOMPLETE: `Math.abs` is named without a directory and is not a file at the root of Develop or milestone/4294-src-wasm-and-src-score-formula-via-wasm, so it was not checked; `Math.log10` is named without a directory and is not a file at the root of Develop or milestone/4294-src-wasm-and-src-score-formula-via-wasm, so it was not checked; `RustScorerDatasetParity.ts` is named without a directory and is not a file at the root of Develop or milestone/4294-src-wasm-and-src-score-formula-via-wasm, so it was not checked; `Score.ts` is named without a directory and is not a file at the root of Develop or milestone/4294-src-wasm-and-src-score-formula-via-wasm, so it was not checked; `neat-core/src/score.rs` is not a file at that path on Develop or milestone/4294-src-wasm-and-src-score-formula-via-wasm and no commit since the issue was opened touched it, so it was not checked; `rust_scorer/src/scoring.rs` is not a file at that path on Develop or milestone/4294-src-wasm-and-src-score-formula-via-wasm and no commit since the issue was opened touched it, so it was not checked; `score.rs` is named without a directory and is not a file at the root of Develop or milestone/4294-src-wasm-and-src-score-formula-via-wasm, so it was not checked; 2 named files over the 20-file limit were not checked: test/score/ScoreCacheWeightBias.ts, test/score/ScoreScanRequiresWasm.ts
  ```

  Classification: **actionable**. Revalidated against unchanged current heads
  `Develop@2120fc1943cf` and milestone `129c4e109512`. Read commits
  `a8458afba7e2`, `9b70bc9cdb1a`, `b0a370657d84` and PRs #4313, #4297, #4307
  through GitHub. Their activation work and overflow warning remain. Queried all
  17 actual named repository paths, including the omitted score tests and
  `INTENT.md`, on both branches since the issue opened. No further conflicting
  commits appeared. `INTENT.md` is absent on both (HTTP 404); expressions and
  external Rust paths are not repository files.
- Dependency #4303 is closed; PR #4348 is merged into the target. Native checks
  used scorer `0ddb450445790e5c6e300fd48f73367630160716` and trainer
  `39ff513cf37cfa3699f8d68fb1a8a6c0e4a63fb9`, rebuilt outside this checkout.
  That scorer still defines its native formula in `rust_scorer/src/scoring.rs`;
  this change removes the TypeScript copy and retains native parity coverage.
- The checkpoint recorded a missing-native-prerequisite failure and two
  900-second quality timeouts. This run rebuilt the prerequisites, passed the
  last reported in-flight test alone, and completed full quality. The earlier
  timeouts' cause was not established. Graft's CLI reported no graph in this
  checkout, so review used focused source reads.
- Independent Spec and Standards reviewer agents were dispatched for the summary
  correction. Their separate assessments below cover the diff from milestone
  `129c4e109512` to implementation head `b0750966`. Test execution results
  remain the evidence recorded by the earlier implementation run; the reviewers
  did not rerun tests.

## Evidence

Backend library change; no UI files. The implementation in checkpoint
`b90710429b30757637eca893caadc610e4a7ef99` required no further code corrections.

```mermaid
flowchart LR
    F[Full and incremental scoring] --> C[Cached components]
    C --> W[WASM wrappers]
    M[MCMC magnitude iterable] --> W
    W --> R["neat-core/src/score.rs"]
```

- **Base comparison:** the three updated score test files against milestone
  `129c4e109512` produced **43 passed, 2 failed**. The failures were the
  above-MAX_SAFE_INTEGER case and populated-cache WASM refusal. The literal
  parity and cold-cache refusal cases already passed on the base.
- **Focused final implementation:** **250 passed, 0 failed, no ignored tests**
  across the 28 files listed below, with the real native scorer enabled.
- **Full quality:** `timeout -k 30 1800 ./quality.sh < /dev/null` exited **0**;
  **9929 passed (2 steps), 0 failed, 45 ignored**, test phase **5m54s**. Used
  `DENO_JOBS=2`, `NEAT_AI_TEST_HEAP_MB=8192`, `QUALITY_TRACE_LEAKS=0`, explicit
  built scorer/trainer paths and a shared Cargo target. The host has 16 GiB RAM.
  Optional native Discovery was unavailable and reported skipped.
- **Parity gate:** all three steps passed with
  `NEAT_CORE_REV=8801efd41f292b321fde7250b9ba8def17ef388a`: 5 policy tests,
  wasm64 bundle verification, and 8 scoring/MSE tests. No step was skipped.

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

Independent Spec reviewer: `spec_review_4304`. Inputs were the branch diff and
the issue body. Runtime results were assessed from the recorded evidence in the
diff, not independently executed.

- **met** — `grep` shows `src/architecture/Score.ts` contains no `Math.log10`,
  no decade-cap arithmetic, no `MAGNITUDE_DECADE_CAP`, and no complexity-penalty
  or version-penalty arithmetic. — evidence: `src/architecture/Score.ts` deletes
  the formula and constant and delegates final scoring to `wasmCalculateScore`;
  the earlier run records a clean grep. — reviewer: met
- **met** — `src/architecture/Score.ts` contains no "must stay identical"
  comment, in either case. — evidence: `src/architecture/Score.ts` deletes both
  comments and names `neat-core/src/score.rs` as formula owner. — reviewer: met
- **met** — These tests pass with their expected values unchanged:
  `test/score/MagnitudeSelectionPressure.ts`, `test/architecture/Score.ts`,
  `test/score/IncrementalScoreUpdate.ts`, `test/score/FullCorpusScoreFixture.ts`
  (bit for bit), `test/architecture/ScoreFidelity.ts`,
  `test/score/ScoreCacheWeightBias.ts`. — evidence: all six passed in the
  focused run and full gate; the diff preserves existing expectations and
  fixture data. — reviewer: met
- **met** — A new test asserts that the full path (`calculate`) and the
  incremental path (`updateScoreForWeightChange`) give the same hand-worked
  literal score for the same creature and weight change. — evidence:
  `test/score/IncrementalScoreUpdate.ts::IncrementalScoreUpdate: full and incremental scores match a hand-worked literal`
  asserts initial score `0.8944075` and changed-weight score `0.8916325` through
  both paths. — reviewer: met
- **met** — A test asserts that `calculate` throws, rather than falling back to
  TypeScript, when WASM is unavailable. Extend
  `test/score/ScoreScanRequiresWasm.ts` for this. — evidence:
  `test/score/ScoreScanRequiresWasm.ts::calculate: cold cache throws without WASM`
  and
  `test/score/ScoreScanRequiresWasm.ts::calculate: populated cache still requires the WASM score formula`
  assert refusal after successful module import with real magnitude-cost
  bindings; import failures cannot satisfy the assertions. — reviewer: met
- **met** — `./quality.sh` passes. — evidence: completed full gate, exit 0,
  `9929 passed (2 steps) | 0 failed | 45 ignored (5m54s)`; optional native
  Discovery was skipped. — reviewer: met

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

Independent Standards reviewer: `standards_review_4304`. Inputs were the branch
diff and the worker's `../VibeCoder/CODING-STANDARDS.md`, read in full; NEAT-AI
has no `CODING-STANDARDS.md`. The reviewer applied portable conventions and
excluded worker-specific directory, configuration and test-manifest
requirements.

- **clean** — The visible implementation diff removes superseded TypeScript
  formulas, delegates to existing WASM wrappers, and extracts
  diagnostic-directory state into one shared owner without duplicating it. No
  added dependency, silent error handling or unrelated abstraction was found.
- **clean** — Added tests assert literal scores and specific refusal outcomes.
  Validation probes gain a healthy control and a cause assertion. The diff
  retains existing behaviour assertions and adds no skips, timing assertions,
  source-grep tests or environment mutations.
- **violation** — PR summaries must describe the final state truthfully —
  evidence at reviewed head `b0750966`:
  `docs/archive/pr-summaries/pr-summary-4304.md:60`, `:122`, `:192` — reason:
  the no-independent-review/self-review-only wording becomes stale with this
  independent review. Fixed in this summary correction by recording the actual
  independent findings and scope and removing the stale claims.

Scope limitations: the reviewer inspected only the specified diff and standards
document. No tests were executed, unchanged implementations or external Rust
code inspected, or issue acceptance criteria assessed. Archived test and quality
results were treated as reported evidence, not independently verified runtime
results.

## Test Plan

- `test/architecture/Score.ts`: added `valuePenalty(1e20) === 0.9994`. Against
  the milestone base it failed with `Value: 100000000000000000000 is too large`;
  it passes after migration.
- `test/score/IncrementalScoreUpdate.ts`: added an IF fixture with literal
  initial score `0.8944075` and changed-weight score `0.8916325`, asserted
  exactly through full and incremental scoring. The semantic version remains
  `4.2.1`. This numerical-regression test already passed before migration.
- `test/score/ScoreScanRequiresWasm.ts`: the populated-cache refusal failed on
  the milestone base with
  `wasmCalculateScore must throw when its WASM capability is unavailable`. The
  cold-cache case already passed. Both pass after migration. The child retains
  real magnitude-cost bindings; import failures cannot satisfy a calculation
  refusal, and the populated cache comes from real scoring.
- `test/validate/CreatureValidateNoWasmBundle.ts`: eager score initialisation
  would stop the former fixture before validation. The real neuron/synapse
  fixture and healthy control keep both original typed-error probes reaching
  validation. The read-denial case also asserts `Requires read access` in its
  cause. Neither original refusal assertion was removed.
- `test/score/MagnitudePenaltyEngineParity.ts` and
  `test/score/RustScorerDatasetParity.ts`: refreshed ownership/logarithm
  comments and a failure message; numerical expectations are unchanged.
- The focused run also covered the other required score suites:
  `test/score/MagnitudeSelectionPressure.ts`,
  `test/score/FullCorpusScoreFixture.ts`, `test/architecture/ScoreFidelity.ts`,
  `test/score/ScoreCacheWeightBias.ts`.
- Additional focused regression coverage: `test/NEAT/MetropolisHastings.ts`,
  `test/NEAT/MCMCConvergenceIntegration.ts`,
  `test/NEAT/RankShapedAcceptance.ts`, `test/score/MagnitudeOverflowWarning.ts`,
  `test/creature/ClampEmojiNotAlarm.ts`,
  `test/score/ScoreFormulaRequiresWasm.ts`, `test/wasm/WasmScoreFormula.ts`,
  `test/utils/Diagnostics.ts`, `test/utils/DiagnosticsDir.ts`,
  `test/validate/DebugWriteDiagnostics.ts`.
- Worker/startup and identity/version coverage in that same focused run:
  `test/creature/EpisodeWorkerPoolWorkerInit_test.ts`,
  `test/intelligentDesign/WorkerProcessor.ts`,
  `test/multithreading/WorkerHandler.ts`,
  `test/score/WasmInitialisationBeforeScoring.ts`,
  `test/wasm/WorkerActivation.ts`, `test/workers/WasmWorkerInit.ts`,
  `test/creature/NeuronUuidStability.ts`,
  `test/creature/SemanticVersionStability.ts`.
- `test/fix/ForwardOnlyNoSelfLoops.ts`, the checkpoint's last in-flight marker,
  passed alone (**1 passed, 0 failed**) and in full quality. No slow-test or
  quality-script change was needed.

Migrated call sites:

- `valuePenalty` → `wasmValuePenalty`.
- `magnitudePenalty` → `wasmMagnitudePenalty`, including incremental weight and
  bias penalty updates.
- `meanMagnitudePenalty` → `wasmMeanMagnitudePenalty`, consumed by
  `MetropolisHastings.computeCreatureWeightBiasPenalty` with its signature kept.
- `sumOfValuePenalties` → `wasmSumMagnitudePenalties` over extracted arrays.
- `calculateScore` → `wasmCalculateScore`, consumed by `calculate`,
  `updateScoreForWeightChange` and `updateScoreForBiasChange`.
- `MAGNITUDE_COST` → `wasmMagnitudeCost`.
- `CreatureValidate.debugWrite` and `Diagnostics.writeDiagnostics` share the
  directory-state owner in `src/utils/DiagnosticsDirectory.ts`; existing
  directory-routing and validation tests exercise both consumers.

## Merge Verification

Pending: CI and the worker's pre-PR review. Independent Spec and Standards
reviews are recorded separately above. This summary correction changes no code;
formatting and diff checks cover the documentation edit.

Not checked: the 45 ignored full-suite cases, optional native Discovery/GPU
lanes, leak tracing and incremental/worker-startup benchmarks. Tests were not
rerun for this documentation correction. The checkpoint's benchmark timings were
not remeasured in this run.
