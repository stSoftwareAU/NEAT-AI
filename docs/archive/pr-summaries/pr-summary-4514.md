## Summary

Refresh the validation record for the frozen-father fix already delivered by
[PR #4528](https://github.com/stSoftwareAU/NEAT-AI/pull/4528). The breeding
implementation and existing assertions remain unchanged. The full gate still
fails on separately tracked corpus-formatting and native-version compatibility
problems.

Part of #4514

## Spec

### Intent and Rationale

- Preserve the merged fix and establish the remaining quality-gate status using
  the current Develop revision rather than the previous run's results.

### Essential Design Decisions

- Keep this increment limited to validation documentation. Record unrelated
  failures separately; do not weaken assertions or change native-engine pins.
- No delegation or new independent review was performed, as explicitly required
  by the executor brief. Review verdicts below are historical, from PR #4528.

### Undiscoverable Facts

- Intent revalidation: unverified — reviewed Develop@9a73699be7fe — since
  2026-12-28T14:21:13Z (issue opened) — NOT verified: `Offspring.breed` is named
  without a directory and is not a file at the root of Develop, so it was not
  checked. Classification: **partially superseded** after manual API checks: PR
  #4528 delivered the code and tests; full-gate acceptance remains unmet.
- API commit queries for `src/breed/Father.ts`, `src/breed/ParentSelection.ts`,
  `src/architecture/Offspring.ts` and `INTENT.md` found only the merged fix
  `1a17848b570412786632ab42a561be4cc560cd05`. Its patch and PR were read.
  `INTENT.md` is absent locally and returns HTTP 404 on Develop.
- Validation used Develop `9a73699be7fe6b0b42efc6c089308ad5ff971029`. The first
  gate attempt stopped at the missing scorer. Building scorer
  `6eb06eb8b7fc008203b58317f06e9acd579847ea` enabled a complete gate run.

## Evidence

- #4514: Breeding drops the father's frozen marks. Already merged:
  `src/breed/Father.ts:705` and `:733` copy true frozen flags. The two
  regression tests remain in `test/breed/ParentSelection.ts`.
- Backend validation only: 55 targeted breeding, alignment, UUID and semantic
  version tests passed, including frozen values/flags through
  `findFather → Offspring.breed` and the literal unfrozen-export assertion.
- `timeout 900 env NEAT_AI_RUST_SCORER_BINARY_PATH=<built-scorer>
  ./quality.sh < /dev/null`
  exited 1: **10,112 passed (2 steps), 5 failed, 45 ignored**. The native build
  used Backpropagation `1530e9ccc6e8be6e3ff3b8fc60c327304d82ddd5`.
- Current failures:
  `test/architecture/training/NativeDeadlineIntegration.ts:298` and
  `test/architecture/training/NativeDeadlineIntegration.ts:386` report false
  instead of the expected deadline stop;
  `test/architecture/training/RustTrainDirFrozen.ts:206` finds bias still `0.1`;
  `test/propagate/NormaliseGradients.ts:100` reports
  `Sum mode should produce weight change`;
  `test/scripts/FormatConsistency.ts:31` reports one unformatted corpus file.
  The previously failing queued deadline case passed in this full run.
- #4519: The frozen training test fails with the current Backpropagation
  library.
  [Recorded the additional native-version comparison there](https://github.com/stSoftwareAU/NEAT-AI/issues/4519#issuecomment-8161438339).
  With CI's pinned Backpropagation `39ff513cf37cfa3699f8d68fb1a8a6c0e4a63fb9`,
  the affected native-training files and formatting tests passed: **15 passed, 1
  ignored**.
- #4532: Test discovery runs the crossover corpus recorder and breaks the
  formatting gate. The recorder executes at module scope under `test/**/*.ts`,
  rewriting `test/fixtures/breed/crossover/cases.json`. Parsed JSON before/after
  was equal; the generated formatting changes were restored. The restored
  fixture's format check passes. No fixture change is part of this increment.

## Reproduction

- **symptom** — father selection drops frozen values and marks before crossover.
- **status** — `not-run` — reason: the fix is already on Develop. PR #4528
  records the original red/green result (bias `-0.2` versus expected `0.3`);
  this run verified the passing regression without reverting delivered code.
- **regression test** —
  `test/breed/ParentSelection.ts::findFather - offspring inherit the father's frozen values and flags`

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

Historical reviewer verdicts from PR #4528 are retained; no new reviewer ran.

- **met** — The new test fails before the change and passes after it. —
  evidence: PR #4528's archived red/green record and
  `test/breed/ParentSelection.ts::findFather - offspring inherit the father's frozen values and flags`
  passing in this run — reviewer: partial — reason: the earlier reviewer could
  not confirm execution from the diff. The merged record supplies the original
  red result; current execution confirms green. This is executor verification.
- **met** — A father with nothing frozen gives the same export as before. —
  evidence:
  `test/breed/ParentSelection.ts::compatible father - unfrozen export retains its shape and values`
  passed — reviewer: met.
- **missing** — `./quality.sh` passes. — reviewer: missing — reason: the
  complete gate exited 1 with the five failures above; native-version evidence
  is on #4519 and the independent corpus-formatting defect is tracked in #4532.

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

- **clean** — Historical PR #4528 review found the conditional frozen copies,
  real crossover tests, unchanged assertions and optional-field documentation
  compliant. That review concerned the delivered fix, not this summary update.
- This executor changed only the validation record. No new independent Standards
  review was run because delegation was explicitly prohibited.

## Test Plan

- No tests, assertions or expected values were added, removed or modified.
- `timeout 120 deno test -A test/breed/ParentSelection.ts test/breed/Father.ts
  test/breed/FatherPerformance.ts test/breed/SyntheticLocationFatherAlignment.ts
  test/breed/FrozenCrossover.ts test/creature/NeuronUuidStability.ts
  test/creature/SemanticVersionStability.ts < /dev/null`:
  **55 passed**.
- With CI's pinned native library,
  `timeout 180 env
  NEAT_AI_BACKPROP_LIB_PATH=<pinned-library-directory>
  NEAT_AI_RUST_SCORER_BINARY_PATH=<built-scorer> NEAT_SCORER_GPU=off
  deno test -A test/architecture/training/NativeDeadlineIntegration.ts
  test/architecture/training/RustTrainDirFrozen.ts
  test/propagate/NormaliseGradients.ts test/scripts/FormatConsistency.ts
  < /dev/null`:
  **15 passed, 1 ignored** (legacy library absent).
- The full gate result is recorded above. Its formatting, lint, bash syntax,
  type, native prerequisite and WASM verification stages completed. Optional
  Discovery verification was skipped because the library is absent.
- Referenced test paths were checked with `git ls-files`.

## Merge verification

The full gate remains red. No PR creation, push or lifecycle change was
assigned.

Skipped or not checked: original unfixed reproduction in this run, a full gate
with CI's pinned native library, optional Discovery verification, GPU smoke
lane, CI and new independent reviews. Remaining risk: full-suite acceptance is
unmet; passing targeted native tests does not establish a passing full gate.
