## Summary

Output-weight value and count validation now delegate to NEAT-AI-core through
WASM. TypeScript retains input-shape checks, MSE/RMSE policy and frozen copies.

Closes #4339.

## Spec

### Intent and Rationale

- Core's `validate_output_weights` owns the numeric rule used by the Rust
  engines. Both TypeScript validators now consume that verdict, with no
  TypeScript finite, positive or count-matching implementation.
- Preserve the published upstream export and bundle rather than change Rust or
  generated bindings locally.

### Essential Design Decisions

- Non-empty arrays remain configuration policy: core accepts an empty list with
  zero outputs. Type checks include sparse entries and run before wasm-bindgen
  can coerce values.
- Validate at Float32 precision, matching the engines. Underflow to zero and
  overflow are refused; the frozen copy retains the original JavaScript numbers
  for transport.
- Core combines non-finite and non-positive values into `notPositive`. Numeric
  refusals therefore use `OUT_OF_RANGE`, including NaN and infinities, instead
  of rebuilding a TypeScript numeric classifier. Non-number entries retain
  `NOT_FINITE`; count mismatches retain `CROSS_FIELD_VALIDATION`.
- `wasmValidateOutputWeights` owns the ABI decoding. Missing exports use
  `requireWasm` diagnostics; malformed answers throw `WasmError`. Existing
  configuration, scoring and training callers keep using the shared validators.

### Undiscoverable Facts

- Intent revalidation: unverified — reviewed Develop@2120fc1943cf — since
  2026-12-20T07:17:12Z (issue opened) — NOT verified:
  `neat-core/src/weighted_mse.rs` is not a file at that path on Develop and no
  commit since the issue was opened touched it, so it was not checked;
  `wasm_exports.rs` is named without a directory and is not a file at the root
  of Develop, so it was not checked. **Classification: partially superseded.**
  Independently queried the named TypeScript files and `INTENT.md` on NEAT-AI,
  and the actual Rust paths on NEAT-AI-core, through the GitHub API. No newer
  NEAT-AI changes to those paths contradicted the task; neither repository has a
  current `INTENT.md`.
