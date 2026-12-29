## Summary

Verified the frozen-father fix already delivered by
[PR #4528](https://github.com/stSoftwareAU/NEAT-AI/pull/4528). This increment
updates the validation record; production code and tests remain unchanged. The
original regression fails on the unfixed base, passes on the current branch, and
the full quality gate passes with CI's pinned native training library.

Closes #4514

## Spec

### Intent and Rationale

- Preserve the delivered implementation rather than duplicate the fix. The
  remaining work was verifying the historical failure and full-gate acceptance.

### Essential Design Decisions

- `createCompatibleFatherFromCreatures` conditionally copies true neuron and
  synapse frozen flags; unfrozen exports omit the optional properties.
- Use CI's pinned Backpropagation revision for validation. Compatibility with
  its newer Develop remains separately tracked in #4519.
- No delegation or new independent reviews were performed, as required by the
  executor brief. Reviewer verdicts below are historical from PR #4528; current
  execution evidence is reported separately.

### Undiscoverable Facts

- Intent revalidation: review — reviewed Develop@29c9136419f0 — since
  2026-12-28T14:21:13Z (issue opened) — 1 overlapping, 0 cited by an owner, 1
  delivered by this issue — INCOMPLETE: `Offspring.breed` is named without a
  directory and is not a file at the root of Develop, so it was not checked.
  Classification: **already satisfied** after the checks below.
- Read PR #4528 and commit `1a17848b570412786632ab42a561be4cc560cd05`. API
  queries since issue creation found that fix for `src/breed/Father.ts` and no
  changes for `src/breed/ParentSelection.ts` or `src/architecture/Offspring.ts`.
  `INTENT.md` is absent locally and returns HTTP 404 on Develop. Reviewed
  #4517's commit `7777a5534bee`, including its addition of this repository's
  Rust checks to the gate.
- Merged Develop `29c9136419f09c2f08eb53be02e0dbbc7cab1925` before validation.
  #4532 is closed and the crossover recorder is guarded by `import.meta.main`.
  #4519 remains open; it concerns newer Backpropagation behaviour and did not
  block this gate with CI's pinned library.
- Graft tools were not exposed in this session; focused source reads were used.

## Evidence

- #4514: Breeding drops the father's frozen marks.
- #4519: The frozen training test fails with the current Backpropagation
  library.
- #4532: Test discovery runs the crossover corpus recorder and breaks the
  formatting gate.
- Existing code in `src/breed/Father.ts:705` and `:733` preserves the flags.
  `findFather` reloads the aligned export at `src/breed/ParentSelection.ts:448`;
  `src/architecture/Offspring.ts:214` captures frozen structure, prefers frozen
  neurons during crossover, copies flags and rejects violating children. The
  export-based father path already retains fields through object spreads.
- Backend verification: the existing regression in
  `test/breed/ParentSelection.ts` uses distinct parental biases and weights,
  checks child production, inherited values and flags, and an unfrozen output.
  Its second regression asserts the unfrozen export against a literal object.
- Full gate exited 0: **10,039 passed (2 steps), 0 failed, 43 ignored**. Rust
  tests also passed: 7 unit tests and 20 integration tests. Formatting, lint,
  bash syntax, type checks and WASM verification completed.
- Training library: CI pin `39ff513cf37cfa3699f8d68fb1a8a6c0e4a63fb9`. Scorer
  built from `60b6e008a726349bde6fd784f70e3060b6605f7c`. These were local build
  inputs, with no dependency pin changes in this increment.

## Reproduction

- **symptom** — father preparation drops frozen marks, allowing crossover to
  inherit the mother's competing bias instead of the father's frozen bias.
- **status** — `verified` — copied the existing regression into an isolated
  checkout of unfixed base `aef1e3963dd09032338111050c35cf2fb98421c1`. Running
  it from that checkout failed with actual bias `-0.2`, expected `0.3`. The same
  regression passed on the current branch.
- **regression test** —
  `test/breed/ParentSelection.ts::findFather - offspring inherit the father's frozen values and flags`

## Acceptance Criteria

Historical Spec review from PR #4528; no new reviewer was dispatched.

- **met** — The new test fails before the change and passes after it. —
  evidence:
  `test/breed/ParentSelection.ts::findFather - offspring inherit the father's frozen values and flags`
  — reviewer: partial — reason: the historical reviewer could not confirm
  execution; this executor observed the original-base failure and current pass.
- **met** — A father with nothing frozen gives the same export as before. —
  evidence:
  `test/breed/ParentSelection.ts::compatible father - unfrozen export retains its shape and values`
  — reviewer: met.
- **met** — `./quality.sh` passes. — evidence: full gate exited 0 on the
  validated branch — reviewer: missing — reason: the historical verdict predates
  this successful full-gate run.

## Standards Review

Historical PR #4528 review found the conditional frozen copies, behavioural
regressions, preserved assertions and optional-field documentation compliant. No
new independent Standards review was performed because delegation was explicitly
prohibited. This increment changes only the validation summary.

## Test Plan

- No test declarations, assertions or expected values were changed.
- Unfixed reproduction: from the isolated base checkout,
  `timeout 120 deno test -A --filter "offspring inherit the father's"
  test/breed/ParentSelection.ts < /dev/null`
  failed with the bias mismatch above.
- Current branch:
  `timeout 120 deno test -A test/breed/ParentSelection.ts
  test/breed/Father.ts test/breed/FatherPerformance.ts
  test/breed/SyntheticLocationFatherAlignment.ts test/breed/FrozenCrossover.ts
  test/creature/NeuronUuidStability.ts test/creature/SemanticVersionStability.ts
  < /dev/null`:
  **55 passed**.
- Targeted `deno fmt --check`, `deno lint` and `deno check` passed for the
  inspected breeding sources and regression. Named test paths were checked with
  `git ls-files`.
- `timeout 1800 env
  NEAT_AI_BACKPROP_LIB_PATH=/tmp/neat-4514-native-target/release
  NEAT_AI_RUST_SCORER_BINARY_PATH=/tmp/neat-4514-scorer-target/release/rust_scorer
  ./quality.sh < /dev/null`:
  **passed**. Previously reported deadline, frozen-training,
  gradient-normalisation and formatting cases passed.

## Merge verification

Local full-gate acceptance is met. CI was not checked; no push or PR creation
was assigned. No new production fix is needed.

Skipped or not checked: optional Discovery library verification (library
absent), legacy native-engine cases (library absent), GPU smoke lane, CI and new
independent reviews. Remaining risk: validation does not establish compatibility
with the newer native trainer tracked in #4519.
