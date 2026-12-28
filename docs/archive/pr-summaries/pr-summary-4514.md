## Summary

Preserve the father's neuron and synapse `frozen` flags during in-memory father
alignment, allowing crossover to retain inherited frozen values and marks.

Part of #4514

## Spec

### Intent and Rationale

- `createCompatibleFatherFromCreatures` omitted the flags while rebuilding the
  father's export. Copying true flags matches the optional-field export policy.

### Essential Design Decisions

- Keep unfrozen exports unchanged: omit `frozen` rather than emit false or
  undefined properties. This preserves an existing field, not a new wire schema.
- The regression uses distinct parental biases and weights, a frozen hidden
  neuron and a frozen synapse targeting an unfrozen output. A second output
  permits mixed children rather than parent clones.

### Undiscoverable Facts

- Intent revalidation: unverified — reviewed Develop@aef1e3963dd0 — since
  2026-12-28T14:21:13Z (issue opened) — NOT verified: `Offspring.breed` is named
  without a directory and is not a file at the root of Develop, so it was not
  checked. Classification: **actionable** after manual API checks.
- GitHub commit API checks found no subsequent commits for
  `src/breed/Father.ts`, `src/breed/ParentSelection.ts`,
  `src/architecture/Offspring.ts` or `INTENT.md`. `INTENT.md` is absent locally
  and returned HTTP 404 on Develop. The base is
  `aef1e3963dd09032338111050c35cf2fb98421c1`.
- Independent Spec and Standards reviewers were dispatched in this retry. The
  Spec reviewer received only the branch diff and issue body; the Standards
  reviewer received only the diff and the worker's `CODING-STANDARDS.md` at
  `/home/vibe/auto-issue-work/VibeCoder/CODING-STANDARDS.md`, because this
  repository has no file of that name.

## Evidence

- #4514: Breeding drops the father's frozen marks.
- Backend change: behavioural tests replace visual evidence. Production edits
  are confined to `createCompatibleFatherFromCreatures` in
  `src/breed/Father.ts`.
- Updated the freezing guarantees in `docs/api/INTEROP.md`. Checked related
  frozen references in README, agent guidance, configuration, training, compute
  and migration documentation; no other statement needed changing.
- The initial gate retry still stopped at the missing `rust_scorer`. Built
  scorer revision `6eb06eb8b7fc008203b58317f06e9acd579847ea` outside the
  repository, then reran the full gate with its executable supplied through
  `NEAT_AI_RUST_SCORER_BINARY_PATH`. Backpropagation revision
  `1530e9ccc6e8be6e3ff3b8fc60c327304d82ddd5` was built by the gate.
- `timeout 1800 env
  NEAT_AI_RUST_SCORER_BINARY_PATH=/var/tmp/vibe-cargo-target/NEAT-AI-a155970c/release/rust_scorer
  ./quality.sh < /dev/null`
  exited 1: **9,884 passed (2 steps), 5 failed, 45 ignored**. Dependency checks,
  formatting, linting, bash checks, type-checking, native prerequisite checks
  and WASM verification completed. Optional Discovery verification was skipped
  because its library and sibling repository are absent. Full output is in
  `/tmp/4514-quality.log` in this run.
- Gate failures:
  - `test/architecture/training/NativeDeadlineIntegration.ts:298`: FFI
    productive run did not report the expected deadline stop.
  - `test/architecture/training/NativeDeadlineIntegration.ts:386`: real-worker
    result did not carry the expected deadline stop.
  - `test/architecture/training/NativeDeadlineIntegration.ts:439`: queued
    training result did not carry the expected deadline stop.
  - `test/architecture/training/RustTrainDirFrozen.ts:206`: the unfrozen bias
    remained `0.1`, contrary to the expected learning assertion.
  - `test/propagate/NormaliseGradients.ts:100`: sum mode produced no asserted
    weight change.

## Reproduction

- **symptom** — population father selection loses frozen marks, allowing
  children to inherit the mother's competing value instead of the father's
  frozen value.
- **status** — `verified` — the regression failed against unchanged base
  production code (actual bias `-0.2`, expected `0.3`) and passed after the fix.
- **regression test** —
  `test/breed/ParentSelection.ts::findFather - offspring inherit the father's frozen values and flags`

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **partial** — The new test fails before the change and passes after it. —
  evidence:
  `test/breed/ParentSelection.ts::findFather - offspring inherit the father's frozen values and flags`
  — reviewer: partial — reason: the reviewer found a suitable behavioural
  regression but could not independently confirm execution from its permitted
  diff and issue-body inputs. The author's recorded red/green results remain
  below; they do not replace the independent verdict.
- **met** — A father with nothing frozen gives the same export as before. —
  evidence:
  `test/breed/ParentSelection.ts::compatible father - unfrozen export retains its shape and values`
  — reviewer: met — reason: both new assignments are conditional on a true
  frozen flag; the literal export assertion checks unchanged values and shape.
- **missing** — `./quality.sh` passes. — reviewer: missing — reason: the full
  gate now runs with both native prerequisites but exits 1 with five failures
  listed under Evidence.

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

- **clean** — `src/breed/Father.ts`: six production lines preserve true optional
  flags without new dependencies, abstractions, duplicated business rules or
  unrelated changes.
- **clean** — `test/breed/ParentSelection.ts`: the regression exercises
  `findFather` through `Offspring.breed`, checks inherited values and marks,
  uses distinct parental values, and requires children. The independent literal
  checks unfrozen export values and flag omission; existing assertions remain.
- **clean** — `docs/api/INTEROP.md`: the preservation and optional-field
  statements agree with the visible production changes.
- **clean** — the summary distinguishes failed or unverified validation from
  targeted passes. The reviewer did not independently execute tests.

## Test Plan

- Added two behavioural tests in `test/breed/ParentSelection.ts`; no existing
  assertions, expectations or test declarations were removed or weakened.
- `timeout 60 deno test -A test/breed/ParentSelection.ts < /dev/null`: before
  the fix, 6 passed and the new frozen-inheritance regression failed; after the
  fix, 7 passed. The regression exercises `findFather` followed by
  `Offspring.breed`, checks child production, inherited bias/weight/flags and an
  unfrozen target. The seeded RNG is restored afterwards.
- Passed 55 tests with `deno test -A` over `test/breed/ParentSelection.ts`,
  `test/breed/Father.ts`, `test/breed/FatherPerformance.ts`,
  `test/breed/SyntheticLocationFatherAlignment.ts`,
  `test/breed/FrozenCrossover.ts`, `test/creature/NeuronUuidStability.ts` and
  `test/creature/SemanticVersionStability.ts`.
- Passed targeted `deno fmt --check`, `deno lint`, `deno check` and
  `git diff --check`. Test paths were verified against tracked files.
- No twinned frozen-copy rule requiring a change was found: the export-based
  alignment already preserves these fields through object spreads.

## Merge verification

Full quality gate failed with the five errors listed under Evidence; CI remains
unverified. This retry changes only the summary. No PR creation or push was
assigned. Both independent reviews are recorded above.

Skipped or not checked: optional Discovery verification (library absent), GPU
smoke lane (not requested), CI, independent execution by the reviewers.
Remaining risk: the full suite is not green; the Spec reviewer retains a partial
verdict on before/after execution despite the author's recorded reproduction.
