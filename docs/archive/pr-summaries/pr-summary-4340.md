## Summary

Route ModWeight and ModBias outlier repair through the published core WASM
exports. Remove the TypeScript decade step and weighted picker, retaining
mutation policy and integration coverage. Closes #4340.

## Spec

### Intent and Rationale

- Core already owns this arithmetic beside its magnitude penalty. This change
  finishes the consumer migration instead of maintaining a second
  implementation.

### Essential Design Decisions

- Core owns `shrink_outlier` and `pick_outlier`; TypeScript retains candidate
  filtering, the 50% repair policy, seeded draw order and state invalidation.
- Use the published repair contract unchanged. Its decade weights are uncapped,
  matching the removed picker; applying the scoring penalty's decade cap would
  change selection behaviour.
- Reuse the loader and `requireWasm` diagnostics. Core refusals become
  `WasmError` with `INVALID_REQUEST`; no numerical fallback remains.

### Undiscoverable Facts

> Intent revalidation: unverified — reviewed Develop@2120fc1943cf — since
> 2026-12-20T07:17:13Z (issue opened) — NOT verified: `magnitude_penalty.rs` is
> named without a directory and is not a file at the root of Develop, so it was
> not checked; `neat-core/src/magnitude_penalty.rs` is not a file at that path
> on Develop and no commit since the issue was opened touched it, so it was not
> checked; `score.rs` is named without a directory and is not a file at the root
> of Develop, so it was not checked

- **Partially superseded:** checked the actual paths through `gh`. No subsequent
  default-branch commit touched the named TypeScript files; `INTENT.md` is
  absent.
  [Core PR #1062](https://github.com/stSoftwareAU/NEAT-AI-core/pull/1062),
  commit `8650112bdbbf14ce028ecbcc3664d0043ac6fc14`, already delivered the Rust
  operations, numerical tests and WASM exports. Core PR #1068 changes score
  exports and does not supersede the remaining repair cutover.
- Validation used the existing, published
  `wasm-bundle-8650112bdbbf14ce028ecbcc3664d0043ac6fc14` bundle, whose exports
  were already vendored. No dependency release is pending for this migration.

## Evidence

Backend-only change. #4340: Move MagnitudeOutlierRepair's decade step and pick
into neat-core and call it through WASM.

```mermaid
flowchart LR
  Host[ModWeight / ModBias: candidates, policy, seeded draw] --> Bridge[WASM bridge: Float64 candidates]
  Bridge --> Core[neat-core: pick_outlier / shrink_outlier]
  Core -->|index and repaired value| Host
```

Parity gate passed with
`NEAT_CORE_REV=8650112bdbbf14ce028ecbcc3664d0043ac6fc14`. Output excerpt:

```text
[1/3] Core dependency policy check...
ok | 5 passed | 0 failed (8ms)
[2/3] WASM package sync from NEAT-AI-core pin...
Target NEAT-AI-core revision: 8650112bdbbf14ce028ecbcc3664d0043ac6fc14
wasm_activation/pkg/wasm_activation_bg.wasm: memory model wasm64 — verified.
Skipping build: wasm_activation/pkg already matches stSoftwareAU/NEAT-AI-core@8650112bdbbf14ce028ecbcc3664d0043ac6fc14
[3/3] Deno parity tests (WASM score parity + MSE cost)...
ok | 8 passed | 0 failed (254ms)
✅ Parity gate passed (3 step(s)).
```

## Acceptance Criteria

Self-assessed: independent reviewers were not dispatched because the executor
instruction explicitly says “Do not delegate”. No reviewer verdicts or
provenance markers are claimed.

- **met** — No outlier-repair maths remains in TypeScript. — evidence:
  `src/mutate/MagnitudeOutlierRepair.ts` now holds only the policy constant;
  `src/wasm/WasmMagnitudeOutlierRepair.ts` transports both operations to core.
- **met** — Core tests cover the step (sign kept, never below the limit) and the
  pick weighting. — evidence: the existing
  [core numerical suite](https://github.com/stSoftwareAU/NEAT-AI-core/blob/8801efd41f292b321fde7250b9ba8def17ef388a/neat-core/tests/magnitude_outlier_repair.rs),
  delivered by core PR #1062; 10 tests passed in this run.
- **met** — `./quality.sh` passes. — evidence: final full gate exited 0:
  `9902 passed (2 steps) | 0 failed | 45 ignored`.

## Standards Review

- Self-review checked single numerical ownership, absence of fallbacks, real
  operator coverage, preserved RNG/state contracts and test-removal coverage.
  The existing no-fallback rule in `AGENTS.md` and engineering principles 6–10
  agree with the migration ledger and this diff; the capability list was
  updated.
- Security: numeric validation stays in core; the bridge preserves refusal
  messages. No new I/O, credentials, endpoints or dependencies were introduced
  by the bridge. Staged paths were checked for secrets and forbidden files.
- Independent Spec and Standards subagent reviews were not run under the
  explicit no-delegation instruction. Worker pre-PR verification remains
  pending.

## Test Plan

- `test/mutate/MagnitudeOutlierRepair.ts`: retained all 10 operator integration
  tests. The issue explicitly requests “delete the TypeScript maths and move its
  tests to core”; four helper-only tests were therefore removed. Their sign,
  clamping, weighted-share, equal-decade and top-of-range expectations are
  covered by core's linked numerical suite.
- Added two preservation cases through the real operators: focused repair,
  constant exclusion, creature identity invalidation, stable neuron UUIDs, bias
  prepared-state invalidation and the next RNG draw. The final 12-case
  integration file also passed against unchanged base production code; these are
  intentionally green characterisation tests.
- `test/wasm/MagnitudeOutlierRepair.ts`: unavailable exports and core refusals
  for invalid limits, candidates, lists and draws, with valid controls. Before
  cutover, boundary tests against the base TypeScript helpers both failed with
  “Expected function to throw”. Final focused run with the gate preload: **14
  passed, 0 failed** across both changed test files.
- Existing core suite:
  `cargo test --locked -p neat-core --test magnitude_outlier_repair` passed **10
  tests** at core revision `8801efd41f292b321fde7250b9ba8def17ef388a`.
- **71 mutation/identity/version regressions passed**, including the 12 tests in
  `test/creature/NeuronUuidStability.ts` and the 12 in
  `test/creature/SemanticVersionStability.ts`. Changed TypeScript lint passed;
  repository formatting and type checking passed in the full gate.
- `./quality.sh < /dev/null`: **passed**, 9,902 tests, 0 failures, 45 ignored
  (15m51s test execution). The first bounded attempt exited 124 after 25
  minutes, including nearly seven minutes of cold native builds; no completed
  test was reported failed. The cached rerun used a 30-minute bound and
  completed.

## Merge verification

- CI and maintainer removal sign-off remain unverified. The approval required by
  `docs/PARITY_GATE.md` must be recorded before merge.
- Skipped: optional Discovery verification because its library was absent; the
  full gate permits that skip. GPU smoke was not requested. Independent subagent
  reviews were omitted as instructed. No known implementation defect remains.
