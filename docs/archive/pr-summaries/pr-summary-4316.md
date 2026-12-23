# PR Summary: Issue #4316 — fine-tune a training result without freezing the main thread

## Summary

Part of #4316.

When a training result arrived, its handler ran two full fine-tunes on the main
thread with no yield. On a real fleet creature (10,968 neurons) that held the
thread for 56 s on this host. The handler now yields before each sub-step, stops
at the end time or on abandonment, and both fine-tunes share one compaction. The
longest hold drops to 26 s, which is one NEAT-AI-core compaction.

- A stall is no longer billed to the wrong step: time used by other work during
  a yield reads `fine-tune-yield`, and this work reads `training-fine-tune-…`.
- The pairings of a generation's fittest creature share one compaction too.
- The remaining 26 s is a quadratic scan inside NEAT-AI-core. See "Still open in
  NEAT-AI-core" below.

PR #4326 delivered the sub-step labels, the yields between sub-steps, the
`restoreSource` indexes and their regression test. PR #4389 pinned a faster
core.

## Spec

### Intent and Rationale

- Fine-tuning must not freeze the main thread, because deadlines, worker replies
  and check-in all run there.
- A stall line must name the work that caused it, so the next log can be
  trusted.

### Essential Design Decisions

- `fineTuneWork` still owns the rule for stopping at the end time or on
  abandonment. The training fine-tune calls it rather than restating it.
- An answered training task gets an `Infinity` deadline, so the stuck-task
  watchdog cannot abandon it (and its healthy worker) while it is fine-tuned.
  The hard deadline and teardown still take it.
- `markBackgroundOperation` publishes a label without recording it, then
  restores the operation the run was waiting in, such as `await-breeding`.
- The synchronous `fineTuneImprovement` is deleted. Production had stopped
  calling it, so its tests now drive the cooperative version production uses.

### Undiscoverable Facts

- Intent revalidation: unverified — reviewed Develop@522256a162d0 — since
  2026-12-17T09:06:49Z (issue opened). Classification: partially superseded.
  Items 1, 2, 4 and 5 landed in #4326; items 3 and 6 were still actionable.
- In `GRQ-11-nigel.log` (9.1.68), stalls of 111 s and 107 s each follow a
  `[training-phase] … phase=finalised` line. That fits this cause, but it is an
  inference from the log and the code, not a direct observation on the host.
- The synthetic bench creature hides the core cost (about 5 s). Fleet creatures
  have three sources with fan-outs of 9,376, 6,902 and 6,708 synapses.

## Evidence

```mermaid
sequenceDiagram
    participant G as Generation
    participant M as Main thread
    participant T as Training result
    G->>M: yields (label: fine-tune-yield)
    T->>M: result arrives
    Note over M,T: Before: two fine-tunes, two compactions, no yield
    loop After: each sub-step
        T->>M: training-fine-tune-… runs
        M-->>G: yields, re-checks end time and abandonment
    end
    T->>M: records the result, restores the interrupted label
```

Fine-tuning one training result, using `GRQ-sampler/samples/GRQ-3-1.json` and
one other fleet creature. Timings come from a shared host and are indicative
only.

| Path                         | Total  | Longest hold of the main thread |
| ---------------------------- | ------ | ------------------------------- |
| Before: two synchronous runs | 56.0 s | 56.0 s                          |
| After: cooperative, shared   | 29.0 s | 26.0 s                          |

Both paths returned the same number of candidates with the same neuron and
synapse counts.

### Still open in NEAT-AI-core

One `variants` compaction of that creature is a single synchronous WASM call of
about 26 s. This repository cannot split it.

- **Owner:** stSoftwareAU/NEAT-AI-core, `neat-core/src/prune_cleanup.rs`,
  `can_repoint_onto` (called from `normalise_constants` through
  `enforce_constant_cap`).
- **Cause:** it rescans every synapse for each edge a surplus constant moves,
  about 2.2 s per pass natively.
- **Fix tried:** collect the frozen destinations in one pass and index the
  decision terms and host edges. The native `compact_creature_json` run fell
  from 10.6 s to 2.14 s with byte-identical output, and
  `cargo test -p neat-core` passed (2,605 passed, 1 ignored).
- **Why it is not here:** the push to NEAT-AI-core was refused, because this
  repository's manifest does not declare it as a dependency. No branch exists
  there, and the trial patch is not kept.
- **Owner step:** file this in NEAT-AI-core with the worker's `route-issue`
  command, then bump `neatCore.rev` here once it is released. I found no
  existing core issue covering it.

