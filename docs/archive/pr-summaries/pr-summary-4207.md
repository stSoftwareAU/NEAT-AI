## Summary

Training tasks could be cancelled around the moment their own deadline arrived,
before they could return, so GRQ reported them as hangs. This PR fixes both
causes:

- **Deadline past the run's end.** `scheduleTraining` now bounds each task's
  deadline by the earlier of the run's wall-clock end (`endTimeTS`) and its hard
  deadline. Before, rounding the remaining minutes could put the deadline up to
  30 s after the wall-clock end.
- **Cancelled inside its own window.** After the wall-clock grace cycle,
  `Neat.finishUp()` no longer cancels a training task that is still inside its
  own deadline plus `TRAINING_TASK_WATCHDOG_GRACE_MS`. It waits for that task
  instead. The per-task watchdog and the hard deadline keep that wait bounded. A
  task with no per-task deadline (recorded as `0` when neither a run timeout nor
  `trainingTaskTimeoutMinutes` is set) is not kept, so the Issue #2871 bounded
  wait still ends it.

The closing-evidence criterion needs a GRQ log from a release that includes this
fix, so this PR is Part of #4207.

## Spec

### Intent and Rationale

- Of the two options the issue offered, I chose to clamp the deadline in
  `scheduleTraining` rather than switch the rounding at `NeatEvolution.ts:614`
  to `Math.floor`. One clamp covers the stored watchdog deadline, the worker's
  `hardDeadlineTS` and the sub-second budget check. `trainingTimeOutMinutes`
  keeps its existing meaning for discovery.
- In `finishUp`, the batch clear now abandons a task only if it has no per-task
  deadline (none recorded, or `0`), is past its own deadline + grace, or the
  hard deadline has passed. A task inside its window is not stuck.

### Essential Design Decisions

- The wait rule covers both batch-clear reasons: the wall-clock deadline and the
  generation count. The issue's criterion is unconditional ("does not cancel a
  training task whose own deadline + grace has not passed"). Every kept task has
  a positive, finite deadline that `abandonStuckTrainingTasks` enforces, so the
  wait always ends. With no run timeout but a `trainingTaskTimeoutMinutes` cap,
  the generation-count wait can therefore last up to that cap + 30 s for a task
  still inside its own window, rather than N generations.
- `finishUp` takes an optional `now: () => number = Date.now` for tests (#2888
  policy). The production callers in `src/creature/CreatureTraining.ts` are
  unchanged.
- The loop in `CreatureTraining.ts` checks the hard deadline
  (`abandonInFlightPastHardDeadline`) before each `finishUp`. Inside `finishUp`,
  the keep set is empty once `hardDeadlineTS` has passed.

### Undiscoverable Facts

- The worker's intent-revalidation record was **unverified** ("Intent
  revalidation: unverified — reviewed Develop@295977615642 — since
  2026-12-04T21:04:27Z (issue opened)"). Classification: **actionable**. The
  branch base is Develop at `29597761`, the commit the record reviewed. The
  issue's code citations match that code: `Math.round` at
  `NeatEvolution.ts:614`, and the single grace cycle followed by cancel-all in
  `Neat.ts`. I did not query the commits API separately for each named file.
- GRQ log evidence (rocket@GRQ-3, 7.1.47): the task was cancelled at 180 487 ms
  with `training task abandoned: wall-clock deadline expired`. A task on the
  same backend needed +2.9 s past its deadline to finalise.

## Evidence

This is a backend fix with no UI. Tests:

- `test/NEAT/TrainingTaskDeadlineImmutable.ts`:
  - "the run's wall-clock end bounds a rounded-up task cap (Issue #4207)": with
    2.5 min left and a 3-minute cap, the deadline is `T0 + 150 s`. Unfixed code
    gave `T0 + 180 s`.
  - "the run's wall-clock end bounds the task without a hard deadline (Issue
    #4207)"
  - "an earlier task cap still wins over a later run end (Issue #4207)"
