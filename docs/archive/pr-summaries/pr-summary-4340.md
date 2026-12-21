## Summary

Route ModWeight and ModBias outlier repair through the published core WASM
exports. Remove the TypeScript decade step and weighted picker, retaining
mutation policy and integration coverage. Invalidate cached WASM activation
after bias repair so subsequent activation uses the repaired bias. Closes #4340.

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

<!-- vibe-spec-review inputs="diff+issue-body" -->

Independent Spec reviewer: `spec_review`, given only the base-to-head diff
(including this pass's code/test correction) and issue #4340's body. Verdicts
below preserve the reviewer's limits: the diff shows consumer wiring, but does
not independently establish core coverage or execution results.

- **met** — No outlier-repair maths remains in TypeScript. — evidence:
  `src/mutate/MagnitudeOutlierRepair.ts` now holds only the policy constant;
  `src/wasm/WasmMagnitudeOutlierRepair.ts` transports both operations to core. —
  reviewer: met
- **partial** — Core tests cover the step (sign kept, never below the limit) and
  the pick weighting. — evidence: the previously reported existing
  [core numerical suite](https://github.com/stSoftwareAU/NEAT-AI-core/blob/8801efd41f292b321fde7250b9ba8def17ef388a/neat-core/tests/magnitude_outlier_repair.rs),
  delivered by core PR #1062; earlier execution reported 10 passing tests. —
  reviewer: partial — reason: core tests are outside the supplied diff, so the
  reviewer could not independently verify equivalent coverage.
- **missing** — `./quality.sh` passes. — evidence: the earlier head's gate was
  reported as `9902 passed (2 steps) | 0 failed | 45 ignored`. — reviewer:
  missing — reason: independent execution evidence was outside the reviewer's
  inputs; this pass ran focused tests, and the worker will rerun the full gate
  after the activation correction. Missing evidence does not mean a gate
  failure.
- **partial** — Add core operations beside the penalty, share decade constants
  and export through WASM. — evidence: `src/wasm/WasmModuleLoader.ts` binds both
  exports and `src/wasm/WasmMagnitudeOutlierRepair.ts` calls them. — reviewer:
  partial — reason: core implementation, shared constants and export
  declarations are outside this diff; the earlier delivery is reported above.
- **met** — Route both mutation operators through WASM and remove TypeScript
  numerical tests. — evidence: `src/mutate/ModWeight.ts`,
  `src/mutate/ModBias.ts` and `test/mutate/MagnitudeOutlierRepair.ts`. —
  reviewer: met
- **unrequested** — Dispose compiled WASM after bias outlier repair. — evidence:
  `src/mutate/ModBias.ts::repairOutlier` and the ModBias activation integration
  test. — reviewer: unrequested — reason: this is beyond the original arithmetic
  migration; required item 2 authorises the verifier correction. The stronger
  test exposed stale activation and failed before disposal was added.
- **unrequested** — Add an archived PR summary. — evidence:
  `docs/archive/pr-summaries/pr-summary-4340.md`. — reviewer: unrequested —
  reason: reporting is outside the issue's implementation scope and required by
  this completion workflow.

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

Independent Standards reviewer: `standards_review`, given only the same diff and
the worker checkout's `VibeCoder/CODING-STANDARDS.md` (revision
`a64930bc7f292a86c1e5ba846fe04d1555f58432`). NEAT-AI has no file with that name.
The reviewer applied its general principles only, excluding worker-specific
architecture and operational policies, and found no confirmed violations.

- **clean** — Single numerical owner: TypeScript arithmetic is removed, both
  operators import the WASM bridge, and the bridge transports values without
  repeating repair calculations.
- **clean** — Loud failures: missing exports use `requireWasm`; core refusals
  retain context and cause in typed `WasmError` exceptions, with no fallback.
- **clean** — Meaningful tests: real operators assert repaired values, focus,
  constant exclusion, identity and observable activation after bias repair in
  `test/mutate/MagnitudeOutlierRepair.ts`.
- **clean** — Boundary coverage: `test/wasm/MagnitudeOutlierRepair.ts` checks
  unavailable exports, valid controls and specific `INVALID_REQUEST` refusals.
- **clean** — Scope, security and language: focused migration and activation
  invalidation; no new dependencies, credential handling, network operations or
  suspicious startup code; consistent Australian English.

Review limits: no checks were run by this reviewer; Rust implementation,
replacement numerical coverage, retained tests outside diff hunks and historical
execution claims were not independently verified. Its input summary predated
this pass's evidence correction, which now records the activation test's failure
and passing rerun below. Worker pre-PR verification will be repeated.

## Test Plan

- `test/mutate/MagnitudeOutlierRepair.ts`: retained all 10 operator integration
  tests. The issue explicitly requests “delete the TypeScript maths and move its
  tests to core”; four helper-only tests were therefore removed. Their sign,
  clamping, weighted-share, equal-decade and top-of-range expectations are
  covered by core's linked numerical suite.
- Added two preservation cases through the real operators: focused repair,
  constant exclusion, creature identity invalidation, stable neuron UUIDs,
  activation after bias repair and the next RNG draw. Required item 2 replaced
  manual preparation-flag setup/assertion with real activation before and after
  repair. The constant remains an outlier (`2 ** 30`) but contributes exactly
  1024 through its scaled connection, avoiding rounding that masks the bias. The
  strengthened test first failed: activation stayed at -8974 instead of 26.
  Disposing cached WASM at the bias-repair site made it pass; focus, constant,
  identity and seeded-draw assertions remain.
- `test/wasm/MagnitudeOutlierRepair.ts`: unavailable exports and core refusals
  for invalid limits, candidates, lists and draws, with valid controls. Before
  cutover, boundary tests against the base TypeScript helpers both failed with
  “Expected function to throw”. Final focused run with the gate preload: **14
  passed, 0 failed** across both changed test files.
- Previously reported existing core suite (not rerun in this correction pass):
  `cargo test --locked -p neat-core --test magnitude_outlier_repair` passed **10
  tests** at core revision `8801efd41f292b321fde7250b9ba8def17ef388a`.
- Earlier head: **71 mutation/identity/version regressions passed**, including
  the 12 tests in `test/creature/NeuronUuidStability.ts` and the 12 in
  `test/creature/SemanticVersionStability.ts`. Changed TypeScript lint passed;
  repository formatting and type checking passed in the full gate.
- This correction pass: **14 focused repair/WASM tests passed**, followed by
  **51 bias/frozen-structure/UUID/version regressions passed**. Changed-source
  formatting and lint passed. The focused runs type-checked their test graphs.
- Earlier head's `./quality.sh < /dev/null`: **passed**, 9,902 tests, 0
  failures, 45 ignored (15m51s test execution). The first bounded attempt exited
  124 after 25 minutes, including nearly seven minutes of cold native builds; no
  completed test was reported failed. The cached rerun used a 30-minute bound
  and completed. The full gate has not been repeated on the corrected head in
  this pass; the worker reruns it after completion.

## Merge verification

- CI and maintainer removal sign-off remain unverified. The approval required by
  `docs/PARITY_GATE.md` must be recorded before merge.
- Skipped in the earlier full gate: optional Discovery verification because its
  library was absent; the full gate permits that skip. GPU smoke was not
  requested. Independent Spec and Standards reviews are recorded above; their
  scope excludes independent execution of the full gate and core suite.
