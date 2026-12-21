## Summary

Moved the TypeScript penalty and score arithmetic to NEAT-AI-core's WASM
wrappers, retaining incremental caches, input checks and the overflow warning.
Added literal-score and unavailable-WASM coverage. Full quality remains
unverified after two 900-second timeouts. Part of #4304.

Target: `milestone/4294-src-wasm-and-src-score-formula-via-wasm`. This is an
implementation hand-off; no PR was created.

## Spec

### Intent and Rationale

- `neat-core/src/score.rs` owns the formula consumed by `Score.ts`; the
  TypeScript arithmetic and decade-cap constant are removed.
- Existing goldens and native comparisons protect numerical behaviour. Missing
  WASM capabilities propagate errors through both fresh and populated caches.

### Essential Design Decisions

- `MAGNITUDE_COST` comes from `wasmMagnitudeCost()`. Reading the exported
  constant initialises core during module evaluation, including before worker
  handshakes. Worker comments document this timing change.
- `valuePenalty` now accepts finite non-negative values above
  `Number.MAX_SAFE_INTEGER`. `magnitudePenalty` still clamps in core, preserving
  scoring behaviour.
- Incremental penalty-sum updates remain O(1); existing max rescans remain. The
  once-per-run overflow warning and per-call cached-statistics caps survive.
- Validation's diagnostic-directory lookup must remain usable without loading
  scoring. Its existing state moved to `DiagnosticsDirectory.ts`;
  `Diagnostics.ts` retains its public exports and shares that same state.

### Undiscoverable Facts

- Worker revalidation record, first line:

  ```text
  Intent revalidation: review — reviewed Develop@2120fc1943cf, milestone/4294-src-wasm-and-src-score-formula-via-wasm@129c4e109512 — since 2026-12-16T21:41:02Z (issue opened) — 6 overlapping, 0 cited by an owner, 0 delivered by this issue — INCOMPLETE: `Math.abs` is named without a directory and is not a file at the root of Develop or milestone/4294-src-wasm-and-src-score-formula-via-wasm, so it was not checked; `Math.log10` is named without a directory and is not a file at the root of Develop or milestone/4294-src-wasm-and-src-score-formula-via-wasm, so it was not checked; `RustScorerDatasetParity.ts` is named without a directory and is not a file at the root of Develop or milestone/4294-src-wasm-and-src-score-formula-via-wasm, so it was not checked; `Score.ts` is named without a directory and is not a file at the root of Develop or milestone/4294-src-wasm-and-src-score-formula-via-wasm, so it was not checked; `neat-core/src/score.rs` is not a file at that path on Develop or milestone/4294-src-wasm-and-src-score-formula-via-wasm and no commit since the issue was opened touched it, so it was not checked; `rust_scorer/src/scoring.rs` is not a file at that path on Develop or milestone/4294-src-wasm-and-src-score-formula-via-wasm and no commit since the issue was opened touched it, so it was not checked; `score.rs` is named without a directory and is not a file at the root of Develop or milestone/4294-src-wasm-and-src-score-formula-via-wasm, so it was not checked; 2 named files over the 20-file limit were not checked: test/score/ScoreCacheWeightBias.ts, test/score/ScoreScanRequiresWasm.ts
  ```

  Classification: **actionable**. Reviewed commits `a8458afba7e2`,
  `9b70bc9cdb1a`, `b0a370657d84` and PRs #4313, #4297, #4307 through GitHub.
  They preserve compatible activation work and the overflow warning. Queried
  both branch histories for the actual score paths, omitted tests and
  `INTENT.md`; no additional conflicting change appeared. `INTENT.md` is absent
  on both branches (HTTP 404). Expressions and the external Rust paths are not
  files in this repository.
- Dependency #4303 is closed and PR #4348 is merged into the target. Native
  verification used scorer `0ddb450445790e5c6e300fd48f73367630160716` and
  trainer `39ff513cf37cfa3699f8d68fb1a8a6c0e4a63fb9`, built outside this
  checkout.
- Despite core #994 being closed, the inspected native scorer revision still
  defines its formula in `rust_scorer/src/scoring.rs`. The retained wiring lane
  compares it against core's WASM formula; this change removes the TypeScript
  copy. Native formula consolidation belongs to NEAT-AI-scorer.