- `test/NEAT/NeatFinishUp.ts`:
  - "finishUp: (Issue #4207) waits for a task still inside its own deadline +
    grace"
  - "finishUp: (Issue #4207) a task that never settles is abandoned once past
    its deadline + grace"
  - "finishUp: (Issue #4207) the hard deadline bounds the wait for a task inside
    its own window"
  - "finishUp: (Issue #4207) a never-settling task with no per-task deadline (0)
    is still abandoned by the generation count": no run timeout, deadline `0`;
    the task is cancelled within the logged generation-count bound and the run
    finalises.
  - "finishUp: (Issue #4207) a task settling at deadline + 3 s is processed as
    completed, not cancelled", plus its over-run variant: deadline
    `endTimeMS + 20 s`, a `finishUp` cycle at deadline + 1 s keeps the task, it
    settles through `Neat.recordTrainingComplete` (the call `scheduleTraining`'s
    result handler makes), and `evolve()` commits it and logs
    `Training late4207 completed` once, with no `wall-clock deadline expired`.

```mermaid
flowchart TD
    A[finishUp after wall-clock end] --> B{grace cycle used?}
    B -- no --> C[grant one grace cycle, return false]
    B -- yes --> D[per-task watchdog: abandon tasks past deadline + 30 s]
    D --> E{task has a deadline > 0, is inside deadline + grace, and hard deadline not passed?}
    E -- yes --> F[keep and wait, return false]
    E -- no --> G[cancel: wall-clock deadline expired]
```

## Reproduction

- **symptom** — a training task is cancelled with
  `training task abandoned: wall-clock deadline expired` while still inside its
  own deadline + grace (GRQ-3:
  `Worker task 2 on worker-11 was cancelled after 180487ms`), because its
  deadline was rounded past the loop's end and `finishUp` cancelled every task
  one grace cycle after that end
- **status** — `verified` — the regression test was observed failing against the
  unfixed code (`origin/Develop`'s `src/NEAT/Neat.ts`: the task is cancelled
  before it settles, so no `Training late4207 completed` line) and passing after
  the fix
- **regression test** —
  `test/NEAT/NeatFinishUp.ts::finishUp: (Issue #4207) a task settling at deadline + 3 s is processed as completed, not cancelled`

The deadline half has its own regression test,
`test/NEAT/TrainingTaskDeadlineImmutable.ts::the run's wall-clock end bounds a rounded-up task cap (Issue #4207)`.
It fails on the unfixed `scheduleTraining` (actual `1800000180000`, expected
`1800000150000`) and passes after the fix.

## Acceptance Criteria

<!-- vibe-spec-review inputs="diff+issue-body" -->

- **met** — A training task's `timeoutTS` is never later than `endTimeTS` when
  an `endTimeTS` exists — evidence: `src/NEAT/NeatScheduling.ts`
  `earliestRunDeadlineTS`, `test/NEAT/TrainingTaskDeadlineImmutable.ts` —
  reviewer: met