- [Core PR #1061](https://github.com/stSoftwareAU/NEAT-AI-core/pull/1061), merge
  `233eaf94711d1adb4930c253004f4240402e8536`, already delivered the export and
  its native tests. Its published wasm64 bundle supplies this branch's pin.
- Fresh release downloads failed because the HTTPS proxy refused the asset
  connection with HTTP 403. Preserved the bundle, manifest and runtime hashes
  unchanged from existing
  [PR #4345](https://github.com/stSoftwareAU/NEAT-AI/pull/4345), commit
  `cc403051e2dd5b3186ec16f1717fc9be5d5f3314`. Its tarball pin matches GitHub's
  published release digest; `build.sh` verified the preserved content and memory
  model.
- This executor was explicitly instructed “Do not delegate”. No independent
  reviewer agents were dispatched; no reviewer verdicts are claimed below.

## Evidence

Backend-only change. `test/wasm/OutputWeights.ts` exercises the real published
WASM export, including zero-output core behaviour, count failures, numeric
failures and Float32 limits. Existing scorer/trainer doubles are unchanged;
validation at those entry points crosses the real WASM boundary.

```mermaid
flowchart LR
  Config[Configuration] --> Host[Array shape checks]
  Host --> Bridge[WASM ABI]
  Score[Scoring and training count checks] --> Host
  Bridge --> Core[Core validate_output_weights]
  Core --> Verdict[ConfigurationError or acceptance]
```

Parity gate passed with no skipped steps:

```text
Target NEAT-AI-core revision: 233eaf94711d1adb4930c253004f4240402e8536
ok | 5 passed | 0 failed (5ms)
wasm_activation/pkg/wasm_activation_bg.wasm: memory model wasm64 — verified.
ok | 8 passed | 0 failed (67ms)
✅ Parity gate passed (3 step(s)).
```

Issue provenance: #4339 — Validate outputWeights with neat-core's
validate_output_weights through WASM instead of OutputWeights.ts.

## Acceptance Criteria

Executor assessment; independent review was prohibited by the executor brief.

- **met** — The finite / positive / count rule for output weights exists only in
  core. — evidence: `src/costs/OutputWeights.ts`,
  `src/wasm/WasmStandaloneFunctions.ts`, published core PR #1061.
- **met** — Existing `test/costs/OutputWeights.ts` expectations still hold (or
  move to core's tests). — evidence: `test/costs/OutputWeights.ts` and
  `test/wasm/OutputWeights.ts`; core's numeric classification is exercised over
  the real ABI. The deliberate non-finite reason change is documented above;
  rejection, index diagnostics, cost policy, count checks and frozen-copy
  assertions remain protected.
- **met** — `./quality.sh` passes. — evidence: exit 0;
  `9908 passed (2 steps) | 0 failed | 45 ignored`.

## Standards Review

Independent review was not run under the explicit no-delegation instruction.
Executor review found no known violations in numeric ownership, input-shape
validation, error handling, Australian English, bundle provenance or test
assertion preservation. No independent-review provenance marker is asserted.

## Test Plan

- Added `test/wasm/OutputWeights.ts`: real ABI acceptance and rejections,
  minimum/maximum Float32 values, malformed/missing response fields and a
  missing export. The base bundle failed with `validate is not a function`; the
  published replacement passes.
- Extended `test/costs/OutputWeights.ts`: invalid types, sparse arrays and
  Float32 boundaries through direct validation, configuration and output-count
  checks. Sparse-array and precision regressions failed on the unfixed code
  before implementation. The existing non-finite assertion changes only its
  reason from `NOT_FINITE` to core's combined `OUT_OF_RANGE`; its rejection and
  index assertions remain. No existing test declarations or assertions were
  removed.
- Extended `test/score/RustScorerBridgeOutputWeights.ts` and
  `test/architecture/training/RustTrainDirOutputWeights.ts`: precision
  rejections before engine invocation, with accepted minimum-positive controls.
  Both new tests failed with base `OutputWeights.ts` restored and unchanged
  doubles, then passed with the migration.
- Existing `test/NEAT/ScheduledTrainingOutputWeights.ts` covers propagation to
  per-generation training. The focused five-file suite passed 48 tests; the
  subsequent full gate covered the final test code, including the scorer test's
  concurrent assertion scheduling.
- Changed TypeScript lint passed. `deno fmt --check AGENTS.md` passed.
- `NEAT_CORE_REV=233eaf94711d1adb4930c253004f4240402e8536 timeout 900
  ./scripts/parity-gate.sh < /dev/null`
  passed all three steps: `test/scripts/CoreDependencyPolicy.ts` (5 tests),
  bundle verification, and `test/score/WasmJsScoreParity.ts` plus
  `test/costs/MSE.ts` (8 tests).
- `timeout 1800 ./quality.sh < /dev/null` passed: formatting, lint, shell
  syntax, type-checking, native scorer/trainer builds, bundle verification and
  the full suite: **9,908 passed, 0 failed, 45 ignored**. Optional discovery
  verification was skipped because its library was unavailable.
- Checked the existing WASM-only inventory and no-fallback policy in
  `AGENTS.md`; both ownership inventories now include output-weight validation.
  Applied the ownership statements to this diff: no numeric fallback remains.
  Cross-language numeric ownership is core's `weighted_mse.rs`; no new copy was
  introduced. `createNeatConfig`, `evolveDir`, `evaluateDir`,
  `assertRustTrainDirReady` and `tryBatchScoreWithRustScorer` continue through
  the two shared validators; none needed separate wiring changes.

## Deno regression avoided

Used Deno's formatter, linter, type checker and test runner.

## Merge verification

CI and the worker's pre-PR review remain pending. No manual push or issue/PR
lifecycle action was taken; the worker owns those steps.

Not checked: optional discovery/GPU integration and independent agent review.
Rust unit tests were not rerun because no Rust source changed. Fresh release
asset downloading remains unavailable through this container's HTTPS proxy; the
preserved published bundle passed content, memory-model and ABI checks.
Remaining compatibility risk: callers distinguishing numeric `NOT_FINITE`
refusals must use the documented `OUT_OF_RANGE` classification.
