# PR Summary — Issue #4294

## Summary

`Score.ts`'s weight/bias statistics scans now run only in NEAT-AI-core's WASM
and throw when the bundle is unavailable. The TypeScript copy of core's
`compute_score_components` / `scan_max_weight` / `scan_max_bias` is deleted.

The penalty and score formulas (`valuePenalty`, `magnitudePenalty`,
`meanMagnitudePenalty`, `calculate`) are still TypeScript. The pinned bundle
(core `83b97ed`) and core `Develop` (`447f43a`, re-checked 2026-12-16) export no
value, magnitude or score function. The core change that adds those exports was
written and tested, but the worker's pre-push hook refused to push it, and it
now conflicts with core `Develop` (see Undiscoverable Facts).

Part of #4294.

## Spec

### Intent and Rationale

- The issue wants TypeScript to only call Rust for scoring. The scans were the
  part of `Score.ts` that could move this run, because the bundle already
  exports them. A wrapper that returned `undefined` let `Score.ts` quietly use
  its TypeScript copy (principle 7, AGENTS.md "WASM-only operations").
- `requireWasm` was reused rather than adding a second "bundle missing" error.
  Its new optional `owner` argument makes the message name
  `WasmStandaloneFunctions`, not `WasmTopologyOps`.

### Essential Design Decisions

- When the old value is no longer in the creature, the max scan passes an
  out-of-range index (`weights.length` / `biases.length`). Core's `scan_max_*`
  then excludes nothing, which is exactly what the deleted TypeScript loop did.
- The formula functions keep their TypeScript bodies until a core release
  exports them. The issue forbids a TypeScript fallback, so a wrapper that calls
  exports the bundle lacks would throw on every score.

### Undiscoverable Facts

- Intent revalidation: unverified — reviewed Develop@456a319d82a9 — since
  2026-12-15T23:10:38Z (issue opened). The worker's check was unverified, so I
  listed commits with `gh api …/commits?sha=Develop&since=…&path=` myself:
  `src/architecture/Score.ts` has none since the issue opened, and there is no
  `INTENT.md`. Classification: **actionable**.