- This executor was explicitly instructed: “Do not delegate.” No independent
  reviewer agents ran, and no independent-review provenance is claimed below.

## Evidence

Backend library change; no UI files. Implementation commit tested:
`b90710429b30757637eca893caadc610e4a7ef99`.

```mermaid
flowchart LR
    F[Full and incremental scoring] --> C[Cached components]
    C --> W[WASM wrappers]
    M[MCMC magnitude iterable] --> W
    W --> R["neat-core/src/score.rs"]
```

- Final focused run: **203 passed, 0 failed**, with native scorer comparisons
  active. Worker and identity/version regression run: **47 passed, 0 failed**.
- Final `scripts/parity-gate.sh`: **all three steps passed** — 5 policy tests,
  wasm64 bundle verification at `8801efd41f292b321fde7250b9ba8def17ef388a`, and
  8 scoring/MSE parity tests.
- Full formatting, lint, bash syntax, type checking, native training-library
  loading and WASM verification completed during the last quality attempt. Its
  full test suite did not finish within the command timeout.

`bench/WasmScoreScan.ts`, 1,000 cold-cache recalculations per size:

| Synapses | Before, µs/call | After, µs/call |
| -------- | --------------- | -------------- |
| 55,500   | 4,171.57        | 480.91         |
| 136,000  | 11,150.90       | 1,572.36       |

These timings are indicative measurements on a shared, parallel host, with no
timing assertions. Full recomputation uses one batched penalty-sum call;
incremental penalty updates use two scalar penalty calls.

## Acceptance Criteria

These are executor assessments. Independent review was not dispatched under the
explicit no-delegation instruction.

- **met** — `grep` shows `src/architecture/Score.ts` contains no `Math.log10`,
  no decade-cap arithmetic, no `MAGNITUDE_DECADE_CAP`, and no complexity-penalty
  or version-penalty arithmetic. — evidence: manual inspection and grep of
  `src/architecture/Score.ts` returned no retired formula matches.
- **met** — `src/architecture/Score.ts` contains no "must stay identical"
  comment, in either case. — evidence: manual grep returned no matches.
- **met** — These tests pass with their expected values unchanged:
  `test/score/MagnitudeSelectionPressure.ts`, `test/architecture/Score.ts`,
  `test/score/IncrementalScoreUpdate.ts`, `test/score/FullCorpusScoreFixture.ts`
  (bit for bit), `test/architecture/ScoreFidelity.ts`,
  `test/score/ScoreCacheWeightBias.ts`. — evidence: included in the final
  203-test passing run; existing expectations and fixture data were retained.
- **met** — A new test asserts that the full path (`calculate`) and the
  incremental path (`updateScoreForWeightChange`) give the same hand-worked
  literal score for the same creature and weight change. — evidence:
  `test/score/IncrementalScoreUpdate.ts::IncrementalScoreUpdate: full and incremental scores match a hand-worked literal`.
- **met** — A test asserts that `calculate` throws, rather than falling back to
  TypeScript, when WASM is unavailable. Extend
  `test/score/ScoreScanRequiresWasm.ts` for this. — evidence: fresh-cache and
  populated-cache refusal tests pass after successful module import with the
  real WASM magnitude-cost export.
- **partial** — `./quality.sh` passes. — evidence: the final attempt completed
  initial checks but exited **124** after **900 seconds** during the full test
  suite. — reason: full quality completion remains unverified; no PR was
  created.

## Standards Review

Executor self-review only; independent review was not run. Checked formula
ownership, propagated errors, Australian English, input guards, existing test
assertions, UUID/version invariants, documentation and staged-path safety. No
unresolved implementation defect was identified by these checks. The full-suite
result remains unknown.

## Test Plan

- `test/architecture/Score.ts`: added the independently expected
  `valuePenalty(1e20) === 0.9994` case. It failed on the unfixed milestone code
  with `Value: 100000000000000000000 is too large` and passes after migration.
  Existing assertions remain.
- `test/score/IncrementalScoreUpdate.ts`: added a deterministic IF creature with
  initial score `0.8944075` and changed-weight score `0.8916325`, checked
  exactly through both paths. This already passed before migration and pins
  existing numerical behaviour.
