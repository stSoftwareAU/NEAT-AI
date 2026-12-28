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
- The executor instruction prohibits delegation; no independent reviewers were
  dispatched. The assessments below are local assessments, not reviewer
  verdicts.

## Evidence

- #4514: Breeding drops the father's frozen marks.
- Backend change: behavioural tests replace visual evidence. Production edits
  are confined to `createCompatibleFatherFromCreatures` in
  `src/breed/Father.ts`.
- Updated the freezing guarantees in `docs/api/INTEROP.md`. Checked related
  frozen references in README, agent guidance, configuration, training, compute
  and migration documentation; no other statement needed changing.
- `timeout 240 ./quality.sh < /dev/null` exited 1 before its stages:
  `❌ Native rust_scorer is required (quality.sh default) but was not found.` No
  installed executable was found; neither the scorer nor backpropagation
  repository has a latest GitHub release available for binary download.

## Reproduction

- **symptom** — population father selection loses frozen marks, allowing
  children to inherit the mother's competing value instead of the father's
  frozen value.
- **status** — `verified` — the regression failed against unchanged base
  production code (actual bias `-0.2`, expected `0.3`) and passed after the fix.
- **regression test** —
  `test/breed/ParentSelection.ts::findFather - offspring inherit the father's frozen values and flags`

## Acceptance Criteria

Independent review was not run, as required by the executor's no-delegation
instruction. These entries record observed local results.

- **met** — The new test fails before the change and passes after it. —
  evidence:
  `test/breed/ParentSelection.ts::findFather - offspring inherit the father's frozen values and flags`
- **met** — A father with nothing frozen gives the same export as before. —
  evidence:
  `test/breed/ParentSelection.ts::compatible father - unfrozen export retains its shape and values`
  compares against an independently specified literal and passed before and
  after the fix.
- **missing** — `./quality.sh` passes. — reason: the gate exits at its missing
  native `rust_scorer` prerequisite; full-suite validation remains outstanding.

## Standards Review

Local review only: production changes retain the existing optional-flag policy,
add no dependencies or external-input surfaces, and preserve existing tests. No
independent standards-review verdict is claimed.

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

Full quality gate and CI remain unverified. No PR was created over the failed
gate. Resume with an installed native scorer and backpropagation library, then
run `timeout 900 ./quality.sh < /dev/null`.

Skipped or not checked: full quality stages and independent review; no push was
assigned. Remaining risk: interactions covered only by the full suite are
unverified.