## Reproduction

- **symptom** — one fine-tune step freezes the main thread; the issue reports
  601 s on 9.1.27
- **status** — `partial` — reason: a 56 s hold was reproduced on a real fleet
  creature, and the regression test failed on the unfixed code and passes now,
  but the 601 s freeze itself was not reproduced and its host log cannot confirm
  which call held the thread
- **regression test** —
  `test/NEAT/TrainingResultFineTuneCooperative.ts::training result: fine-tune never holds the thread for more than one sub-step (Issue #4316)`

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **met** — The stall line names the sub-step (for example `fine-tune-compact`,
  `fine-tune-tune`, `fine-tune-fix`, `fine-tune-exact-zero`, `fine-tune-uuid`,
  `fine-tune-restore`), so the next log identifies the slow part — evidence:
  `test/NEAT/FineTuneCooperative.ts` (from #4326) and the attribution tests in
  `test/NEAT/TrainingResultFineTuneCooperative.ts` — reviewer: met
- **met** — `fineTuneSteps` yields and re-checks admission between those
  sub-steps, not only between candidates — evidence:
  `test/NEAT/FineTuneCooperative.ts` (from #4326), extended to training results
  in `test/NEAT/TrainingResultFineTuneCooperative.ts` — reviewer: met
- **partial** — The slow part is identified from a field log or a reproduction,
  then made cheaper, split, or moved off the main thread — evidence: the table
  above, `src/NEAT/NeatScheduling.ts` (`fineTuneTrainingResult`) and
  `src/blackbox/FineTune.ts` (`createCompactOnce`) — reviewer: partial — reason:
  the blocking training fine-tune is split and repeated compactions are gone,
  but one compaction still takes about 26 s until NEAT-AI-core is fixed, and the
  601 s freeze itself was not reproduced
- **met** — `restoreSource` indexes synapses by `(from, to)` and neurons by
  uuid, with identical results. It keeps the #3873 rule that refuses an
  ambiguous `IF` pair — evidence: `test/blackbox/RestoreSourceIndexed.ts` (from
  #4326) — reviewer: met
- **met** — Regression test that would have caught this: a fake clock charged
  for `compactVariants`, `fix()` and `finaliseExactZero`, not just random draws.
  It asserts that the largest heartbeat gap stays within one sub-step, and that
  no further sub-step starts once the end time passes — evidence:
  `test/NEAT/FineTuneCooperative.ts` (from #4326) — reviewer: met
- **missing** — Closing evidence: a quoted nigel@GRQ-11 or rocket@GRQ-3 sampler
  log on the fixed release with a `[Timing]` line on creatures of 10k+ neurons,
  no `fine-tune` stall of 10 s or more, and no `[checkin-reserve] overrun`
  caused by fine-tune — reviewer: missing — reason: external: after this is
  released, an operator quotes that sampler log from either host on the issue. A
  compaction stall of 10 s or more is still likely until the NEAT-AI-core fix
  ships
- **unrequested** — An answered training task gets an `Infinity` deadline —
  reviewer: unrequested — reason: the handler now yields, so without it the
  stuck-task watchdog could abandon a result that had already arrived
- **unrequested** — A training result with a higher error is not counted as a
  regression when the end time cut its fine-tune short — reviewer: unrequested —
  reason: tuning was never tried in full, so "no tuning helped" would be false
- **unrequested** — A training result that arrives after the end time is
  recorded without fine-tuned variants — reviewer: unrequested — reason: it
  follows the issue's rule that no sub-step starts after the end time
- **unrequested** — Trace writing moved into `writeTrainingTrace` — reviewer:
  unrequested — reason: the handler became async and the write must stay
  synchronous, so the trace is on disk before the task settles

The reviewer also found that the training fine-tune erased the `await-breeding`
label. That is fixed in this diff, with two tests.

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

This repository has no `CODING-STANDARDS.md`, so the reviewers used
`docs/ENGINEERING_PRINCIPLES.md` and `AGENTS.md`. The first review found no
violations. A second review, of the fixes made after the first, found one:

- **violation** — principle 1, test first: no test covered a later task
  replacing this one mid fine-tune — evidence: `src/NEAT/NeatScheduling.ts:732`
  — reason: fixed in this diff, with a test that failed when the check was
  loosened
- **clean** — callers, creature identity and semantic version, abandonment,
  error handling, the end-time rule, timing in tests, logging, dependencies,
  WASM fallbacks and spelling
- Optional points fixed in this diff: stale comments and `docs/TIMEOUTS.md`
  text, the unused synchronous driver, a check that looked only at the
  creature's UUID, a random seed left set by a test, and comment wrapping.
- Optional point left: two tests count sub-steps by patching `Creature` methods.
  The fake clock needs those patches to charge for the work, and
  `test/NEAT/FineTuneCooperative.ts` already does the same.

The second review also noted an older gap, unchanged here:
`recordTrainingComplete` checks only the UUID, so a late reply without a
measured error could be recorded against a replacement task. The reviewer judged
this rare, because a creature is normally scheduled once per run.

## Test Plan

- `./quality.sh --skip-discovery --rust-scorer-bin=…`: exit 0, **10,025 passed,
  0 failed, 45 ignored**. This host lacks the native scorer and trainer, so I
  built both from their default branches. CI pins a different trainer revision.
- The replaced-task test and one sentence in `docs/TIMEOUTS.md` came after that
  run. The test file was then re-run on its own: 14 passed, 0 failed.
- The scheduler double in `scripts/native_deadline_probe.ts` was also fixed
  after that run. It lacked `evolutionWork` and `markBackgroundOperation`, so a
  full-measure result was recorded as a training failure. The double is now the
  exported `schedulerNeat`, and `test/scripts/NativeBackpropScripts.ts` sends a
  full-measure reply through it with no native engine: 16 passed, 0 failed. With
  the two members removed, the new test failed with
  `neat.evolutionWork is not a function`. Eight test files that call
  `scheduleTraining` with other stubs, and
  `test/NEAT/TrainingResultFineTuneCooperative.ts`, were re-run: 52 passed, with
  no missing-member error.
- The gate run includes `test/creature/EvolveDirLateTrainingResult.ts` and
  `test/creature/EvolveWatchdogWiring_test.ts`, which train end to end through
  the new handler.
- `test/NEAT/TrainingResultFineTuneCooperative.ts` (new):
  - The eight tests written first, run against the original production files,
    gave 7 failed and 1 passed. The pass was the slow-sub-step positive control.
    Two of the failures (a disposed creature and a watchdog sweep) inject events
    the old synchronous code could not meet, so they guard the new design, not
    the original fault.
  - Two later tests cover label restoration. Both failed when the restore was
    replaced with a plain phase marker.
  - One test covers a replaced task. It failed when the check looked only at the
    UUID.
  - Other tests cover the end time with its allowed control, the regression
    count, and the trace being on disk when the promise settles.

Guards on the new path:

- **Kept:** abandonment and "still the current task" are checked before and
  after the fine-tune; the end time and abandonment are checked before each
  sub-step.
- **Excluded:** the per-task watchdog, because the request has been answered.

Edits to existing tests, with no assertion, fixture or argument changed:

- `test/blackbox/BackTrack.ts`, `test/blackbox/FineTune.ts`,
  `test/blackbox/FineTuneChangedSquash_test.ts`,
  `test/blackbox/FineTuneExactZeroProbes.ts`,
  `test/blackbox/FineTuneForwardOnlyMissingSynapses.ts`,
  `test/blackbox/FineTuneUUID.ts`, `test/blackbox/FineTuneZeroScore.ts`,
  `test/blackbox/MemeticAncestry.ts`, `test/blackbox/MemeticPreserved.ts`,
  `test/blackbox/MissingSynapses.ts`, `test/blackbox/Retry.ts` and
  `test/NEAT/FineTuneCooperative.ts`: await the cooperative driver in place of
  the deleted synchronous one.
- `test/creature/ShallowClone.ts`: comment only.
- `test/NEAT/TrainingTaskCapture.ts`: CI on `d9fbe69e` failed "a dispatched task
  is captured until it settles" with `Unexpected end of JSON input`. The test
  read the capture as soon as the file existed, before `Deno.writeTextFile` had
  filled it. It now retries the read until the JSON is complete. The race is not
  from this change: before this fix (at `d9fbe69e`), the test, the capture
  module and the dispatch lines matched `Develop`.
- `test/NEAT/UnmeasuredTimeoutNotScored.ts`: its stub `Neat` gains the members
  the handler now calls.

Not checked: any fleet host, the Discovery library step (`--skip-discovery`),
and the `scheduler-productive` probe against a real native trainer since its
double was fixed. No trainer library resolves on this host now, so
`test/architecture/training/NativeDeadlineIntegration.ts` reports its five cases
as ignored; the CI job that sets the engine directories runs them.
