## Summary

The #4646 fix is already on `Develop`: #4649 (`a7a8a0cb`) landed the code
written on this branch. #4651 then moved the whole evolution into Rust and
rewrote `docs/TIMEOUTS.md`. What this PR still adds is:

- two sentences in the Fine tuning bullet of `docs/TIMEOUTS.md`: the warning
  names the source creature and the cause, and any other fault is still an
  error;
- this summary and the handover note for #4646.

It changes no code, test or changelog entry.

Part of #4646

## Spec

### Intent and Rationale

- The issue: one candidate that `repair` refused aborted the whole `evolveDir`
  run. A refused candidate is now dropped and the others are kept.
- `Develop`'s shorter rewrite of `docs/TIMEOUTS.md` is kept. It already stated
  the drop, the warning and the `unrepairableDropped=<n>` count.

### Essential Design Decisions

- On `Develop`, `Tuner::improve` in `neat-ai/src/tuning/tuner.rs` owns the rule:
  it logs one warning per dropped candidate and the count. Errors from the
  pairing itself are still returned.
- The issue run was told not to delegate, so no independent reviewer agents were
  dispatched.

### Undiscoverable Facts

- The worker's intent revalidation record was unverified. The issue run
  classified the issue as actionable against `Develop@2dfa2156`, before #4649
  landed.

## Evidence

- Documentation only. The warning text, the count and the error propagation were
  read in `neat-ai/src/tuning/tuner.rs` and `neat-ai/src/evolve/tune.rs` on the
  merged tree.
- #4647, the `EvolveDirThreadStart` failure seen on the old base, was fixed on
  `Develop` by #4650.

## Reproduction

- **symptom** — the reported refusal aborted `evolveDir`:
  `A candidate from creature 6abf929c-e0f2-5a3c-83f1-590dd91a3dfb can't be made whole: Merging the edges from forest-f318a40417f5bca0-if0 into forest-0f01daf1d9e5a31d-if2 would change what its IF squash computes`.
- **status** — `partial` — reason: a deterministic IF fixture reproduced the
  fatal tuning call; the original production genome and sampler run were not
  replayed.
- **regression test** —
  `neat-ai/src/calls/tuning/tests.rs::a_candidate_that_cannot_be_made_whole_is_dropped_and_the_others_stay`
  (on `Develop` since #4649). Before that merge it failed against the unfixed
  code with
  `A candidate from creature 0050e02b-f638-54d8-aa96-4c37af043644 can't be made whole: Merging the edges from input-2 into if0 would change what its IF squash computes`,
  and passed with the fix.

## Acceptance Criteria

Executor assessment; no independent reviewer verdicts were collected. The code
and tests named here reached `Develop` in #4649, not in this PR's diff.

- **met** — `Tuner::finish()` failures inside `improve()` and `make_smaller()`
  drop that candidate, log one warning line and keep the candidates already
  found; an error unrelated to any candidate is still returned. — evidence:
  `neat-ai/src/tuning/tuner/tests.rs::a_candidate_that_cannot_be_made_whole_leaves_the_others`,
  `neat-ai/src/tuning/tuner/tests.rs::a_smaller_creature_that_cannot_be_made_whole_is_left_out`
  and
  `neat-ai/src/calls/tuning/tests.rs::a_bad_round_is_fatal_even_after_candidate_refusals`.
- **met** — Regression test: a pairing where one candidate's `repair()` is
  refused returns `Ok` with the other candidates, and the failure is logged. —
  evidence:
  `neat-ai/src/tuning/tuner/tests.rs::a_candidate_that_cannot_be_made_whole_leaves_the_others`.
- **met** — Optional: dropped candidates are counted (`unrepairableDropped=N`).
  — evidence:
  `neat-ai/src/tuning/tuner/tests.rs::candidates_that_all_fail_each_get_a_warning`.
- **missing** — A quoted log line from a later GRQ sampler run that completed
  fine-tuning on a fixed neat-ai version. — reason: external: it needs a
  released package and a completed sampler log. With that log assigned to
  `SAMPLER_LOG`:
  `grep -n -E 'running version|Fine tuning|unrepairableDropped|\[stage\]' "$SAMPLER_LOG"`.

## Standards Review

- Independent review was not run, under the no-delegation instruction.

## Test Plan

- No test is added or changed: the remaining diff is documentation.
- The code tests ran on this branch before #4649 and #4651 reached `Develop`.
  They were not re-run for this merge, so no result is claimed for the merged
  tree.