- **met** — `finishUp()` does not cancel a training task whose own deadline +
  `TRAINING_TASK_WATCHDOG_GRACE_MS` has not passed — evidence:
  `src/NEAT/Neat.ts` keep set in the training batch clear (only tasks with a
  deadline `> 0`, so the Issue #2871 bounded wait still ends a deadline-0 task),
  `test/NEAT/NeatFinishUp.ts` (Issue #4207) tests — reviewer: met
- **met** — Regression tests: `endTimeTS - now = 2.5 min` gives a per-task
  `timeoutTS <= endTimeTS` — evidence:
  `test/NEAT/TrainingTaskDeadlineImmutable.ts::the run's wall-clock end bounds a rounded-up task cap (Issue #4207)`
  — reviewer: met
- **met** — A `finishUp` test with one in-flight task whose deadline is
  `endTimeMS + 20 s` and which settles at `deadline + 3 s`. Its result is
  processed (`Training <id> completed`), not cancelled with
  `wall-clock deadline expired` — evidence:
  `test/NEAT/NeatFinishUp.ts::finishUp: (Issue #4207) a task settling at deadline + 3 s is processed as completed, not cancelled`
  and its over-run variant — reviewer: met
- **missing** — Closing evidence: a GRQ sampler log on a release carrying the
  fix — reviewer: missing — reason: needs a production GRQ sampler run on a
  released version that includes this PR.
- **unrequested** — `finishUp` gains an optional injected `now` clock, and
  `abandonStuckTrainingTasks` is called with `now()` — reviewer: unrequested —
  reason: required for the issue's "pure, `now`-injected" regression tests; no
  change for production callers.
- **unrequested** — the existing test "finishUp: still force-abandons a
  genuinely stuck training task within a bounded window" was reworked onto an
  injected clock — reviewer: unrequested — reason: its old deadline
  (`now + 120 s`) is inside the task's own window, which the issue now says must
  not be cancelled; the bounded-abandon behaviour it names is still asserted.
- **unrequested** — extra tests, a new
  `Waiting for N training task(s) still inside their own deadline + grace` info
  log, and updates to `docs/TIMEOUTS.md` and `CHANGELOG.md` — reviewer:
  unrequested — reason: these pin the bounds the issue states and document the
  changed behaviour.

## Standards Review

<!-- vibe-standards-review inputs="diff+CODING-STANDARDS.md" -->

- **violation** — AGENTS.md bans `Date.now()` in test files, and a new test
  anchored its clock at `Date.now() - 1_000` — evidence:
  `test/NEAT/NeatFinishUp.ts:378` — reason: fixed in this diff (`84c5a1fe`). The
  tests now use the constant `PAST_EPOCH_MS`, and the base run still goes red.
- **violation** — the reworked "still force-abandons a genuinely stuck training
  task" test is now cleared by the per-task watchdog instead of the wall-clock
  batch branch — evidence: `test/NEAT/NeatFinishUp.ts:310` — reason: fixed in
  this diff. The behaviour the test names (bounded abandonment of a stuck task)
  is still what it asserts. The batch branch's remaining cases have their own
  tests: "finishUp: clears stuck trainings promptly when wall-clock deadline has
  passed" covers a task with no recorded deadline, and the (Issue #4207)
  hard-deadline test covers a task past the hard deadline.
- **clean** — logging through `getLogger()`, no `Deno.env` mutation in tests,
  behaviour-not-implementation tests, Australian English (`finalises`
  corrected), neuron/creature UUID, `semanticVersion` and synapse-identity
  invariants untouched, no TS fallback for WASM operations, and docs/CHANGELOG
  matching the code.

## Test Plan

- `timeout 600 deno test -A test/NEAT/NeatFinishUp.ts test/NEAT/TrainingTaskDeadlineImmutable.ts test/NEAT/StuckTrainingTaskCancelled.ts test/architecture/training/TrainingOutcome.ts test/NEAT/EvolveAbandonedTrainingResultDiscard_test.ts`
  on the final head: `ok | 55 passed | 0 failed`.
- `deno fmt --check`, `deno lint` and `deno check` on the changed files and
  `src/creature/CreatureTraining.ts`: clean.
- Red against base: with `origin/Develop`'s `src/NEAT/Neat.ts`, five of the six
  (Issue #4207) `finishUp` tests fail, including both settle-and-complete tests.
  The deadline-0 test passes on base, which never kept any task, and fails on
  the previous head `c8888a04`
  (`a deadline-0 task must be abandoned,
  not kept forever`). With the unfixed
  `scheduleTraining`, the two wall-clock-end deadline tests fail.
- The one edited existing test is "finishUp: still force-abandons a genuinely
  stuck training task within a bounded window":
  - **Obsolete:** its fixture, a deadline at `now + 120 s` that the old code
    abandoned within 5 cycles. The issue says: "`finishUp()` does not cancel a
    training task whose own deadline + `TRAINING_TASK_WATCHDOG_GRACE_MS` has not
    passed".
  - **Still required:** a never-settling task is abandoned within a bounded
    number of cycles. The test still asserts this: deadline `T + 20 s`, a clock
    advancing 30 s per cycle, cleared within 5 cycles.
- `./quality.sh` failed immediately (exit 1) on the environment, not this
  change:
  `❌ Native rust_scorer is required (quality.sh default) but was not found.`
  This container has no `../NEAT-AI-scorer` and no `rust_scorer` on PATH, and
  not enough run budget remained to build one.

<!-- vibe-quality-gate-skipped reason="./quality.sh exits 1 before running tests: native rust_scorer not found in this container (no ../NEAT-AI-scorer, not on PATH); targeted tests, fmt, lint and check pass" -->

Part of #4207

🤖 Generated with [Claude Code](https://claude.com/claude-code)