- `test/score/ScoreScanRequiresWasm.ts`: retained existing wrapper refusals and
  added public calculation probes. The populated-cache case failed before
  migration because calculation returned a score. The fresh-cache case already
  protected existing behaviour. The child retains real magnitude-cost bindings;
  import errors fail the child instead of satisfying a calculation assertion.
  Its populated cache comes from a real production calculation.
- `test/validate/CreatureValidateNoWasmBundle.ts`: the new eager score import
  initially stopped its existing refusal probes reaching validation. A real
  neuron/synapse fixture, healthy control and independent directory-state import
  restore those probes. Both original typed-error assertions remain; the
  read-denial case also checks `Requires read access` in the cause.
- `test/score/MagnitudePenaltyEngineParity.ts` and
  `test/score/RustScorerDatasetParity.ts`: refreshed ownership/logarithm
  comments and a failure message; numerical expectations remain unchanged.
- Additional final coverage includes `test/NEAT/MetropolisHastings.ts`,
  `test/NEAT/MCMCConvergenceIntegration.ts`,
  `test/NEAT/RankShapedAcceptance.ts`, `test/score/MagnitudeOverflowWarning.ts`,
  `test/creature/ClampEmojiNotAlarm.ts`,
  `test/score/ScoreFormulaRequiresWasm.ts`, `test/wasm/WasmScoreFormula.ts`,
  `test/utils/Diagnostics.ts`, `test/utils/DiagnosticsDir.ts` and
  `test/validate/DebugWriteDiagnostics.ts`. These and the score suites above
  passed in the final 20-file, 203-test run. No existing assertion was removed.
- Final worker/invariant run passed all 47 tests in
  `test/creature/EpisodeWorkerPoolWorkerInit_test.ts`,
  `test/intelligentDesign/WorkerProcessor.ts`,
  `test/multithreading/WorkerHandler.ts`,
  `test/score/WasmInitialisationBeforeScoring.ts`,
  `test/wasm/WorkerActivation.ts`, `test/workers/WasmWorkerInit.ts`,
  `test/creature/NeuronUuidStability.ts` and
  `test/creature/SemanticVersionStability.ts`.

Migrated call sites:

- `valuePenalty` → `wasmValuePenalty`.
- `magnitudePenalty` → `wasmMagnitudePenalty`, including both incremental weight
  and bias penalty updates.
- `meanMagnitudePenalty` → `wasmMeanMagnitudePenalty`, consumed by
  `MetropolisHastings.computeCreatureWeightBiasPenalty` with its signature kept.
- `sumOfValuePenalties` → `wasmSumMagnitudePenalties` over extracted arrays.
- `calculateScore` → `wasmCalculateScore`, consumed by `calculate`,
  `updateScoreForWeightChange` and `updateScoreForBiasChange`.
- `MAGNITUDE_COST` → `wasmMagnitudeCost`.
- `CreatureValidate.debugWrite` and `Diagnostics.writeDiagnostics` share the
  directory-state owner in `src/utils/DiagnosticsDirectory.ts`; the existing
  diagnostics directory-routing and validation tests passed.

## Quality Handoff

Three attempts were made:

1. `./quality.sh` exited 1:
   `Native rust_scorer is required (quality.sh default) but was not found.`
   Built the native scorer and trainer from the revisions recorded above.
2. The full gate then compiled both prerequisites but reached its 900-second
   timeout during tests, exiting 124.
3. With cached prerequisites, an explicit native scorer path, `DENO_JOBS=2` and
   `NEAT_AI_TEST_HEAP_MB=8192`, the full gate again exited 124 after 900
   seconds. No failed-test verdict was recorded before interruption. The last
   in-flight marker named `test/fix/ForwardOnlyNoSelfLoops.ts`.

The full gate needs to finish on this same implementation before PR creation.
Native prerequisites are built; the next run can resume with:

```bash
DENO_JOBS=2 NEAT_AI_TEST_HEAP_MB=8192 timeout -k 30 900 ./quality.sh < /dev/null
```

## Merge Verification

Pending: completed full quality gate, CI and independent review.

Not checked: the remainder of the full suite, optional native Discovery and GPU
lanes, incremental/worker-startup performance, and independent reviewer agents.
