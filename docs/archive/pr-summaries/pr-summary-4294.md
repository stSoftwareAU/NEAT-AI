# PR Summary — Issue #4294

## Summary

`Score.ts`'s weight/bias statistics scans now run only in NEAT-AI-core's WASM
and throw when the bundle is unavailable. The TypeScript copy of core's
`compute_score_components` / `scan_max_weight` / `scan_max_bias` is deleted.

The penalty and score formulas (`valuePenalty`, `magnitudePenalty`,
`meanMagnitudePenalty`, `calculate`) are still TypeScript. The pinned bundle
(core `83b97ed`) and core `Develop` (`da75228`) export no value, magnitude or
score function. The core change that adds those exports is written and tested,
but the worker's pre-push hook refuses to push it (see Undiscoverable Facts).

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
- Core change, ready to re-apply (local commit `abf0c8c` on
  `issue-neat-ai-4294-score-wasm-exports`, not pushed):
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
- `./quality.sh --skip-discovery --rust-scorer-bin=<built rust_scorer>`, with
  `NEAT_AI_BACKPROP_LIB_PATH` set to a freshly built
  `libneat_ai_backpropagation.so`, exited 0:
  `ok | 9814 passed (2 steps) |
  0 failed | 45 ignored`.

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **missing** — `Score.ts` contains no `Math.log10` / decade-cap arithmetic. —
  reviewer: missing — reason: external: the formulas can only move once
  NEAT-AI-core exports them. The core commit is ready, but the Vibe Coder
  pre-push hook refuses every push to NEAT-AI-core from a NEAT-AI run. An
  operator must either fix the hook in stSoftwareAU/VibeCoder
  `worker/deno/lib/pre_push_gate.ts` (judge the repo being pushed) or push the
  branch described above. A core release then needs `./build.sh` to bump the
  `neatCore.rev` pin.
- **met** — Existing score tests, including the magnitude-penalty corpus test,
  pass with unchanged expected values. — evidence:
  `test/score/MagnitudeSelectionPressure.ts`, `test/architecture/Score.ts`,
  `test/score/Penalty.ts` unchanged and passing; full gate 9814 passed —
  reviewer: missing — reason: the reviewer could not run tests; they were run
  here on the head with no score test expectation edited.
- **partial** — `./quality.sh` passes. — evidence:
  `./quality.sh --skip-discovery` exit 0, 9814 passed / 0 failed — reviewer:
  missing — reason: external: the discovery stage needs the NEAT-AI-Discovery
  library installed on the host, and this container has none ("Discovery library
  file not found"); every other stage passed.
- **unrequested** — `requireWasm` gains an optional `owner` argument
  (`src/wasm/WasmTopologyOps.ts`) — reviewer: unrequested — reason: lets the
  scan wrappers fail loud (issue item 4) with a message naming the right module.
- **unrequested** — the score scans throw instead of falling back to TypeScript,
  and the TypeScript max scan is deleted (`src/architecture/Score.ts`,
  `src/wasm/WasmStandaloneFunctions.ts`, `AGENTS.md`) — reviewer: unrequested —
  reason: issue item 4 ("never falls back to a TypeScript formula") and its DRY
  goal applied to the scan copy `Score.ts` held.

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

- **violation** — Principle 7 (no fallback, no shadow implementation): a
  TypeScript max scan stayed for the old-value-not-found case — evidence:
  `src/architecture/Score.ts` — reason: fixed in this diff (commit 8d6c7f16
  passes an out-of-range index to core's scan and deletes the loop)
- **violation** — Principle 1 (TDD): no test showed the scans throwing without
  WASM — evidence: `src/wasm/WasmStandaloneFunctions.ts` — reason: fixed in this
  diff (`test/score/ScoreScanRequiresWasm.ts`, observed red against base)
- **clean** — Australian English, logging policy, no timing APIs or `Deno.env`
  mutation in tests, behaviour (not "how") assertions, UUID and semantic-version
  invariants untouched, no new dependency, no workflow change. The repository
  marks no rule as enforced by review only.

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
- Full gate: `./quality.sh --skip-discovery` with locally built `rust_scorer`
  and `libneat_ai_backpropagation` exited 0.

<!-- vibe-quality-gate-skipped reason="discovery stage only: no NEAT-AI-Discovery library installed in this container; all other stages ran and passed" -->

Not done or not checked: the formula migration (blocked as above); the wasm32
compile of the core shims; the discovery stage of the gate;
`docs/TS_RUST_MIGRATION.md` was not updated, because the formula cutover has not
happened yet.