- Core change, needs a rebase before it can be re-applied (local commit
  `abf0c8c` on `issue-neat-ai-4294-score-wasm-exports`, not pushed). It was
  written on core `da75228`. Core `Develop` has since moved to `447f43a` ("One
  owner for the score formula… (Issue #994) (#1005)"), and
  `git merge-tree origin/Develop abf0c8c` reports a conflict in
  `neat-core/src/score.rs`. The commit adds:
  - `neat-core/src/score.rs` gains `sum_magnitude_penalties(weights, biases)`.
    Its tests expect 0.4995 for `[10, -100, 0.5]`+`[1000]`, 0 for empty input,
    and an error for NaN.
  - `neat-core/src/wasm_exports.rs` gains `value_penalty`, `magnitude_penalty`,
    `mean_magnitude_penalty`, `sum_magnitude_penalties`, `calculate_score` and
    `magnitude_cost`. Every `ScoreError` is thrown as a JS error.
  - `cargo fmt`, `cargo test -p neat-core --lib score::` (12 passed) and
    `cargo clippy -D warnings` passed. The wasm target was not compiled (no
    wasm32 std in the container).
- The push to `stSoftwareAU/NEAT-AI-core` fails with
  `[PRE_PUSH_BLOCKED] CI's cargo checks cannot be reproduced locally:
  .github/workflows/discovery-gpu-off.yml …`.
  That workflow is NEAT-AI's, not core's: the hook's spec
  (`ciCargo.unverifiable`) is built from the claim repo at run start, whatever
  repo is pushed to. The code that must change is in stSoftwareAU/VibeCoder
  (`worker/deno/lib/pre_push_gate.ts` and the code that writes the hook's spec).
  No open VibeCoder issue tracks it.

## Evidence

Backend-only change; no UI files touched.

```mermaid
flowchart LR
    S[Score.ts scans] --> W[WasmStandaloneFunctions wrappers]
    W -->|bundle loaded| C[core score_scan.rs]
    W -->|bundle missing| E[requireWasm throws<br/>WasmStandaloneFunctions.name requires…]
```

- `test/score/ScoreScanRequiresWasm.ts` ran against the base
  `WasmStandaloneFunctions.ts`: 1 passed, 3 failed (the wrappers returned
  `undefined`). At the head: 4 passed.
- The targeted score tests passed (86 tests across 10 files, listed in the Test
  Plan).
- The full gate, discovery stage included, was run three times at the head:
  `./quality.sh --rust-scorer-bin=<built rust_scorer>` with
  `NEAT_AI_BACKPROP_LIB_PATH` set to a freshly built
  `libneat_ai_backpropagation.so` and `NEAT_AI_DISCOVERY_LIB_PATH` set to the
  installed `libneat_ai_discovery.so`. The discovery stage printed
  `✅ Discovery library loaded successfully` each time. The results are under
  "`./quality.sh` runs" in the Test Plan.

### Parity gate (principle 6, `docs/PARITY_GATE.md`)

The PR deletes superseded TypeScript implementations, so the pre-removal parity
gate was run at the head `878a028d762588e67f7432ef2ab2caf740748046` with all
three steps enabled and no skip flags, against the pinned `neatCore.rev`
`83b97ed77311c8b90d9f03fbc678f157a66cd9c4` (`wasm64`). `./build.sh` resolves the
ref's newest revision by default, so the run held it to the pin with
`NEAT_CORE_REV`, and `wasm_activation/pkg` was deleted first so step 2 had to
download and verify the release bundle rather than reuse the vendored copy:

```sh
rm -rf wasm_activation/pkg
NEAT_CORE_REV=83b97ed77311c8b90d9f03fbc678f157a66cd9c4 ./scripts/parity-gate.sh
```

It exited 0. Final output (JSR download lines omitted):

```text
[1/3] Core dependency policy check...
running 5 tests from ./test/scripts/CoreDependencyPolicy.ts
ok | 5 passed | 0 failed (18ms)

[2/3] WASM package sync from NEAT-AI-core pin...
Target NEAT-AI-core revision: 83b97ed77311c8b90d9f03fbc678f157a66cd9c4
Memory model: wasm64 (asset wasm_activation-wasm64-pkg.tar.gz)
Downloading wasm_activation-wasm64-pkg.tar.gz from stSoftwareAU/NEAT-AI-core release wasm-bundle-83b97ed77311c8b90d9f03fbc678f157a66cd9c4...
Tarball SHA-256 verified via sidecar wasm_activation-wasm64-pkg.tar.gz.sha256 and deno.json neatCore.assetSha256.
Downloaded tarball SHA-256: a500725878b2f7ad44601befb57b3ae1a9246b0210a8d449e9a01bd56c9248c0
wasm_activation/pkg/wasm_activation_bg.wasm: memory model wasm64 — verified.
✅ wasm_activation/pkg refreshed to stSoftwareAU/NEAT-AI-core@83b97ed77311c8b90d9f03fbc678f157a66cd9c4

[3/3] Deno parity tests (WASM score parity + MSE cost)...
running 2 tests from ./test/score/WasmJsScoreParity.ts
running 6 tests from ./test/costs/MSE.ts
ok | 8 passed | 0 failed (176ms)

✅ Parity gate passed (3 step(s)).
```

- Counts: step 1, 5 passed, 0 failed; step 3, 8 passed, 0 failed.
- The freshly downloaded bundle is byte-identical to the committed one:
  afterwards `git status` showed no change under `wasm_activation/pkg`,
  `deno.json` or `src/wasm/WasmBundleSha256.ts`.
- Step 2 printed one HTTP 403 from its first download strategy (the `gh` release
  path, which uses GraphQL and is blocked in the runner) before the fallback
  download succeeded and verified the tarball hash above. That 403 is what
  stopped the earlier run.

## Test Plan

- Added `test/score/ScoreScanRequiresWasm.ts`. A child process imports only the
  WASM wrapper modules. The test asserts that WASM is unavailable there
  (positive control), and that each of `wasmComputeScoreComponents`,
  `wasmScanMaxWeight` and `wasmScanMaxBias` throws
  `WasmStandaloneFunctions.<name> requires the NEAT-AI-core WASM bundle … never
  initialised`.
  It failed 3 of 4 against the base wrappers and passes at the head.
- Added to `test/wasm/WasmTopologyOpsRequireWasm.ts`: "requireWasm names the
  owning module when one is given". The existing assertions are unchanged.
- No existing test expectation was edited.
- Run at the head with `deno test -A`, all passed (86 tests):
  - `test/score/ScoreScanRequiresWasm.ts`, `test/score/WasmScoreScan.ts`,
    `test/score/IncrementalScoreUpdate.ts`, `test/score/Penalty.ts`,
    `test/score/MagnitudeSelectionPressure.ts`,
    `test/score/MaxWeightBiasRecalculation.ts`
  - `test/architecture/ScoreScanCorrectness.ts`, `test/architecture/Score.ts`,
    `test/architecture/ScorePooledBuffers.ts`
  - `test/wasm/WasmTopologyOpsRequireWasm.ts`
- `./quality.sh` runs, all with the discovery stage (flags in Evidence):
  - Run 1: 9850 passed, 1 failed. The failure was
    `test/scripts/FormatConsistency.ts`: I was editing this summary while the
    tests ran. The code tests all passed.
  - Run 2: 9850 passed, 1 failed. The failure was
    `Issue #1540: Training error
    decreases or stays finite over multiple iterations`
    (`test/NEAT/TrainingLoopAllocations.ts:190`, final XOR training error not
    below 10). It passed in run 1, and it passed 15 of 15 times run alone at the
    head. It trains a randomly initialised creature through the Rust trainer and
    does not use the score scans this diff changes. I judge it flaky under
    parallel load, not caused by this change.
  - Run 3: 9850 passed, 1 failed. The failure was
    `discovery Worker with native
    analysis unavailable answers by the analysis deadline … (Issue #4280)`
    (`test/ErrorGuidedStructuralEvolution/FallbackAnalysisWorkerDeadline.ts:106`,
    "squash must log its entry"; the trace names `neuron=output-0`, not
    `hidden-a`). It fails the same way on the base: 5 of 5 runs on `Develop`
    `456a319d` with the same environment, and 3 of 5 at the head. This diff does
    not touch discovery. It is a pre-existing failure, not caused by this
    change.
  - No run exited 0. Each run had exactly one failure, a different test each
    time, and none of them in code this diff changes.
- Before this pass, `./quality.sh --skip-discovery` exited 0 (9814 passed). The
  discovery stage had failed only because the discovery resolver looks in
  `~/.cargo/lib`, and this container installs to `$CARGO_HOME/lib`. Setting
  `NEAT_AI_DISCOVERY_LIB_PATH` fixes that.

Not done or not checked: the formula migration (blocked as above); the wasm32
compile of the core shims; `docs/TS_RUST_MIGRATION.md` was not updated, because
the formula cutover has not happened yet.

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **missing** — Score.ts contains no Math.log10 / decade-cap arithmetic. —
  reviewer: missing — reason: src/architecture/Score.ts:103-107 still computes
  Math.log10 and the MAGNITUDE_DECADE_CAP penalty, because neither the pinned
  NEAT-AI-core bundle nor core Develop exports value_penalty / magnitude_penalty
  / calculate_score; the core change was never pushed and must be rebased onto
  core Develop.
- **met** — Existing score tests, including the magnitude-penalty corpus test,
  pass with unchanged expected values. — evidence:
  `test/score/MagnitudeSelectionPressure.ts, test/score/Penalty.ts, test/architecture/Score.ts, test/architecture/ScoreScanCorrectness.ts, test/score/IncrementalScoreUpdate.ts, test/score/MaxWeightBiasRecalculation.ts, test/score/WasmScoreScan.ts are untouched by the diff (only test/score/ScoreScanRequiresWasm.ts is new, and test/wasm/WasmTopologyOpsRequireWasm.ts gains one test)`
  — reviewer: met
- **partial** — ./quality.sh passes. — evidence:
  `docs/archive/pr-summaries/pr-summary-4294.md Test Plan: three full gate runs with the discovery stage, each 9850 passed / 1 failed, each failure in a different test outside the diff`
  — reviewer: partial — reason: no recorded run exited 0. I did not rerun the
  full gate; run alone, the run-3 failure (FallbackAnalysisWorkerDeadline.ts,
  Issue #4280) passes 2/2 on the branch head, which points to a flaky test under
  parallel load, not this change.
- **unrequested** — requireWasm gains an optional owner argument
  (src/wasm/WasmTopologyOps.ts) with a test in
  test/wasm/WasmTopologyOpsRequireWasm.ts — reviewer: unrequested — reason: not
  one of the three criteria; it lets the score-scan wrappers fail loudly under
  the correct module name instead of WasmTopologyOps.
- **unrequested** — Score scans throw without WASM and the TypeScript
  max/second-max scan fallback is deleted (src/architecture/Score.ts,
  src/wasm/WasmStandaloneFunctions.ts, test/score/ScoreScanRequiresWasm.ts,
  AGENTS.md) — reviewer: unrequested — reason: not one of the three criteria; it
  applies the issue's no-TypeScript-fallback goal (principle 7) to the scan copy
  Score.ts held.

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

- **violation** — Principle 7 (no fallback / shadow implementation): a
  TypeScript max scan remained for the old-value-not-found case — evidence:
  `src/architecture/Score.ts:604` — reason: fixed in this diff
- **violation** — Principle 1 (TDD): no test showed the score scans throwing
  when WASM is unavailable — evidence: `src/wasm/WasmStandaloneFunctions.ts:198`
  — reason: fixed in this diff
- **clean** — Australian English spelling; logging policy (no new console. in
  src); no timing APIs and no Deno.env mutation in tests (the child-process test
  only reads env vars); behavioural rather than implementation assertions with a
  positive control; fail-fast WASM-only contract via requireWasm; neuron UUID an
